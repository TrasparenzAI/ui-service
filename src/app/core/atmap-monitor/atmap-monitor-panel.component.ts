import {
  AfterViewInit, Component, ElementRef, EventEmitter, HostListener, Input, OnChanges, OnDestroy, Output, ViewChild
} from '@angular/core';
import { HttpErrorResponse } from '@angular/common/http';
import { forkJoin, Subject, Subscription, timer } from 'rxjs';
import { filter, switchMap, take, takeUntil, tap } from 'rxjs/operators';
import { RpctAtMap } from '../rpct/rpct-atmap.service';
import { parseAtMapContent } from '../rpct/rpct-atmap-parser';
import { RpctScanService } from '../rpct/rpct-scan.service';
import {
  ATMAP_STATO_ICON, ATMAP_STATO_LABEL, AtmapMonitorRow, AtmapMonitorService, AtmapStato, atmapStato, tramiteLabel
} from './atmap-monitor.service';
import { AtmapSchemaInfo, schemaNelFile } from './atmap-schema-detector';
import { AtmapSchemaService } from './atmap-schema.service';
import { AtmapTree, buildAtmapTree } from './atmap-tree';

/** Spec 016 (D-G): intervallo di controllo della scansione avviata da "Verifica di nuovo". */
const POLLING_MS = 15000;
/** Spec 020 (FR-002): letture dello stato fallite di fila prima di smettere di attendere (~1 minuto). */
const MAX_STATUS_ERRORS = 4;

/**
 * Spec 016 §7: pannello laterale con stato, dati e albero dell'AT map di un'amministrazione.
 * Dialog accessibile: focus sul pulsante di chiusura, focus intrappolato, Esc e clic sullo sfondo chiudono.
 */
@Component({
  selector: 'app-atmap-monitor-panel',
  templateUrl: './atmap-monitor-panel.component.html',
  standalone: false,
  styleUrls: ['../rpct/rpct-spinner.css', '../rpct/rpct-common.css', './atmap-monitor-panel.component.css', './atmap-tree.css']
})
export class AtmapMonitorPanelComponent implements OnChanges, AfterViewInit, OnDestroy {

  @Input() row!: AtmapMonitorRow;
  @Output() closed = new EventEmitter<void>();
  @Output() updated = new EventEmitter<RpctAtMap>();

  @ViewChild('dialog') dialog?: ElementRef<HTMLElement>;
  @ViewChild('closeButton') closeButton?: ElementRef<HTMLButtonElement>;

  readonly statoLabel = ATMAP_STATO_LABEL;
  readonly statoIcon = ATMAP_STATO_ICON;
  readonly schemaNelFile = schemaNelFile;

  loading = true;
  record: RpctAtMap | null = null;
  stato: AtmapStato = 'NON_VERIFICATA';
  lastModified: string | null = null;
  /** Spec 021: schema adottato dal file; undefined = in corso. */
  schema: AtmapSchemaInfo | null | undefined = undefined;
  /** Spec 021 (FR-022): voci del file in sezioni, solo da consultare. */
  tree: AtmapTree | null = null;
  fileError: string | null = null;
  checking = false;
  checkError: string | null = null;

  private codiceIpa: string | null = null;
  private previousOverflow = '';
  private pollingSub: Subscription | null = null;
  private destroy$ = new Subject<void>();

  constructor(
    private monitorService: AtmapMonitorService,
    private scanService: RpctScanService,
    private schemaService: AtmapSchemaService
  ) {
    this.previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }

  ngOnChanges(): void {
    if (this.row && this.row.codiceIpa !== this.codiceIpa) {
      this.codiceIpa = this.row.codiceIpa;
      this.stopPolling();
      this.checking = false;
      this.checkError = null;
      this.load();
    }
  }

  ngAfterViewInit(): void {
    setTimeout(() => this.closeButton?.nativeElement.focus());
  }

  /** Spec 016 (D-B): ultimo record dell'amministrazione (può essere più recente della scansione globale). */
  private load(): void {
    const codiceIpa = this.row.codiceIpa;
    this.loading = true;
    this.record = null;
    this.resetFile();
    this.stato = this.row.stato;
    this.monitorService.lastOf(codiceIpa).pipe(takeUntil(this.destroy$)).subscribe(record => {
      if (codiceIpa !== this.row.codiceIpa) return;
      this.apply(record);
      this.loading = false;
    });
  }

