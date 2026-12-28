import { Injectable } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { forkJoin, from, Observable, of, throwError } from 'rxjs';
import { catchError, map, mergeMap, shareReplay, switchMap, tap } from 'rxjs/operators';
import { environment } from '../../../environments/environment';
import { ConductorService } from '../conductor/conductor.service';
import { Workflow } from '../conductor/workflow.model';
import { CodiceCategoria } from '../../common/model/codice-categoria.enum';
import { RpctAtMap } from '../rpct/rpct-atmap.service';
import { AtmapSchemaInfo } from './atmap-schema-detector';
import { AtmapSchemaService } from './atmap-schema.service';

/** Spec 021: file AT map letti in parallelo durante l'analisi degli schemi. */
const ANALYSIS_CONCURRENCY = 6;

/** Spec 016: gli stati dell'AT map di un'amministrazione. */
export type AtmapStato = 'PRESENTE' | 'NON_PRESENTE' | 'NON_VERIFICATA';

/** Spec 016: etichette e simboli degli stati (§2 del documento). */
export const ATMAP_STATO_LABEL: Record<AtmapStato, string> = {
  PRESENTE: 'Presente',
  NON_PRESENTE: 'Non presente',
  NON_VERIFICATA: 'Non verificabile'
};

export const ATMAP_STATO_ICON: Record<AtmapStato, string> = {
  PRESENTE: '✓',
  NON_PRESENTE: '!',
  NON_VERIFICATA: '–'
};

/** Spec 016: una riga del monitoraggio (amministrazione + ultimo record AT map della scansione globale). */
export interface AtmapMonitorRow {
  codiceIpa: string;
  nome: string;
  /** Codice categoria IPA (es. L6), null se assente. */
  codiceTipologia: string | null;
  tipologia: string;
  stato: AtmapStato;
  recordId: number | null;
  url: string | null;
  /** robots.txt / at_map.xml / at_map.json, null se senza AT map. */
  tramite: string | null;
  ultimoControllo: string | null;
  errorMessage: string | null;
  /** Spec 021 (FR-005): codice IPA non più presente nell'elenco delle amministrazioni. */
  fuoriElenco: boolean;
  /** Spec 021: schema adottato; undefined = in corso, null = senza AT map o file non disponibile. */
  schema?: AtmapSchemaInfo | null;
  /** Testo normalizzato per la ricerca (nome + codice, minuscolo, senza accenti). */
  search: string;
}

export interface AtmapMonitorData {
  rows: AtmapMonitorRow[];
  workflowId: string;
  /** Fine dell'ultima scansione globale completa. */
  aggiornatoIl: Date | null;
}

/** Record della lista AT map (senza contenuto). */
interface AtmapRecord {
  id: number;
  codiceIpa: string;
  found: boolean;
  discoveredBy: string | null;
  format: string | null;
  errorMessage: string | null;
  url: string | null;
  updatedAt: string | null;
  createdAt: string | null;
}

interface CompanyLite {
  codiceIpa: string;
  denominazioneEnte: string;
  codiceCategoria: string | null;
}

interface Page<T> {
  content: T[];
  page?: { totalPages: number; totalElements: number };
  totalPages?: number;
}

/** Le API restituiscono al massimo 2.000 righe per pagina. */
const PAGE_SIZE = 2000;

export function atmapStato(record: { found: boolean } | null | undefined): AtmapStato {
  if (!record) return 'NON_VERIFICATA';
  return record.found ? 'PRESENTE' : 'NON_PRESENTE';
}

/** Spec 016: come è stata individuata l'AT map (robots.txt oppure il percorso standard). */
export function tramiteLabel(discoveredBy: string | null, format: string | null, url: string | null): string | null {
  if (discoveredBy === 'ROBOTS_TXT') return 'robots.txt';
  const isJson = (format || '').toUpperCase() === 'JSON' || /\.json(\?|$)/i.test(url || '');
  if (discoveredBy === 'WELL_KNOWN_URL' || url) return isJson ? 'at_map.json' : 'at_map.xml';
  return null;
}

