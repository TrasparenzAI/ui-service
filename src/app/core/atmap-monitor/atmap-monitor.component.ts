import { Component, ElementRef, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { ActivatedRoute, Router, Scroll } from '@angular/router';
import { Subject } from 'rxjs';
import { debounceTime, distinctUntilChanged, filter, takeUntil } from 'rxjs/operators';
import { RpctAtMap } from '../rpct/rpct-atmap.service';
import { RpctScanService } from '../rpct/rpct-scan.service';
import {
  ATMAP_STATO_ICON, ATMAP_STATO_LABEL, AtmapMonitorData, AtmapMonitorRow, AtmapMonitorService, AtmapStato, atmapStato,
  normalizeSearch, tramiteLabel
} from './atmap-monitor.service';

/** Spec 016: filtro di stato (riquadri e pulsanti a pillola comandano lo stesso filtro). */
export type AtmapFiltro = 'tutte' | 'con' | 'senza' | 'invalido' | 'nonverificate';

const FILTRI: AtmapFiltro[] = ['tutte', 'con', 'senza', 'invalido', 'nonverificate'];

function matches(stato: AtmapStato, filtro: AtmapFiltro): boolean {
  switch (filtro) {
    case 'con': return stato === 'PRESENTE' || stato === 'SCHEMA_NON_VALIDO';
    case 'senza': return stato === 'NON_PRESENTE';
    case 'invalido': return stato === 'SCHEMA_NON_VALIDO';
    case 'nonverificate': return stato === 'NON_VERIFICATA';
    default: return true;
  }
}

/**
 * Spec 016: Monitoraggio AT map (solo ADMIN e SUPERUSER).
 * Dati caricati una volta (AtmapMonitorService); ricerca, filtri e paginazione in memoria, stato nei query param.
 */
@Component({
  selector: 'app-atmap-monitor',
  templateUrl: './atmap-monitor.component.html',
  standalone: false,
  styleUrls: ['../rpct/rpct-spinner.css', '../rpct/rpct-common.css', './atmap-monitor.component.css'],
  providers: [AtmapMonitorService, RpctScanService]
})
export class AtmapMonitorComponent implements OnInit, OnDestroy {

  readonly pageSize = 15;
  readonly filtri = FILTRI;
  readonly statoLabel = ATMAP_STATO_LABEL;
  readonly statoIcon = ATMAP_STATO_ICON;
  readonly filtroLabel: Record<AtmapFiltro, string> = {
    tutte: 'Tutte', con: 'Con AT map', senza: 'Senza AT map', invalido: 'Schema non valido', nonverificate: 'Non verificabili'
  };

  loading = true;
  loadError = false;
  progress = { done: 0, total: 2 };
  data: AtmapMonitorData | null = null;

  // Filtri (dai query param)
  q = '';
  searchText = '';
  tipo = '';
  filtro: AtmapFiltro = 'tutte';
  page = 1;
  pa: string | null = null;

  // Valori calcolati
  /** Tipologie per il filtro: codice categoria IPA e descrizione. */
  tipologie: { codice: string; label: string }[] = [];
  summary = { totale: 0, presente: 0, invalido: 0, nonPresente: 0, nonVerificata: 0, con: 0 };
  counts: Record<AtmapFiltro, number> = { tutte: 0, con: 0, senza: 0, invalido: 0, nonverificate: 0 };
  filtered: AtmapMonitorRow[] = [];
  pageRows: AtmapMonitorRow[] = [];
  selected: AtmapMonitorRow | null = null;
  /** Voci mappate per record: undefined = in caricamento, null = non leggibile. */
  mapped = new Map<number, { mappate: number; previste: number } | null>();

  private search$ = new Subject<string>();
  private destroy$ = new Subject<void>();
  private returnFocusTo: string | null = null;
  /** Posizione da ripristinare dopo la navigazione (il router torna in cima a ogni cambio di URL). */
  private keepScrollAt: { top: number; at: number } | null = null;

  @ViewChild('tableTop') tableTop?: ElementRef<HTMLElement>;

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private monitorService: AtmapMonitorService
  ) {}

  ngOnInit(): void {
    this.route.queryParamMap.pipe(takeUntil(this.destroy$)).subscribe(params => {
      this.q = params.get('q') || '';
      this.searchText = this.q;
      this.tipo = params.get('tipo') || '';
      const stato = params.get('stato') as AtmapFiltro;
      this.filtro = FILTRI.includes(stato) ? stato : 'tutte';
      this.page = Math.max(1, Number(params.get('page')) || 1);
      this.pa = params.get('pa');
      this.recompute();
    });
    this.search$.pipe(debounceTime(300), distinctUntilChanged(), takeUntil(this.destroy$))
      .subscribe(q => this.setParams({ q: q.trim() || null, page: null }));
    // Filtri, pagina e pannello cambiano solo i query param: niente salto in cima alla pagina
    this.router.events.pipe(filter((event): event is Scroll => event instanceof Scroll), takeUntil(this.destroy$))
      .subscribe(() => {
        const keep = this.keepScrollAt;
        this.keepScrollAt = null;
        // Solo per la navigazione appena chiesta: un clic su un filtro già attivo non naviga
        // e la posizione salvata non deve valere per una navigazione successiva (es. Indietro)
        if (!keep || Date.now() - keep.at > 1000) return;
        setTimeout(() => window.scrollTo({ top: keep.top }));
      });
    this.load();
  }

  load(): void {
    this.loading = true;
    this.loadError = false;
    this.monitorService.load((done, total) => this.progress = { done, total }).pipe(takeUntil(this.destroy$)).subscribe({
      next: data => {
        this.data = data;
        const byCode = new Map<string, string>();
        data.rows.forEach(r => { if (r.codiceTipologia) byCode.set(r.codiceTipologia, r.tipologia); });
        this.tipologie = [...byCode].map(([codice, label]) => ({ codice, label }))
          .sort((a, b) => a.codice.localeCompare(b.codice, 'it', { numeric: true }));
        this.loading = false;
        this.recompute();
      },
      error: () => {
        this.loading = false;
        this.loadError = true;
      }
    });
  }

  get progressPct(): number {
    return Math.round(this.progress.done / Math.max(1, this.progress.total) * 100);
  }

  /** Ricalcola riepilogo, conteggi, righe filtrate e pagina visibile. */
  private recompute(): void {
    const rows = this.data?.rows || [];
    const s = { totale: rows.length, presente: 0, invalido: 0, nonPresente: 0, nonVerificata: 0, con: 0 };
    rows.forEach(r => {
      if (r.stato === 'PRESENTE') s.presente++;
      else if (r.stato === 'SCHEMA_NON_VALIDO') s.invalido++;
      else if (r.stato === 'NON_PRESENTE') s.nonPresente++;
      else s.nonVerificata++;
    });
    s.con = s.presente + s.invalido;
    this.summary = s;

    const q = normalizeSearch(this.q.trim());
    const base = rows.filter(r => (!q || r.search.includes(q)) && (!this.tipo || r.codiceTipologia === this.tipo));
    const counts: Record<AtmapFiltro, number> = { tutte: base.length, con: 0, senza: 0, invalido: 0, nonverificate: 0 };
    base.forEach(r => FILTRI.slice(1).forEach(f => { if (matches(r.stato, f)) counts[f]++; }));
    this.counts = counts;
    this.filtered = this.filtro === 'tutte' ? base : base.filter(r => matches(r.stato, this.filtro));
    if (this.page > this.pages) this.page = this.pages;
    const start = (this.page - 1) * this.pageSize;
    this.pageRows = this.filtered.slice(start, start + this.pageSize);
    this.loadMapped();
    this.selected = this.pa ? rows.find(r => r.codiceIpa === this.pa) || null : null;
  }

  /** Spec 016 (D-E): voci mappate solo per le righe visibili con AT map. */
  private loadMapped(): void {
    this.pageRows
      .filter(r => r.recordId !== null && (r.stato === 'PRESENTE' || r.stato === 'SCHEMA_NON_VALIDO') && !this.mapped.has(r.recordId))
      .forEach(r => {
        const id = r.recordId as number;
        this.monitorService.mappedOf(id).pipe(takeUntil(this.destroy$)).subscribe(m => {
          this.mapped.set(id, m);
        });
      });
  }

  mappedOf(row: AtmapMonitorRow): { mappate: number; previste: number } | null | undefined {
    return row.recordId === null ? null : this.mapped.get(row.recordId);
  }

  isMappedLoading(row: AtmapMonitorRow): boolean {
    return row.recordId !== null && !this.mapped.has(row.recordId);
  }

  get pages(): number {
    return Math.max(1, Math.ceil(this.filtered.length / this.pageSize));
  }

  get rangeLabel(): string {
    const total = this.filtered.length;
    const start = (this.page - 1) * this.pageSize;
    const n = total === 1 ? 'amministrazione' : 'amministrazioni';
    return `${total ? start + 1 : 0}–${Math.min(total, start + this.pageSize)} di ${total.toLocaleString('it-IT')} ${n}`;
  }

  pct(value: number): number {
    return this.summary.totale ? value / this.summary.totale * 100 : 0;
  }

  pctLabel(value: number): string {
    return `${this.pct(value).toLocaleString('it-IT', { maximumFractionDigits: 1 })}%`;
  }

  get barAria(): string {
    const s = this.summary;
    return `Presente ${s.presente}, Schema non valido ${s.invalido}, Non presente ${s.nonPresente}, Non verificabile ${s.nonVerificata}`;
  }

  // ---- Azioni (aggiornano l'URL; il resto segue da queryParamMap) ----

  onSearch(text: string): void {
    this.search$.next(text);
  }

  setTipo(tipo: string): void {
    this.setParams({ tipo: tipo || null, page: null });
  }

  setFiltro(filtro: AtmapFiltro): void {
    this.setParams({ stato: filtro === 'tutte' ? null : filtro, page: null });
  }

  /** Cambio pagina: si resta dove si è, salvo che l'inizio della tabella sia sopra lo schermo. */
  goTo(page: number): void {
    const el = this.tableTop?.nativeElement;
    const tableY = el ? el.getBoundingClientRect().top + window.scrollY - 16 : 0;
    this.setParams({ page: page > 1 ? page : null }, Math.min(window.scrollY, tableY));
  }

  open(row: AtmapMonitorRow): void {
    this.returnFocusTo = this.nameId(row);
    this.setParams({ pa: row.codiceIpa });
  }

  close(): void {
    this.setParams({ pa: null });
    const id = this.returnFocusTo;
    setTimeout(() => id && document.getElementById(id)?.focus());
  }

  /** Spec 016 (D-B, D-G): il pannello ha letto un record più recente: aggiorna la riga e i conteggi. */
  onUpdated(record: RpctAtMap): void {
    const row = this.data?.rows.find(r => r.codiceIpa === record.codiceIpa);
    if (!row) return;
    row.stato = atmapStato(record);
    row.recordId = record.id;
    row.url = record.url;
    row.tramite = record.found ? tramiteLabel(record.discoveredBy, record.format, record.url) : null;
    row.ultimoControllo = record.updatedAt || record.createdAt;
    row.errorMessage = record.errorMessage;
    this.recompute();
  }

  /** Codice della tipologia seguito dalla descrizione (es. "L6 – Comuni e loro Consorzi e Associazioni"). */
  tipologiaConCodice(codice: string | null, label: string): string {
    return codice && codice !== label ? `${codice} – ${label}` : label;
  }

  /** Scarica in CSV le amministrazioni che rispettano ricerca e filtri attivi (tutte le pagine). */
  downloadCsv(): void {
    const header = ['Codice IPA', 'Amministrazione', 'Codice tipologia', 'Tipologia', 'Stato AT map',
      'Individuata tramite', 'URL AT map', 'Ultimo controllo', 'Errore'];
    const lines = this.filtered.map(r => [
      r.codiceIpa, r.nome, r.codiceTipologia || '', r.tipologia === '—' ? '' : r.tipologia, this.statoLabel[r.stato],
      r.tramite || '', r.url || '', r.ultimoControllo ? r.ultimoControllo.substring(0, 10) : '', r.errorMessage || ''
    ]);
    const cell = (value: string) => {
      // Spec 020 (FR-003): URL ed errori arrivano dai siti delle PA; un apice evita che Excel li esegua come formule
      const s = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
      return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const csv = [header, ...lines].map(l => l.map(cell).join(';')).join('\r\n');
    // BOM: Excel apre correttamente le lettere accentate
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `monitoraggio-atmap-${new Date().toISOString().substring(0, 10)}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url));
  }

  nameId(row: AtmapMonitorRow): string {
    return `atm-name-${row.codiceIpa}`;
  }

  isWarn(row: AtmapMonitorRow): boolean {
    return row.stato === 'NON_PRESENTE' || row.stato === 'SCHEMA_NON_VALIDO';
  }

  private setParams(params: Record<string, string | number | null>, scrollTo = window.scrollY): void {
    this.keepScrollAt = { top: scrollTo, at: Date.now() };
    this.router.navigate([], { relativeTo: this.route, queryParams: params, queryParamsHandling: 'merge' });
  }

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }
}
