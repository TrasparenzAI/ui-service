import { Component, ElementRef, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { ActivatedRoute, Router, Scroll } from '@angular/router';
import { Subject } from 'rxjs';
import { auditTime, debounceTime, filter, takeUntil } from 'rxjs/operators';
import { RpctAtMap } from '../rpct/rpct-atmap.service';
import { RpctScanService } from '../rpct/rpct-scan.service';
import {
  ATMAP_STATO_ICON, ATMAP_STATO_LABEL, AtmapMonitorData, AtmapMonitorRow, AtmapMonitorService, AtmapStato, atmapStato,
  normalizeSearch, tramiteLabel
} from './atmap-monitor.service';
import { AtmapSchemaService } from './atmap-schema.service';
import { origineLabel, origineTitle, schemaNelFile } from './atmap-schema-detector';
import {
  AtmapChip, AtmapDich, AtmapFiltro, AtmapSchemaFilter, AtmapTile, AtmapVer, FILTRI, canPick, clickTile, computeView, filterChips, isTileActive
} from './atmap-monitor-filters';

/**
 * Spec 016: Monitoraggio AT map (solo ADMIN e SUPERUSER).
 * Dati caricati una volta (AtmapMonitorService); ricerca, filtri e paginazione in memoria, stato nei query param.
 */
@Component({
  selector: 'app-atmap-monitor',
  templateUrl: './atmap-monitor.component.html',
  standalone: false,
  styleUrls: ['../rpct/rpct-spinner.css', '../rpct/rpct-common.css', './atmap-monitor.component.css', './atmap-monitor-schema.css'],
  providers: [AtmapMonitorService, RpctScanService]
})
export class AtmapMonitorComponent implements OnInit, OnDestroy {

  readonly pageSize = 15;
  readonly filtri = FILTRI;
  readonly statoLabel = ATMAP_STATO_LABEL;
  readonly statoIcon = ATMAP_STATO_ICON;
  readonly filtroLabel: Record<AtmapFiltro, string> = {
    tutte: 'Tutte', con: 'Con AT map', senza: 'Senza AT map', nonverificate: 'Non verificabili'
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
  summary = { totale: 0, presente: 0, nonPresente: 0, nonVerificata: 0 };
  counts: Record<AtmapFiltro, number> = { tutte: 0, con: 0, senza: 0, nonverificate: 0 };
  /** Amministrazioni per tipologia con gli altri filtri attivi. */
  tipoCounts: Record<string, number> = {};
  filtered: AtmapMonitorRow[] = [];
  pageRows: AtmapMonitorRow[] = [];
  selected: AtmapMonitorRow | null = null;
  // Spec 021: filtri e riepilogo dello schema
  ver: AtmapVer = '';
  dich: AtmapDich = '';
  /** Spec 021 (FR-024): chip di "Stai filtrando su". */
  chips: AtmapChip[] = [];
  analysis = { done: 0, total: 0 };
  /** Conteggi per ogni scelta dei filtri dello schema ("gruppo:valore"). */
  facets: Record<string, number> = {};
  readonly schemaGroups: { name: AtmapSchemaFilter; label: string; options: { value: string; label: string }[] }[] = [
    // Le versioni arrivano dall'elenco degli schemi (assets/atmap-schemas/index.json): vedi loadVersions()
    { name: 'ver', label: 'Schema adottato', options: [{ value: 'nr', label: 'Non rilevato' }] },
    { name: 'dich', label: 'Schema nel file', options: [
      { value: 'si', label: 'Indicato' }, { value: 'no', label: 'Non indicato' },
      { value: 'altro', label: 'Non riconosciuto' }
    ] }
  ];
  /** Spec 021: versione dello schema da adottare, dall'elenco degli schemi. */
  ufficiale = '';
  readonly origineLabel = origineLabel;
  readonly origineTitle = origineTitle;
  private analyzed$ = new Subject<void>();

  private search$ = new Subject<string>();
  private destroy$ = new Subject<void>();
  private returnFocusTo: string | null = null;
  /** Posizione da ripristinare dopo la navigazione (il router torna in cima a ogni cambio di URL). */
  private keepScrollAt: { top: number; at: number } | null = null;

  @ViewChild('chipsBox') chipsBox?: ElementRef<HTMLElement>;
  @ViewChild('tableTop') tableTop?: ElementRef<HTMLElement>;

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private monitorService: AtmapMonitorService,
    private schemaService: AtmapSchemaService
  ) {}

  ngOnInit(): void {
    this.loadVersions();
    this.route.queryParamMap.pipe(takeUntil(this.destroy$)).subscribe(params => {
      this.q = params.get('q') || '';
      this.searchText = this.q;
      this.tipo = params.get('tipo') || '';
      const stato = params.get('stato') as AtmapFiltro;
      this.filtro = FILTRI.includes(stato) ? stato : 'tutte';
      this.page = Math.max(1, Number(params.get('page')) || 1);
      this.pa = params.get('pa');
      const ver = params.get('ver') as AtmapVer;
      this.ver = ver === 'nr' || /^v[0-9][0-9.]*$/.test(ver || '') ? ver : '';
      const dich = params.get('dich') as AtmapDich;
      this.dich = ['si', 'no', 'altro'].includes(dich) ? dich : '';
      this.recompute();
    });
    // Si confronta con la ricerca attiva, non con l'ultimo testo scritto: riquadri e chip la cambiano senza passare di qui
    this.search$.pipe(debounceTime(300), filter(q => q.trim() !== this.q), takeUntil(this.destroy$))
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
    // Spec 021: durante l'analisi degli schemi i conteggi si aggiornano al massimo 3 volte al secondo
    this.analyzed$.pipe(auditTime(300), takeUntil(this.destroy$)).subscribe(() => this.recompute());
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
        this.analyzeSchemas();
      },
      error: () => {
        this.loading = false;
        this.loadError = true;
      }
    });
  }

  /** Spec 021 (FR-013): analisi dello schema di tutte le AT map trovate, in background. */
  private analyzeSchemas(): void {
    if (!this.data) return;
    this.monitorService.analyzeAll(this.data.rows, (done, total) => this.analysis = { done, total })
      .pipe(takeUntil(this.destroy$))
      .subscribe({ next: () => this.analyzed$.next(), complete: () => this.recompute() });
  }

  get analyzing(): boolean {
    return this.analysis.done < this.analysis.total;
  }

  /** Spec 021: opzioni del filtro "Schema adottato" dall'elenco degli schemi, quello da adottare per primo. */
  private loadVersions(): void {
    this.schemaService.schemas().pipe(takeUntil(this.destroy$)).subscribe(set => {
      if (!set) return;
      this.ufficiale = set.ufficiale;
      const versioni = set.versioni.map(v => v.versione)
        .sort((a, b) => a === set.ufficiale ? -1 : b === set.ufficiale ? 1 : b.localeCompare(a, undefined, { numeric: true }));
      this.schemaGroups[0].options = [
        ...versioni.map(v => ({ value: v, label: v })),
        { value: 'nr', label: 'Non rilevato' }
      ];
      this.recompute();
    });
  }

  /** Spec 021 (FR-024): filtri attivi, con le stesse parole dei menu. */
  private activeChips(): AtmapChip[] {
    const t = this.tipologie.find(x => x.codice === this.tipo);
    return filterChips(this.filtro, [
      { key: 'tipo', label: 'Tipologia', value: t ? this.tipologiaConCodice(t.codice, t.label) : this.tipo },
      ...this.schemaGroups.map(g => {
        const value = this.schemaValue(g.name);
        return { key: g.name, label: g.label, value: g.options.find(o => o.value === value)?.label || value };
      }),
      { key: 'q', label: 'Ricerca', value: this.q.trim() }
    ]);
  }

  /** Torna alla vista base: tutte le amministrazioni, menu e ricerca ai valori predefiniti. */
  clearFilters(): void {
    this.setTile('tutte');
    setTimeout(() => this.chipsBox?.nativeElement.focus());
  }

  /** Toglie un solo filtro; gli altri restano. */
  removeChip(chip: AtmapChip): void {
    if (!chip.key) return;
    if (chip.key === 'q') {
      this.searchText = '';
      this.search$.next('');
    }
    this.setParams({ [chip.key === 'filtro' ? 'stato' : chip.key]: null, page: null });
    // Il pulsante premuto sparisce: il focus resta sulla riga dei filtri attivi
    setTimeout(() => this.chipsBox?.nativeElement.focus());
  }

  get schemaFilterActive(): boolean {
    return !!(this.ver || this.dich);
  }

  get progressPct(): number {
    return Math.round(this.progress.done / Math.max(1, this.progress.total) * 100);
  }

  /** Ricalcola riepilogo, conteggi, righe filtrate e pagina visibile. */
  private recompute(): void {
    const rows = this.data?.rows || [];
    const s = { totale: rows.length, presente: 0, nonPresente: 0, nonVerificata: 0 };
    rows.forEach(r => {
      if (r.stato === 'PRESENTE') s.presente++;
      else if (r.stato === 'NON_PRESENTE') s.nonPresente++;
      else s.nonVerificata++;
    });
    this.summary = s;

    // Spec 016/021: filtri e conteggi di ogni scelta (atmap-monitor-filters.ts)
    const view = computeView(rows, this.filterState, {
      ver: this.schemaGroups[0].options.map(o => o.value),
      dich: this.schemaGroups[1].options.map(o => o.value)
    });
    this.facets = view.facets;
    this.counts = view.counts;
    this.tipoCounts = view.tipoCounts;
    this.filtered = view.filtered;
    this.chips = this.activeChips();
    if (this.page > this.pages) this.page = this.pages;
    const start = (this.page - 1) * this.pageSize;
    this.pageRows = this.filtered.slice(start, start + this.pageSize);
    this.selected = this.pa ? rows.find(r => r.codiceIpa === this.pa) || null : null;
  }

  isSchemaLoading(row: AtmapMonitorRow): boolean {
    return row.recordId !== null && row.schema === undefined;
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
    return `Presente ${s.presente}, Non presente ${s.nonPresente}, Non verificabile ${s.nonVerificata}`;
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

  /**
   * Riquadri in alto: viste complete (azzerano gli altri filtri), così la lista ha il numero del riquadro;
   * un secondo clic sul riquadro attivo torna a tutte. I menu a tendina restano combinabili.
   */
  setTile(tile: AtmapTile): void {
    const s = clickTile(this.filterState, tile);
    this.searchText = s.q;
    // Annulla una ricerca appena scritta e non ancora applicata
    this.search$.next(s.q);
    this.setParams({ q: s.q || null, tipo: s.tipo || null, stato: s.filtro === 'tutte' ? null : s.filtro,
      ver: s.ver || null, dich: s.dich || null, page: null });
  }

  tileActive(tile: AtmapTile): boolean {
    return isTileActive(this.filterState, tile);
  }

  /** Stato dei filtri per atmap-monitor-filters.ts (ricerca normalizzata). */
  private get filterState() {
    return { q: normalizeSearch(this.q.trim()), tipo: this.tipo, filtro: this.filtro, ver: this.ver, dich: this.dich };
  }

  /** Scelta di un menu selezionabile: dà almeno una amministrazione con gli altri filtri (o i numeri sono provvisori). */
  pickable(count: number, selected: boolean, schemaMenu = false): boolean {
    return canPick(count, selected, this.analyzing && (schemaMenu || this.schemaFilterActive));
  }

  /** Spec 021: un filtro dello schema (gli altri restano come sono: AND). */
  setSchemaFilter(name: AtmapSchemaFilter, value: string): void {
    this.setParams({ [name]: value || null, page: null });
  }

  schemaValue(name: AtmapSchemaFilter): string {
    return name === 'ver' ? this.ver : this.dich;
  }

  /** Numero di righe con quella scelta, tenendo conto di tutti gli altri filtri attivi. */
  facet(name: AtmapSchemaFilter, value: string): number {
    return this.facets[`${name}:${value}`] || 0;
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
    // Spec 021: nuovo file = schema da rileggere
    row.schema = record.found ? undefined : null;
    if (record.found) {
      this.monitorService.analyzeRecord(record.id).pipe(takeUntil(this.destroy$)).subscribe(a => {
        row.schema = a;
        this.recompute();
      });
    }
    this.recompute();
  }

  /** Codice della tipologia seguito dalla descrizione (es. "L6 – Comuni e loro Consorzi e Associazioni"). */
  tipologiaConCodice(codice: string | null, label: string): string {
    return codice && codice !== label ? `${codice} – ${label}` : label;
  }

  /** Scarica in CSV le amministrazioni che rispettano ricerca e filtri attivi (tutte le pagine). */
  downloadCsv(): void {
    // Spec 021 (FR-014): colonne dello schema (vuote se l'AT map non c'è o il file non si legge)
    const header = ['Codice IPA', 'Amministrazione', 'Codice tipologia', 'Tipologia', 'Stato AT map',
      'Individuata tramite', 'URL AT map', 'Ultimo controllo', 'Errore',
      'Schema adottato', 'Schema nel file', 'Riferimento scritto nel file'];
    const lines = this.filtered.map(r => {
      const a = r.schema;
      return [
        r.codiceIpa, this.nomeOf(r), r.codiceTipologia || '', r.tipologia === '—' ? '' : r.tipologia, this.statoLabel[r.stato],
        r.tramite || '', r.url || '', r.ultimoControllo ? r.ultimoControllo.substring(0, 10) : '', r.errorMessage || '',
        a ? (a.versione || 'Non rilevato') : '', a ? schemaNelFile(a) : '', a?.dichiarazione || ''
      ];
    });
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

  /** Spec 021 (FR-005): nome mostrato; per un codice non più in elenco lo si dice. */
  nomeOf(row: AtmapMonitorRow): string {
    return row.nome || (row.fuoriElenco ? 'Amministrazione non più in elenco' : row.codiceIpa);
  }

  nameId(row: AtmapMonitorRow): string {
    return `atm-name-${row.codiceIpa}`;
  }

  isWarn(row: AtmapMonitorRow): boolean {
    return row.stato === 'NON_PRESENTE';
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