export function normalizeSearch(text: string): string {
  return text.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
}

/** Spec 016: etichetta della tipologia dal codice categoria IPA (es. L6 → Comuni e loro Consorzi e Associazioni). */
export function tipologiaLabel(codice: string | null | undefined): string {
  if (!codice) return '—';
  return (CodiceCategoria as Record<string, string>)[codice] || codice;
}

/**
 * Spec 016: dati del Monitoraggio AT map dalle API esistenti (D-A, D-B, D-C).
 * TODO(backend): con gli endpoint del documento (/api/admin/atmap/summary, /api/admin/atmap?...)
 * il caricamento completo nel browser (~29 MB, 24 pagine) non servirebbe più.
 * TODO(infra): gzip sul proxy di dica33 ridurrebbe il caricamento a ~3,6 MB.
 */
@Injectable()
export class AtmapMonitorService {

  private files = new Map<number, Observable<RpctAtMap | null>>();

  constructor(
    private httpClient: HttpClient,
    private conductorService: ConductorService,
    private schemaService: AtmapSchemaService
  ) {}

  /** Carica tutto; onProgress(caricate, totali) per l'indicatore. */
  load(onProgress: (done: number, total: number) => void): Observable<AtmapMonitorData> {
    return this.conductorService.lastWorflowCompleted().pipe(
      switchMap((workflow: Workflow | undefined) => {
        if (!workflow?.workflowId) return throwError(() => new Error('Nessuna scansione globale completa.'));
        let done = 0;
        let total = 2;
        const tick = (added = 0) => {
          total += added;
          if (added === 0) done++;
          onProgress(done, total);
        };
        onProgress(0, total);
        const records$ = this.fetchAll<AtmapRecord>(
          `${environment.resultApiUrl}/v1/atmaps`, new HttpParams().set('workflowId', workflow.workflowId), tick);
        const companies$ = this.fetchAll<CompanyLite>(`${environment.companyApiUrl}/v1/companies`, new HttpParams(), tick);
        return forkJoin([records$, companies$]).pipe(
          map(([records, companies]) => ({
            rows: this.merge(records, companies),
            workflowId: workflow.workflowId,
            aggiornatoIl: workflow.endTime ? new Date(workflow.endTime) : null
          }))
        );
      })
    );
  }

  /**
   * Scarica tutte le pagine (la prima per sapere quante sono, le altre in parallelo).
   * Spec 020 (FR-001): ordinamento per id, altrimenti il database può restituire le righe in ordine
   * diverso tra una richiesta e l'altra (righe doppie o mancanti tra le pagine).
   */
  private fetchAll<T>(url: string, params: HttpParams, tick: (added?: number) => void): Observable<T[]> {
    const page = (n: number) => this.httpClient.get<Page<T>>(url, {
      params: params.set('size', PAGE_SIZE).set('page', n).set('sort', 'id')
    });
    return page(0).pipe(
      tap(() => tick()),
      switchMap(first => {
        const pages = first.page?.totalPages ?? first.totalPages ?? 1;
        if (pages <= 1) return of(first.content);
        tick(pages - 1);
        const rest = Array.from({ length: pages - 1 }, (_, i) => page(i + 1).pipe(tap(() => tick())));
        return forkJoin(rest).pipe(map(others => [first, ...others].flatMap(p => p.content)));
      })
    );
  }

