import { ChangeDetectorRef, Component, ElementRef, NgZone, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { ActivatedRoute, Router } from '@angular/router';
import { filter, take, catchError, switchMap, map, distinctUntilChanged, takeUntil, tap } from 'rxjs/operators';
import { forkJoin, Observable, of, Subject, Subscription, timer } from 'rxjs';
import { OidcSecurityService } from 'angular-auth-oidc-client';
import { environment } from '../../../environments/environment';
import { AuthGuard } from '../../auth/auth-guard';
import { CompanyService } from '../company/company.service';
import { Company } from '../company/company.model';
import { Workflow, Status } from '../conductor/workflow.model';
import { RpctCounts, RpctCountsService, RpctNonConforme, RpctScan, RpctScanOrigin } from './rpct-counts.service';
import { RpctScanService } from './rpct-scan.service';
import { ApiMessageService, MessageType } from '../api-message.service';
import { isRunningStatus, rpctStateClass, rpctStateLabel } from './rpct-status';
import { RpctAtmapService, RpctAtMapState } from './rpct-atmap.service';
import { RPCT_TOOLTIPS } from './rpct-tooltips';
import { canReadAllAtMaps, rpctIpas } from './rpct-user';

interface HistoryRow {
  workflowId: string;
  startTime: Date;
  status: string;
  badge: string;
  origin: RpctScanOrigin;
  rootRule: string | null;
  // Spec 011: undefined = da caricare, null = non disponibili (errore o nessun risultato)
  counts?: RpctCounts | null;
}

/** Spec 010: dati di un caricamento completo della pagina (solo l'ultimo richiesto viene applicato). */
interface DetailData {
  codiceIpa: string;
  company: Company | null;
  scans: RpctScan[];
  globalsFailed: boolean;
  last: RpctScan | null;
  lastCounts: RpctCounts | null;
}

/** Spec 014: viste del grafico "Andamento". */
export type RpctTrendView = 'mesi12' | 'mese';

/** Spec 014: posizione sull'asse del grafico (un mese o una scansione). */
interface TrendSlot {
  x: number;
  label: string;
  showLabel: boolean;
}

/** Spec 014: punto del grafico "Andamento" (una scansione). */
interface TrendPoint {
  x: number;
  y: number;
  title: string;
  // Spec 014: arancio se nella scansione manca almeno una sezione, verde se ci sono tutte
  warn: boolean;
}

/** Spec 014: grafico "Andamento" già calcolato per il template (SVG inline). */
interface TrendChart {
  width: number;
  height: number;
  left: number;
  right: number;
  hi: number;
  lo: number;
  hiY: number;
  loY: number;
  slots: TrendSlot[];
  points: TrendPoint[];
  segments: string[];
  aria: string;
  // Spec 014: scansione in corso: nessun valore, tratteggio dall'ultimo punto, punto che lampeggia e cartellino
  running: { x: number; fromX: number; y: number; labelX: number; labelY: number; tag: string; title: string } | null;
}

interface ScanCounts {
  date: Date;
  counts: RpctCounts;
}

const MONTHS = ['gen', 'feb', 'mar', 'apr', 'mag', 'giu', 'lug', 'ago', 'set', 'ott', 'nov', 'dic'];

const PAGE_SIZE = 5;
const POLLING_MS = 30000;

@Component({
  selector: 'app-rpct-detail',
  templateUrl: './rpct-detail.component.html',
  standalone: false,
  styleUrls: ['./rpct-spinner.css', './rpct-common.css', './rpct-detail.component.css', './rpct-detail-v2.component.css'],
  providers: [RpctCountsService, RpctScanService, RpctAtmapService]
})
export class RpctDetailComponent implements OnInit, OnDestroy {

  readonly t = RPCT_TOOLTIPS;
  readonly pageSize = PAGE_SIZE;

  codiceIpa: string | null = null;
  accessDenied = false;
  /** Spec 021: true se l'ente è tra quelli assegnati all'utente come RPCT. */
  ownPa = false;
  isLoading = true;

  company: Company | null = null;
  lastWorkflow: Workflow | null = null;
  lastOrigin: RpctScanOrigin | null = null;
  // Spec 011: conteggi dell'ultima scansione completata (sezioni della regola, come il gauge)
  lastCounts: RpctCounts | null = null;
  // Spec 011: la lettura dei risultati dell'ultima scansione è fallita (diverso da "nessun risultato")
  lastCountsFailed = false;
  hasRunning = false;
  nonConformi: RpctNonConforme[] = [];
  // Spec 014: fascia delle sezioni mancanti (chiusa all'apertura della pagina)
  stripOpen = false;
  // Spec 014: grafico Andamento
  trend: TrendChart | null = null;
  // Spec 014: vista del grafico e conteggi delle scansioni completate (dalla più recente)
  trendView: RpctTrendView = 'mesi12';
  trendLoading = true;
  private scanCounts: ScanCounts[] = [];
  // Spec 014: badge di conformità (immagine del badge-service)
  badgeError = false;
  // Spec 015: larghezza del grafico in px (aggiornata dal ResizeObserver)
  private trendWidth = 600;
  private trendObserver: ResizeObserver | null = null;
  isStartingScan = false;

  // Spec 011: storico completo (dedicate + globali), 5 per pagina, conteggi solo per la pagina visibile
  historyRows: HistoryRow[] = [];
  historyPage = 1;
  private countsCache = new Map<string, RpctCounts | null>();
  private pendingCounts = new Set<string>();

  // Spec 008: ultima AT map della PA (null = in caricamento)
  atMapState: RpctAtMapState | null = null;

  // Spec 006: scansione globale in corso (confermata dal Conductor), blocca l'avvio manuale
  hasGlobalRunning = false;
  // Spec 010 (F4): elenco delle globali non leggibile: avvio bloccato finché la verifica non riesce
  globalCheckFailed = false;
  // Spec 010 (F5): sessione scaduta durante l'avvio
  sessionExpired = false;

  // Spec 003: workflowId delle scansioni dedicate in corso, seguite con polling
  private runningIds = new Set<string>();
  // Spec 006: workflowId delle scansioni globali in corso, seguite con lo stesso polling
  private globalRunningIds = new Set<string>();
  // Spec 010 (F10): scansioni avviate dalla pagina non ancora elencate dal backend
  private pendingStarts = new Map<string, HistoryRow>();
  private pollingSub: Subscription | null = null;
  private atmapSub: Subscription | null = null;

  // Spec 010 (F1, F10): ricaricamenti in coda (vince l'ultimo) e chiusura di tutto all'uscita
  private reload$ = new Subject<string>();
  private destroy$ = new Subject<void>();
  private destroyed = false;

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private oidcSecurityService: OidcSecurityService,
    private authGuard: AuthGuard,
    private companyService: CompanyService,
    private rpctCountsService: RpctCountsService,
    private rpctScanService: RpctScanService,
    private apiMessageService: ApiMessageService,
    private rpctAtmapService: RpctAtmapService,
    private zone: NgZone,
    private cdr: ChangeDetectorRef
  ) {}

  /**
   * Spec 015 (FR-001): il grafico è disegnato alla larghezza reale della card (1 unità SVG = 1 px),
   * così i testi restano a 13 px a ogni larghezza. La card esiste solo dopo il caricamento.
   */
  @ViewChild('trendCard') set trendCard(ref: ElementRef<HTMLElement> | undefined) {
    this.trendObserver?.disconnect();
    this.trendObserver = null;
    if (!ref || typeof ResizeObserver === 'undefined') return;
    const card = ref.nativeElement;
    this.trendObserver = new ResizeObserver(() => {
      // Card nascosta sotto 992 px (FR-000) o non ancora visibile: nessun ricalcolo
      const width = Math.round(card.clientWidth - 48);
      if (width < 200 || Math.abs(width - this.trendWidth) < 4) return;
      this.zone.run(() => {
        this.trendWidth = width;
        if (!this.trendLoading) this.trend = this.buildTrend(this.trendView);
        this.cdr.markForCheck();
      });
    });
    this.trendObserver.observe(card);
  }

  ngOnInit(): void {
    this.reload$.pipe(
      tap(codiceIpa => this.loadAtmap(codiceIpa)),
      switchMap(codiceIpa => this.load(codiceIpa)),
      takeUntil(this.destroy$)
    ).subscribe(data => this.apply(data));

    // Spec 010 (F11c): la pagina segue il codice nell'URL e rifà il controllo di accesso a ogni cambio
    this.route.paramMap.pipe(
      map(params => params.get('codiceIpa') || ''),
      distinctUntilChanged(),
      switchMap(codiceIpa => this.access(codiceIpa).pipe(map(access => ({ codiceIpa, ...access })))),
      takeUntil(this.destroy$)
    ).subscribe(({ codiceIpa, allowed, ownPa }) => {
      this.reset();
      this.ownPa = ownPa;
      if (allowed) {
        this.codiceIpa = codiceIpa;
        this.reload();
      } else {
        this.accessDenied = true;
        this.isLoading = false;
      }
    });
  }

  /**
   * Spec 010 (F2, F3): attende i dati utente e confronta il codice con rpct_ipas normalizzato.
   * Spec 021 (FR-002): ADMIN e SUPERUSER vedono il dettaglio di qualsiasi ente.
   */
  private access(codiceIpa: string): Observable<{ allowed: boolean; ownPa: boolean }> {
    if (this.authGuard.isDevAuthBypassEnabled()) {
      const ownPa = rpctIpas(this.authGuard.getDevBypassUserData()).includes(codiceIpa);
      return of({ allowed: true, ownPa });
    }
    if (!environment.oidc.enable) return of({ allowed: false, ownPa: false });
    return this.oidcSecurityService.userData$.pipe(
      filter(({ userData }) => !!userData),
      take(1),
      map(({ userData }) => {
        const ownPa = rpctIpas(userData).includes(codiceIpa);
        return { allowed: ownPa || canReadAllAtMaps(userData), ownPa };
      })
    );
  }

  /** Spec 010 (F11c): stato iniziale per un nuovo codice IPA. */
  private reset(): void {
    this.stopPolling();
    this.atmapSub?.unsubscribe();
    this.codiceIpa = null;
    this.accessDenied = false;
    this.isLoading = true;
    this.company = null;
    this.lastWorkflow = null;
    this.lastOrigin = null;
    this.lastCounts = null;
    this.lastCountsFailed = false;
    this.nonConformi = [];
    this.stripOpen = false;
    this.trend = null;
    this.trendLoading = true;
    this.scanCounts = [];
    this.badgeError = false;
    this.isStartingScan = false;
    this.historyRows = [];
    this.historyPage = 1;
    this.countsCache.clear();
    this.pendingCounts.clear();
    this.pendingStarts.clear();
    this.atMapState = null;
    this.hasRunning = false;
    this.hasGlobalRunning = false;
    this.globalCheckFailed = false;
    this.sessionExpired = false;
    this.runningIds.clear();
    this.globalRunningIds.clear();
  }

  /** Richiede un nuovo caricamento della PA corrente (spec 010 F10: annulla quello in corso). */
  reload(): void {
    if (this.codiceIpa && !this.destroyed) this.reload$.next(this.codiceIpa);
  }

  /** Spec 008: AT map caricata a parte, non blocca la pagina. */
  private loadAtmap(codiceIpa: string): void {
    this.atmapSub?.unsubscribe();
    this.atmapSub = this.rpctAtmapService.last(codiceIpa).pipe(takeUntil(this.destroy$))
      .subscribe(state => this.atMapState = state);
  }

  /** Spec 001/006/011: azienda, scansioni (dedicate + globali) e conteggi dell'ultima completata. */
  private load(codiceIpa: string): Observable<DetailData> {
    // Spec 010 (F4): distingue "nessuna globale" da "globali non leggibili"
    const globals$ = this.rpctCountsService.globalScans(true).pipe(
      map(globals => ({ globals, failed: false })),
      catchError(() => of({ globals: [] as RpctScan[], failed: true }))
    );
    return forkJoin({
      companies: this.companyService.getAll({ codiceIpa, size: 1 }).pipe(catchError(() => of([]))),
      globals: globals$
    }).pipe(
      switchMap(({ companies, globals }) => this.rpctCountsService.listScans(codiceIpa, globals.globals, true).pipe(
        switchMap(scans => {
          const last = scans.find(s => s.workflow.isCompleted) || null;
          const lastCounts$ = last
            ? this.rpctCountsService.countFor(codiceIpa, last.workflow.workflowId, last.workflow.root_rule)
            : of(null);
          return lastCounts$.pipe(map(lastCounts => ({
            codiceIpa,
            company: (companies as Company[])[0] || null,
            scans,
            globalsFailed: globals.failed,
            last,
            lastCounts
          })));
        })
      ))
    );
  }

  private apply(data: DetailData): void {
    if (data.codiceIpa !== this.codiceIpa) return;
    this.company = data.company;
    this.globalCheckFailed = data.globalsFailed;

    // Spec 010 (F10): le scansioni appena avviate restano finché il backend non le elenca
    const listed = new Set(data.scans.map(s => s.workflow.workflowId));
    [...this.pendingStarts.keys()].filter(id => listed.has(id)).forEach(id => this.pendingStarts.delete(id));

    // hasRunning = dedicate; hasGlobalRunning = globali confermate dal Conductor (spec 006)
    const running = data.scans.filter(s => s.origin === 'dedicata' && s.workflow.isRunning);
    this.runningIds = new Set([...running.map(s => s.workflow.workflowId), ...this.pendingStarts.keys()]);
    this.hasRunning = this.runningIds.size > 0;
    this.setGlobalRunning(data.scans);

    this.lastWorkflow = data.last?.workflow || null;
    this.lastOrigin = data.last?.origin || null;
    // Spec 011: report e sezioni non conformi dalla stessa fonte dei conteggi (sezioni della regola)
    this.lastCounts = data.lastCounts && data.lastCounts.hasResults ? data.lastCounts : null;
    this.lastCountsFailed = !!data.last && data.lastCounts === null;
    this.nonConformi = this.lastCounts?.nonConformi || [];
    if (this.lastWorkflow && data.lastCounts) this.countsCache.set(this.lastWorkflow.workflowId, data.lastCounts);

    this.historyRows = [...this.pendingStarts.values(), ...data.scans.map(scan => this.toHistoryRow(scan))];
    this.historyPage = Math.min(this.historyPage, this.historyPages);

    this.isLoading = false;
    this.loadPageCounts();
    this.refreshDerived();
    this.syncPolling();
  }

  private toHistoryRow(scan: RpctScan): HistoryRow {
    const w = scan.workflow;
    const row: HistoryRow = {
      workflowId: w.workflowId,
      startTime: w.startTime,
      status: w.status,
      badge: w.badge,
      origin: scan.origin,
      rootRule: w.root_rule || null
    };
    if (!w.isRunning && this.countsCache.has(w.workflowId)) row.counts = this.countsCache.get(w.workflowId);
    return row;
  }

  /**
   * Spec 011: conteggi per le righe della pagina visibile; quelli delle scansioni terminate restano in cache.
   * Spec 014: anche per tutte le scansioni completate, usate dal grafico Andamento.
   */
  private loadPageCounts(): void {
    if (!this.codiceIpa) return;
    const codiceIpa = this.codiceIpa;
    const rows = [...new Set([...this.historyItems, ...this.completedRows])];
    rows
      .filter(row => row.counts === undefined && !this.isRunning(row.status) && !this.pendingCounts.has(row.workflowId))
      .forEach(row => {
        this.pendingCounts.add(row.workflowId);
        this.rpctCountsService.countFor(codiceIpa, row.workflowId, row.rootRule).pipe(
          takeUntil(this.destroy$)
        ).subscribe(counts => {
          // I conteggi sono per PA: una risposta arrivata dopo un cambio di codice si scarta
          if (codiceIpa !== this.codiceIpa) return;
          this.pendingCounts.delete(row.workflowId);
          this.countsCache.set(row.workflowId, counts);
          row.counts = counts;
          this.refreshDerived();
        });
      });
  }

  /**
   * Spec 014: scansioni completate (dalla più recente) che il grafico Andamento può mostrare:
   * solo dal primo giorno di 11 mesi fa, il periodo della vista più ampia ("Ultimo anno").
   * Le scansioni più vecchie non servono e i loro conteggi non vengono scaricati.
   */
  private get completedRows(): HistoryRow[] {
    const now = new Date();
    const from = new Date(now.getFullYear(), now.getMonth() - 11, 1).getTime();
    return this.historyRows.filter(row => row.status === Status.COMPLETED && row.startTime?.getTime() >= from);
  }

  /** Spec 014: ricalcola il grafico Andamento quando sono arrivati tutti i conteggi delle scansioni completate. */
  private refreshDerived(): void {
    const rows = this.completedRows;
    this.trendLoading = !rows.every(row => row.counts !== undefined);
    if (this.trendLoading) {
      this.trend = null;
      return;
    }
    // Le scansioni senza risultati o non leggibili restano fuori
    this.scanCounts = rows
      .filter(row => !!row.counts && row.counts.hasResults)
      .map(row => ({ date: row.startTime, counts: row.counts as RpctCounts }));
    this.trend = this.buildTrend(this.trendView);
  }

  /** Spec 014: cambio della vista del grafico (Ultimo anno / Ultimo mese). */
  setTrendView(view: RpctTrendView): void {
    this.trendView = view;
    if (!this.trendLoading) this.trend = this.buildTrend(view);
  }

  /** Spec 014: posizioni dell'asse e scansione mostrata in ciascuna, per la vista scelta. */
  private trendSlots(view: RpctTrendView): { label: string; title: string; scan: ScanCounts | null }[] {
    const scans = this.scanCounts; // dalla più recente
    const now = new Date();
    if (view === 'mesi12') {
      const slots: { label: string; title: string; scan: ScanCounts | null }[] = [];
      for (let i = 11; i >= 0; i--) {
        const month = new Date(now.getFullYear(), now.getMonth() - i, 1);
        const scan = scans.find(s => s.date.getFullYear() === month.getFullYear() && s.date.getMonth() === month.getMonth()) || null;
        slots.push({ label: MONTHS[month.getMonth()], title: `${MONTHS[month.getMonth()]} ${month.getFullYear()}`, scan });
      }
      return slots;
    }
    const from = now.getTime() - 30 * 24 * 3600 * 1000;
    return scans.filter(s => s.date.getTime() >= from).reverse().map(scan => {
      const label = `${String(scan.date.getDate()).padStart(2, '0')}/${String(scan.date.getMonth() + 1).padStart(2, '0')}`;
      return { label, title: label, scan };
    });
  }

  /** Spec 014: grafico a linea delle sezioni presenti; un'unica linea collega tutti i punti. */
  private buildTrend(view: RpctTrendView): TrendChart | null {
    const raw = this.trendSlots(view);
    const withData = raw.filter(slot => !!slot.scan);
    if (!withData.length) return null;
    // Spec 014: posizione della scansione in corso (mese o nuova data in coda)
    const started = this.runningKind ? this.runningStartedAt : null;
    let runningIndex = -1;
    if (started) {
      const now = new Date();
      if (view === 'mesi12') {
        const diff = (now.getFullYear() - started.getFullYear()) * 12 + now.getMonth() - started.getMonth();
        runningIndex = diff >= 0 && diff < 12 ? 11 - diff : -1;
      } else {
        const label = `${String(started.getDate()).padStart(2, '0')}/${String(started.getMonth() + 1).padStart(2, '0')}`;
        raw.push({ label, title: label, scan: null });
        runningIndex = raw.length - 1;
      }
    }
    // Spec 014: viewBox largo quanto la card; margini per separare i numeri dell'asse Y e le etichette in basso
    const width = this.trendWidth, height = 214, left = 60, right = 16, top = 14, bottom = 42;
    const values = withData.map(slot => (slot.scan as ScanCounts).counts.sezioniOk);
    const hi = Math.max(...withData.map(slot => (slot.scan as ScanCounts).counts.total), ...values);
    const lo = Math.max(0, Math.min(...values, hi - 10));
    const span = Math.max(1, hi - lo);
    const n = raw.length;
    const x = (i: number) => n === 1 ? (left + width - right) / 2 : left + i * (width - left - right) / (n - 1);
    const y = (v: number) => top + (hi - v) / span * (height - top - bottom);
    // Etichette: "Ultimo mese" con più di 6 scansioni solo la prima e l'ultima;
    // Spec 015 (FR-002): con meno di 36 px tra un'etichetta e l'altra, una sì e una no (sempre la prima e l'ultima)
    const step = n > 1 ? (width - left - right) / (n - 1) : width;
    const showLabel = (i: number) => {
      if (i === 0 || i === n - 1) return true;
      if (view === 'mese' && n > 6) return false;
      return step >= 36 || (i % 2 === 0 && i !== n - 2);
    };
    const slots = raw.map((slot, i) => ({ x: x(i), label: slot.label, showLabel: showLabel(i) }));
    const points: TrendPoint[] = [];
    raw.forEach((slot, i) => {
      if (!slot.scan) return;
      const { sezioniOk: ok, total } = slot.scan.counts;
      points.push({
        x: x(i), y: y(ok), warn: ok < total,
        title: `${slot.title} · scansione del ${slot.scan.date.toLocaleDateString('it-IT')}: ${ok}/${total} sezioni presenti`
      });
    });
    // Spec 014: un'unica linea che collega tutti i punti, anche sopra i periodi senza scansioni
    const segments = points.length > 1 ? [points.map(p => `${p.x},${p.y}`).join(' ')] : [];
    return {
      width, height, left, right, hi, lo,
      hiY: y(hi), loY: y(lo),
      slots, points, segments,
      aria: `Sezioni presenti: ${points.map(p => p.title).join('; ')}`,
      running: started && runningIndex >= 0 && points.length ? this.runningTag(points[points.length - 1], x(runningIndex), y(hi), y(lo), width,
        `Scansione ${this.runningKind} in corso dal ${started.toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' })}: il risultato comparirà al termine.`) : null
    };
  }

  /**
   * Spec 014: cartellino "in corso" con la punta sulla linea tratteggiata.
   * Sta a sinistra della linea (punta a destra); se non c'è spazio, a destra (punta a sinistra).
   */
  private runningTag(last: TrendPoint, x: number, hiY: number, loY: number, width: number, title: string): TrendChart['running'] {
    const body = 60, tip = 8, r = 4, half = 11;
    // Il punto che lampeggia è alla quota dell'ultimo valore; il cartellino sopra o sotto, dove c'è più spazio
    const cy = last.y - hiY > loY - last.y ? Math.max(hiY + half, last.y - 28) : Math.min(loY - half, last.y + 28);
    const d = x - body - tip >= 0 || x + body + tip > width ? -1 : 1;
    const x1 = x + tip * d, x0 = x + (tip + body) * d, top = cy - half, bot = cy + half;
    const tag = `M${x1},${top} L${x},${cy} L${x1},${bot} H${x0 - r * d} Q${x0},${bot} ${x0},${bot - r} V${top + r} Q${x0},${top} ${x0 - r * d},${top} Z`;
    return { x, fromX: last.x, y: last.y, labelX: x + (tip + body / 2) * d, labelY: cy + 1, tag, title };
  }

  /** Spec 014 / issue #65 (3): immagine del badge di conformità (badge-service dietro nginx, stessa origine). */
  get badgeUrl(): string {
    return new URL(`badge/${encodeURIComponent(this.codiceIpa || '')}.png`, document.baseURI).href;
  }

  /** Spec 014: codice HTML da incollare sul sito dell'amministrazione. */
  get badgeEmbedCode(): string {
    const page = new URL(`#/company-graph?codiceIpa=${encodeURIComponent(this.codiceIpa || '')}`, document.baseURI).href;
    const name = (this.company?.denominazioneEnte || this.codiceIpa || '').replace(/"/g, '&quot;');
    return `<a href="${page}" target="_blank" rel="noopener"><img src="${this.badgeUrl}" alt="Badge di conformità TrasparenzAI - ${name}" width="400" height="300"></a>`;
  }

  copyBadgeCode(): void {
    const code = this.badgeEmbedCode;
    const done = () => this.apiMessageService.sendMessage(MessageType.SUCCESS, 'Codice del badge copiato negli appunti.');
    const fail = () => this.apiMessageService.sendMessage(MessageType.ERROR, 'Impossibile copiare il codice del badge.');
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(code).then(done, fail);
    } else {
      fail();
    }
  }

  /** Spec 006: globali in corso (origin 'globale', già confermate dal Conductor). */
  private setGlobalRunning(scans: RpctScan[]): void {
    this.globalRunningIds = new Set(
      scans.filter(s => s.origin === 'globale' && s.workflow.isRunning).map(s => s.workflow.workflowId)
    );
    this.hasGlobalRunning = this.globalRunningIds.size > 0;
  }

  /** Spec 003/006/010: pulsante disabilitato se una scansione è in corso o la verifica non è possibile. */
  get startDisabled(): boolean {
    return this.hasRunning || this.hasGlobalRunning || this.globalCheckFailed || this.isLoading || this.isStartingScan;
  }

  /**
   * Spec 003: avvia la scansione e la mostra subito nello storico come RUNNING.
   * Spec 006: prima ricontrolla le globali; se una è in corso non avvia e blocca il pulsante.
   * Spec 010 (F4): se le globali non si possono leggere non avvia.
   */
  startScan(): void {
    if (!this.codiceIpa || this.startDisabled) return;
    const codiceIpa = this.codiceIpa;
    this.isStartingScan = true;
    this.sessionExpired = false;
    this.rpctCountsService.globalScans(true).pipe(takeUntil(this.destroy$)).subscribe({
      next: globals => {
        if (codiceIpa !== this.codiceIpa) return;
        this.globalCheckFailed = false;
        if (globals.some(s => s.workflow.isRunning)) {
          this.setGlobalRunning(globals);
          this.isStartingScan = false;
          this.apiMessageService.sendMessage(
            MessageType.WARNING,
            'È in corso una scansione globale: la scansione manuale potrà essere avviata al termine.'
          );
          this.syncPolling();
          return;
        }
        this.startDedicatedScan(codiceIpa);
      },
      error: () => {
        if (codiceIpa !== this.codiceIpa) return;
        this.isStartingScan = false;
        this.globalCheckFailed = true;
        this.apiMessageService.sendMessage(
          MessageType.WARNING,
          'Impossibile verificare se è in corso una scansione globale: la scansione non è stata avviata. Riprova più tardi.'
        );
      }
    });
  }

  /** Spec 003: avvio effettivo, dopo il ricontrollo delle globali. */
  private startDedicatedScan(codiceIpa: string): void {
    this.rpctScanService.start(codiceIpa).pipe(takeUntil(this.destroy$)).subscribe({
      next: workflowId => {
        if (codiceIpa !== this.codiceIpa) return;
        this.isStartingScan = false;
        this.apiMessageService.sendMessage(MessageType.SUCCESS, `Scansione avviata per ${codiceIpa}.`);
        // Spec 010 (F9): senza id non si può seguire la scansione → si ricarica dal backend
        if (!workflowId) {
          this.reload();
          return;
        }
        const row: HistoryRow = {
          workflowId,
          startTime: new Date(),
          status: Status.RUNNING,
          badge: 'primary',
          origin: 'dedicata',
          rootRule: null
        };
        this.pendingStarts.set(workflowId, row);
        this.historyRows = [row, ...this.historyRows];
        this.refreshDerived();
        // Spec 011: torna alla prima pagina per mostrare la riga in corso
        this.historyPage = 1;
        this.hasRunning = true;
        this.runningIds.add(workflowId);
        this.syncPolling();
      },
      error: (error: HttpErrorResponse) => {
        this.isAuthenticated().subscribe(authenticated => {
          if (codiceIpa !== this.codiceIpa) return;
          this.isStartingScan = false;
          // Spec 009: 409 = scansione della PA già in corso → ricarica per mostrare riga e blocco
          // Spec 010 (F5): 401 o sessione non più valida → invito a rifare l'accesso
          const { message, alreadyRunning, sessionExpired } =
            this.rpctScanService.startErrorMessage(error, codiceIpa, authenticated);
          this.sessionExpired = sessionExpired;
          this.apiMessageService.sendMessage(alreadyRunning ? MessageType.WARNING : MessageType.ERROR, message);
          if (alreadyRunning) this.reload();
        });
      }
    });
  }

  private isAuthenticated(): Observable<boolean> {
    if (this.authGuard.isDevAuthBypassEnabled() || !environment.oidc.enable) return of(true);
    return this.oidcSecurityService.isAuthenticated$.pipe(
      take(1),
      map(result => !!result?.isAuthenticated),
      catchError(() => of(false)),
      takeUntil(this.destroy$)
    );
  }

  /**
   * Spec 010 (F5): chiude la sessione locale e ricarica: la guard OIDC esistente porta al login
   * e, dopo l'accesso, riporta a questa pagina (flusso "Login OIDC + redirect post-login").
   */
  relogin(): void {
    this.oidcSecurityService.logoffLocal();
    window.location.reload();
  }

  /**
   * Polling ogni 30s dello stato delle scansioni in corso, dedicate e globali (spec 003, 006).
   * Quando una termina ricarica i dati: apply() ricalcola i blocchi e riavvia il polling se serve.
   * Spec 010 (F1): mai dopo l'uscita dalla pagina.
   */
  private syncPolling(): void {
    if (this.destroyed) return;
    const ids = [...this.runningIds, ...this.globalRunningIds];
    if (ids.length === 0) {
      this.stopPolling();
      return;
    }
    if (this.pollingSub) return;
    this.pollingSub = timer(POLLING_MS, POLLING_MS).pipe(
      switchMap(() => forkJoin([...this.runningIds, ...this.globalRunningIds].map(id =>
        this.rpctScanService.status(id).pipe(map(workflow => ({ id, workflow })))
      ))),
      takeUntil(this.destroy$)
    ).subscribe(results => {
      let ended = false;
      results.forEach(({ id, workflow }) => {
        // null = Conductor non raggiungibile: nessun cambiamento (resta in corso)
        if (!workflow) return;
        const row = this.historyRows.find(r => r.workflowId === id);
        if (row) {
          row.status = workflow.status;
          row.badge = workflow.badge;
        }
        if (!workflow.isRunning) {
          this.runningIds.delete(id);
          this.globalRunningIds.delete(id);
          this.pendingStarts.delete(id);
          ended = true;
        }
      });
      if (ended) {
        this.stopPolling();
        this.hasRunning = this.runningIds.size > 0;
        this.hasGlobalRunning = this.globalRunningIds.size > 0;
        this.reload();
      }
    });
  }

  private stopPolling(): void {
    this.pollingSub?.unsubscribe();
    this.pollingSub = null;
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    this.trendObserver?.disconnect();
    this.stopPolling();
    this.destroy$.next();
    this.destroy$.complete();
  }

  /** Spec 005: scansione in corso (riga evidenziata + spinner). */
  isRunning(status: string | null | undefined): boolean {
    return isRunningStatus(status);
  }

  /** Spec 011: etichetta e colore dello stato con la dicitura del design. */
  stateLabel(status: string | null | undefined): string {
    return rpctStateLabel(status);
  }

  stateClass(status: string | null | undefined): string {
    return rpctStateClass(status);
  }

  /** Spec 011: scansione in corso mostrata nella card Scansione (la dedicata prevale sulla globale). */
  get runningKind(): RpctScanOrigin | null {
    return this.hasRunning ? 'dedicata' : this.hasGlobalRunning ? 'globale' : null;
  }

  get runningStartedAt(): Date | null {
    const kind = this.runningKind;
    return this.historyRows.find(r => r.origin === kind && this.isRunning(r.status))?.startTime || null;
  }

  get historyPages(): number {
    return Math.max(1, Math.ceil(this.historyRows.length / this.pageSize));
  }

  get historyItems(): HistoryRow[] {
    const start = (this.historyPage - 1) * this.pageSize;
    return this.historyRows.slice(start, start + this.pageSize);
  }

  /** Spec 011: "1–5 di 12". */
  get historyRange(): string {
    const total = this.historyRows.length;
    const start = (this.historyPage - 1) * this.pageSize;
    return `${total ? start + 1 : 0}–${Math.min(total, start + this.pageSize)} di ${total}`;
  }

  goToHistoryPage(page: number): void {
    this.historyPage = Math.min(Math.max(1, page), this.historyPages);
    this.loadPageCounts();
  }

  /**
   * Dettaglio di una scansione: grafico delle sezioni dell'ente per quella scansione (pagina company-graph esistente).
   * /search usa /v1/results, non accessibile al ruolo RPCT; company-graph legge con byWorkflow (RPCT dalla result-service 0.3.6).
   */
  goToScanDetail(workflowId: string): void {
    this.router.navigate(['/company-graph'], { queryParams: { codiceIpa: this.codiceIpa, workflowId } });
  }

  /** Spec 008: pagina AT map della PA. */
  goToAtmap(): void {
    this.router.navigate(['/dashboard', this.codiceIpa, 'atmap']);
  }

  /** Spec 021 (FR-003): per un ente non proprio (ADMIN, SUPERUSER) si torna al pannello del Monitoraggio AT map. */
  get backLabel(): string {
    return this.ownPa || this.accessDenied ? 'Torna alla lista' : 'Torna ad AT map';
  }

  goBack(): void {
    if (!this.ownPa && !this.accessDenied && this.codiceIpa) {
      this.router.navigate(['/admin/monitoraggio-atmap'], { queryParams: { pa: this.codiceIpa } });
      return;
    }
    this.router.navigate(['/dashboard']);
  }
}