  private apply(record: RpctAtMap | null): void {
    this.record = record;
    this.stato = record ? atmapStato(record) : this.row.stato;
    if (record && (record.id !== this.row.recordId || this.stato !== this.row.stato)) {
      this.updated.emit(record);
    }
    this.resetFile();
    if (record?.found) {
      const parsed = parseAtMapContent(record.content, record.format);
      this.lastModified = parsed.lastModified;
      this.fileError = parsed.error;
      this.schema = undefined;
      const codiceIpa = this.row.codiceIpa;
      forkJoin([this.schemaService.detect(record.content, record.format), this.schemaService.schemas()])
        .pipe(takeUntil(this.destroy$)).subscribe(([schema, set]) => {
          if (codiceIpa !== this.row.codiceIpa) return;
          this.schema = schema;
          this.tree = parsed.entries.length ? buildAtmapTree(parsed.entries, set) : null;
        });
    } else {
      this.schema = null;
    }
  }

  private resetFile(): void {
    this.lastModified = null;
    this.schema = undefined;
    this.tree = null;
    this.fileError = null;
  }

  expandAll(open: boolean): void {
    this.dialog?.nativeElement.querySelectorAll<HTMLDetailsElement>('details.atp-sec').forEach(d => d.open = open);
  }

  get hasFile(): boolean {
    return this.stato === 'PRESENTE';
  }

  get tramite(): string {
    return this.record ? tramiteLabel(this.record.discoveredBy, this.record.format, this.record.url) || '—' : '—';
  }

  get checkedAt(): string | null {
    return this.record?.updatedAt || this.record?.createdAt || this.row.ultimoControllo;
  }

  /** Spec 016 (D-G): "Verifica di nuovo" = scansione dedicata (comprende il controllo dell'AT map). */
  verify(): void {
    if (this.checking) return;
    const codiceIpa = this.row.codiceIpa;
    this.checking = true;
    this.checkError = null;
    this.scanService.start(codiceIpa).pipe(takeUntil(this.destroy$)).subscribe({
      next: workflowId => {
        if (!workflowId) {
          this.checking = false;
          this.checkError = 'Impossibile avviare la verifica.';
          return;
        }
        // Spec 020 (FR-002): stop dopo MAX_STATUS_ERRORS letture fallite di fila; PAUSED è ancora in corso
        let errors = 0;
        this.pollingSub = timer(POLLING_MS, POLLING_MS).pipe(
          switchMap(() => this.scanService.status(workflowId)),
          tap(workflow => errors = workflow ? 0 : errors + 1),
          filter(workflow => errors >= MAX_STATUS_ERRORS || (!!workflow && !workflow.isRunning && !workflow.isPaused)),
          take(1),
          takeUntil(this.destroy$)
        ).subscribe(workflow => {
          if (!workflow) {
            this.checking = false;
            this.checkError = 'Impossibile seguire la verifica: riprova più tardi.';
            return;
          }
          const failed = workflow.isFailed || workflow.isTerminated;
          this.monitorService.lastOf(codiceIpa).pipe(takeUntil(this.destroy$)).subscribe(record => {
            this.checking = false;
            if (codiceIpa !== this.row.codiceIpa) return;
            if (failed) this.checkError = 'La verifica non è andata a buon fine.';
            this.apply(record);
          });
        });
      },
      error: (error: HttpErrorResponse) => {
        this.checking = false;
        this.checkError = this.scanService.startErrorMessage(error, codiceIpa).message;
      }
    });
  }

  close(): void {
    this.closed.emit();
  }

  /** §7.1: Esc chiude; Tab e Maiusc+Tab restano dentro il pannello. */
  @HostListener('document:keydown', ['$event'])
  onKeydown(event: KeyboardEvent): void {
    if (event.key === 'Escape') {
      event.preventDefault();
      this.close();
      return;
    }
    if (event.key !== 'Tab' || !this.dialog) return;
    const focusable = Array.from(this.dialog.nativeElement.querySelectorAll<HTMLElement>(
      'a[href], button:not([disabled]), summary, input, select, textarea, [tabindex]:not([tabindex="-1"])'
    )).filter(el => el.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (event.shiftKey && (active === first || !this.dialog.nativeElement.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !this.dialog.nativeElement.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  }

  private stopPolling(): void {
    this.pollingSub?.unsubscribe();
    this.pollingSub = null;
  }

  ngOnDestroy(): void {
    document.body.style.overflow = this.previousOverflow;
    this.stopPolling();
    this.destroy$.next();
    this.destroy$.complete();
  }
}