  /** Unisce amministrazioni e record AT map per codice IPA; ordina come §6 (prima chi non ha l'AT map). */
  private merge(records: AtmapRecord[], companies: CompanyLite[]): AtmapMonitorRow[] {
    const byIpa = new Map<string, AtmapRecord>();
    records.forEach(record => {
      const key = record.codiceIpa;
      const previous = byIpa.get(key);
      // Una sola riga per amministrazione: in caso di doppioni vale il record più recente
      if (!previous || record.id > previous.id) byIpa.set(key, record);
    });
    // Spec 020 (FR-001): una sola riga per codice IPA anche tra le amministrazioni
    const unique = new Map<string, CompanyLite>();
    companies.forEach(company => { if (!unique.has(company.codiceIpa)) unique.set(company.codiceIpa, company); });
    const rows: AtmapMonitorRow[] = [...unique.values()].map(company => this.row(company, byIpa.get(company.codiceIpa) || null));
    const known = new Set(unique.keys());
    // Record di amministrazioni non più presenti nell'elenco (es. cessate)
    byIpa.forEach((record, codiceIpa) => {
      if (!known.has(codiceIpa)) rows.push({ ...this.row({ codiceIpa, denominazioneEnte: '', codiceCategoria: null }, record), fuoriElenco: true });
    });
    const priority: Record<AtmapStato, number> = { NON_PRESENTE: 0, PRESENTE: 1, NON_VERIFICATA: 2 };
    const collator = new Intl.Collator('it', { sensitivity: 'base' });
    return rows.sort((a, b) => priority[a.stato] - priority[b.stato] || collator.compare(a.nome || a.codiceIpa, b.nome || b.codiceIpa));
  }

  private row(company: CompanyLite, record: AtmapRecord | null): AtmapMonitorRow {
    const nome = (company.denominazioneEnte || '').trim();
    return {
      codiceIpa: company.codiceIpa,
      nome,
      codiceTipologia: company.codiceCategoria || null,
      tipologia: tipologiaLabel(company.codiceCategoria),
      stato: atmapStato(record),
      recordId: record?.id ?? null,
      url: record?.url ?? null,
      tramite: record?.found ? tramiteLabel(record.discoveredBy, record.format, record.url) : null,
      ultimoControllo: record?.updatedAt || record?.createdAt || null,
      errorMessage: record?.errorMessage ?? null,
      fuoriElenco: false,
      schema: record?.found ? undefined : null,
      search: normalizeSearch(`${nome} ${company.codiceIpa}`)
    };
  }

  /** Spec 016 (D-E): file AT map di un record, letto una volta sola. */
  fileOf(recordId: number): Observable<RpctAtMap | null> {
    let file$ = this.files.get(recordId);
    if (!file$) {
      file$ = this.httpClient.get<RpctAtMap>(`${environment.resultApiUrl}/v1/atmaps/${recordId}`).pipe(
        catchError(() => of(null)),
        shareReplay(1)
      );
      this.files.set(recordId, file$);
    }
    return file$;
  }

  /**
   * Spec 021 (FR-013): schema adottato da tutte le AT map trovate (≈460 file da 5–15 KB).
   * Emette una riga alla volta, appena analizzata; onProgress(analizzate, totali).
   */
  analyzeAll(rows: AtmapMonitorRow[], onProgress: (done: number, total: number) => void): Observable<AtmapMonitorRow> {
    const todo = rows.filter(r => r.recordId !== null && r.schema === undefined);
    let done = 0;
    onProgress(0, todo.length);
    return from(todo).pipe(
      mergeMap(row => this.analyzeRecord(row.recordId as number).pipe(
        map(analysis => {
          row.schema = analysis;
          onProgress(++done, todo.length);
          return row;
        })
      ), ANALYSIS_CONCURRENCY)
    );
  }

  /** Spec 021: schema adottato da un record (null se il file non si legge). */
  analyzeRecord(recordId: number): Observable<AtmapSchemaInfo | null> {
    return this.fileOf(recordId).pipe(
      switchMap(atMap => atMap?.found ? this.schemaService.detect(atMap.content, atMap.format) : of(null))
    );
  }

  /** Spec 016 (D-B): ultimo record dell'amministrazione, anche se più recente della scansione globale. */
  lastOf(codiceIpa: string): Observable<RpctAtMap | null> {
    const params = new HttpParams().set('codiceIpa', codiceIpa);
    return this.httpClient.get<RpctAtMap>(`${environment.resultApiUrl}/v1/atmaps/codiceipa/last`, { params }).pipe(
      catchError(() => of(null))
    );
  }
}
