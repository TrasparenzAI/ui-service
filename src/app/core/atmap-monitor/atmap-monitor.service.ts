import { Injectable } from '@angular/core';
import { HttpClient, HttpParams } from '@angular/common/http';
import { forkJoin, Observable, of, throwError } from 'rxjs';
import { catchError, map, shareReplay, switchMap, tap } from 'rxjs/operators';
import { environment } from '../../../environments/environment';
import { ConductorService } from '../conductor/conductor.service';
import { Workflow } from '../conductor/workflow.model';
import { CodiceCategoria } from '../../common/model/codice-categoria.enum';
import { RpctAtMap } from '../rpct/rpct-atmap.service';
import { parseAtMapContent, RpctParsedAtMap } from '../rpct/rpct-atmap-parser';
import { countMapped } from './atmap-schema';

/** Spec 016: i quattro stati dell'AT map di un'amministrazione. */
export type AtmapStato = 'PRESENTE' | 'SCHEMA_NON_VALIDO' | 'NON_PRESENTE' | 'NON_VERIFICATA';

/** Spec 016: etichette e simboli dei quattro stati (§2 del documento). */
export const ATMAP_STATO_LABEL: Record<AtmapStato, string> = {
  PRESENTE: 'Presente',
  SCHEMA_NON_VALIDO: 'Schema non valido',
  NON_PRESENTE: 'Non presente',
  NON_VERIFICATA: 'Non verificabile'
};

export const ATMAP_STATO_ICON: Record<AtmapStato, string> = {
  PRESENTE: '✓',
  SCHEMA_NON_VALIDO: '!',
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
  valid: boolean | null;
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

export function atmapStato(record: { found: boolean; valid: boolean | null } | null | undefined): AtmapStato {
  if (!record) return 'NON_VERIFICATA';
  if (!record.found) return 'NON_PRESENTE';
  return record.valid === false ? 'SCHEMA_NON_VALIDO' : 'PRESENTE';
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

  private files = new Map<number, Observable<RpctParsedAtMap>>();

  constructor(private httpClient: HttpClient, private conductorService: ConductorService) {}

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

  /** Unisce amministrazioni e record AT map per codice IPA; ordina come §6 (prima le difformità). */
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
      if (!known.has(codiceIpa)) rows.push(this.row({ codiceIpa, denominazioneEnte: '', codiceCategoria: null }, record));
    });
    const priority: Record<AtmapStato, number> = { SCHEMA_NON_VALIDO: 0, NON_PRESENTE: 1, PRESENTE: 2, NON_VERIFICATA: 3 };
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
      search: normalizeSearch(`${nome} ${company.codiceIpa}`)
    };
  }

  /** Spec 016 (D-E): file AT map di un record, letto e analizzato una volta sola. */
  fileOf(recordId: number): Observable<RpctParsedAtMap> {
    let file$ = this.files.get(recordId);
    if (!file$) {
      file$ = this.httpClient.get<RpctAtMap>(`${environment.resultApiUrl}/v1/atmaps/${recordId}`).pipe(
        map(atMap => parseAtMapContent(atMap?.content, atMap?.format)),
        catchError(() => of({ lastModified: null, entries: [], error: 'Impossibile leggere il file AT map.' } as RpctParsedAtMap)),
        shareReplay(1)
      );
      this.files.set(recordId, file$);
    }
    return file$;
  }

  /** Spec 016: voci mappate / previste di un record (colonna "Sezioni mappate"). */
  mappedOf(recordId: number): Observable<{ mappate: number; previste: number } | null> {
    return this.fileOf(recordId).pipe(map(file => file.error ? null : countMapped(file.entries)));
  }

  /** Spec 016 (D-B): ultimo record dell'amministrazione, anche se più recente della scansione globale. */
  lastOf(codiceIpa: string): Observable<RpctAtMap | null> {
    const params = new HttpParams().set('codiceIpa', codiceIpa);
    return this.httpClient.get<RpctAtMap>(`${environment.resultApiUrl}/v1/atmaps/codiceipa/last`, { params }).pipe(
      catchError(() => of(null))
    );
  }
}
