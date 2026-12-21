import { Component, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { filter, take, catchError, map, distinctUntilChanged, switchMap, takeUntil } from 'rxjs/operators';
import { forkJoin, Observable, of, Subject } from 'rxjs';
import { OidcSecurityService } from 'angular-auth-oidc-client';
import { environment } from '../../../environments/environment';
import { AuthGuard } from '../../auth/auth-guard';
import { CompanyService } from '../company/company.service';
import { Company } from '../company/company.model';
import { RpctAtmapService, RpctAtMapState } from './rpct-atmap.service';
import { parseAtMapContent, RpctAtMapEntry, RpctParsedAtMap } from './rpct-atmap-parser';
import { ApiMessageService, MessageType } from '../api-message.service';
import { canReadAllAtMaps, rpctIpas } from './rpct-user';
import { AtmapSchemaService } from '../atmap-monitor/atmap-schema.service';
import { AtmapSchemaInfo } from '../atmap-monitor/atmap-schema-detector';

/** Spec 021: riga della tabella delle sezioni: una voce del file, con il nome leggibile se è nota. */
export interface RpctAtmapRow {
  key: string;
  nome: string | null;
  value: string;
  isLink: boolean;
}

/**
 * Spec 008: AT map di una PA (/dashboard/:codiceIpa/atmap), tabella "sezione | link".
 * Accesso: ADMIN e SUPERUSER vedono tutte le PA; un RPCT solo quelle in rpct_ipas, come nel dettaglio.
 */
@Component({
  selector: 'app-rpct-atmap',
  templateUrl: './rpct-atmap.component.html',
  standalone: false,
  styleUrls: ['./rpct-spinner.css', './rpct-common.css', './rpct-atmap.component.css'],
  providers: [RpctAtmapService]
})
export class RpctAtmapComponent implements OnInit, OnDestroy {

  codiceIpa: string | null = null;
  accessDenied = false;
  /** True se la PA è in rpct_ipas: decide dove porta "Torna". */
  ownPa = false;
  isLoading = true;

  company: Company | null = null;
  atMapState: RpctAtMapState | null = null;
  parsed: RpctParsedAtMap | null = null;
  /** Spec 021: schema ANAC adottato dal file; undefined = in corso. */
  schema: AtmapSchemaInfo | null | undefined = undefined;
  /** Nomi leggibili delle voci, per chiave. */
  private labels = new Map<string, string>();

  // Spec 014: ricerca e paginazione delle sezioni (12 per pagina)
  readonly pageSize = 12;
  search = '';
  page = 1;

  // Spec 010 (F1): chiude le chiamate quando si lascia la pagina
  private destroy$ = new Subject<void>();

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private oidcSecurityService: OidcSecurityService,
    private authGuard: AuthGuard,
    private companyService: CompanyService,
    private rpctAtmapService: RpctAtmapService,
    private apiMessageService: ApiMessageService,
    private schemaService: AtmapSchemaService
  ) {}

  ngOnInit(): void {
    this.schemaService.schemas().pipe(takeUntil(this.destroy$)).subscribe(set => { if (set) this.labels = set.labels; });
    // Spec 010 (F11c): segue il codice nell'URL e rifà il controllo di accesso a ogni cambio
    this.route.paramMap.pipe(
      map(params => params.get('codiceIpa') || ''),
      distinctUntilChanged(),
      switchMap(codiceIpa => this.access(codiceIpa).pipe(map(access => ({ codiceIpa, ...access })))),
      takeUntil(this.destroy$)
    ).subscribe(({ codiceIpa, allowed, ownPa }) => {
      this.ownPa = ownPa;
      this.company = null;
      this.atMapState = null;
      this.parsed = null;
      this.search = '';
      this.page = 1;
      this.codiceIpa = allowed ? codiceIpa : null;
      this.accessDenied = !allowed;
      this.isLoading = allowed;
      if (allowed) this.loadData(codiceIpa);
    });
  }

  /** Spec 010 (F2, F3): attende i dati utente, poi controlla il ruolo e rpct_ipas normalizzato. */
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

  ngOnDestroy(): void {
    this.destroy$.next();
    this.destroy$.complete();
  }

  private loadData(codiceIpa: string): void {
    forkJoin({
      companies: this.companyService.getAll({ codiceIpa, size: 1 }).pipe(catchError(() => of([]))),
      atMap: this.rpctAtmapService.last(codiceIpa)
    }).pipe(takeUntil(this.destroy$)).subscribe(({ companies, atMap }) => {
      if (codiceIpa !== this.codiceIpa) return;
      this.company = (companies as Company[])[0] || null;
      this.atMapState = atMap;
      const hasFile = atMap.state === 'present' && !!atMap.atMap;
      this.parsed = hasFile ? parseAtMapContent(atMap.atMap?.content, atMap.atMap?.format) : null;
      this.schema = hasFile ? undefined : null;
      this.isLoading = false;
      if (hasFile) {
        this.schemaService.detect(atMap.atMap?.content, atMap.atMap?.format).pipe(takeUntil(this.destroy$)).subscribe(a => {
          if (codiceIpa === this.codiceIpa) this.schema = a;
        });
      }
    });
  }

  get discoveredByLabel(): string {
    switch (this.atMapState?.atMap?.discoveredBy) {
      case 'ROBOTS_TXT': return 'robots.txt';
      case 'WELL_KNOWN_URL': return 'indirizzo standard';
      default: return '—';
    }
  }

  /** Spec 014: AT map trovata: c'è un file da mostrare. */
  get hasFile(): boolean {
    return this.atMapState?.state === 'present';
  }

  /** Spec 014: data dell'ultimo controllo dell'AT map. */
  get checkedAt(): string | null {
    return this.atMapState?.atMap?.updatedAt || this.atMapState?.atMap?.createdAt || null;
  }

  /** Spec 021 (FR-017): le voci così come sono nel file, senza confronto con lo schema. */
  get rows(): RpctAtmapRow[] {
    return (this.parsed?.entries || []).map((e: RpctAtMapEntry) => ({
      key: e.key, nome: this.labels.get(e.key) || null, value: e.value, isLink: e.isLink
    }));
  }

  /** Spec 014: sezioni filtrate per nome, chiave o link. */
  get filtered(): RpctAtmapRow[] {
    const rows = this.rows;
    const q = this.search.trim().toLowerCase();
    return q ? rows.filter(r => r.key.toLowerCase().includes(q) || (r.nome || '').toLowerCase().includes(q) || r.value.toLowerCase().includes(q)) : rows;
  }

  get pages(): number {
    return Math.max(1, Math.ceil(this.filtered.length / this.pageSize));
  }

  get pageEntries(): RpctAtmapRow[] {
    const start = (Math.min(this.page, this.pages) - 1) * this.pageSize;
    return this.filtered.slice(start, start + this.pageSize);
  }

  get rangeLabel(): string {
    const total = this.filtered.length;
    const start = (Math.min(this.page, this.pages) - 1) * this.pageSize;
    return `${total ? start + 1 : 0}–${Math.min(total, start + this.pageSize)} di ${total}`;
  }

  onSearch(): void {
    this.page = 1;
  }

  goTo(page: number): void {
    this.page = Math.min(Math.max(1, page), this.pages);
  }

  copyLink(): void {
    const url = this.atMapState?.atMap?.url;
    if (!url) return;
    const fail = () => this.apiMessageService.sendMessage(MessageType.ERROR, 'Impossibile copiare il link.');
    if (!navigator.clipboard?.writeText) { fail(); return; }
    navigator.clipboard.writeText(url).then(
      () => this.apiMessageService.sendMessage(MessageType.SUCCESS, 'Link copiato negli appunti.'),
      fail
    );
  }

  /** Spec 021: dal dettaglio si arriva anche per un ente non proprio (ADMIN, SUPERUSER). */
  openDetail(): void {
    if (this.codiceIpa) this.router.navigate(['/dashboard', this.codiceIpa]);
  }

  get backLabel(): string {
    if (this.accessDenied) return 'Torna alla lista';
    return this.ownPa ? 'Torna al dettaglio' : 'Torna ad AT map';
  }

  goBack(): void {
    if (!this.codiceIpa || this.accessDenied) {
      this.router.navigate(['/dashboard']);
    } else if (this.ownPa) {
      this.router.navigate(['/dashboard', this.codiceIpa]);
    } else {
      // PA non propria (ADMIN, SUPERUSER): si torna al pannello della PA nel Monitoraggio
      this.router.navigate(['/admin/monitoraggio-atmap'], { queryParams: { pa: this.codiceIpa } });
    }
  }
}
