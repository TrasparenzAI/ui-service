import { NgModule } from '@angular/core';
import { Routes, RouterModule } from '@angular/router';
import { HomeComponent } from './core/home/home.component';
import { SearchComponent } from './core/search/search.component';
import { CompanySearchComponent } from './core/company/company-search.component';
import { CompanyMapComponent } from './core/company/company-map.component';
import { CompanyGraphComponent } from './core/company/company-graph.component';
import { CreditsComponent } from './core/credits/credits.component';
import { ItErrorPageComponent } from 'design-angular-kit';
import { PrivacyPolicyComponent } from './core/privacy-policy/privacy-policy.component';
import { NoteLegaliComponent } from './core/note-legali/note-legali.component';
import { ResultPieComponent } from './core/result/result-pie.component';
import { environment } from '../environments/environment';
import { autoLoginPartialRoutesGuard } from 'angular-auth-oidc-client'; // ← funzionale, non classe
import { MainConfigurationComponent } from './core/configuration/main-conf.component';
import { AuthGuard } from './auth/auth-guard';
import { RoleEnum } from './auth/role.enum';
import { AuthRedirectGuard } from './auth-redirect.guard';
import { ResultRuleListComponent } from './core/result/result-rule-list.component';
import { ResultPieRuleComponent } from './core/result/result-pie-rule.component';
import { ServiceInfoComponent } from './core/info/service-info.component';
import { ChatComponent } from './core/ai/chat.component';
import { HistoryComponent } from './core/result/history.component';
import { RpctDashboardComponent } from './core/rpct/rpct-dashboard.component';
import { RpctDetailComponent } from './core/rpct/rpct-detail.component';
import { RpctAtmapComponent } from './core/rpct/rpct-atmap.component';
import { RpctHomeGuard } from './core/rpct/rpct-home.guard';
import { AtmapMonitorComponent } from './core/atmap-monitor/atmap-monitor.component';

// Guard condizionale basata sull'environment
const shouldEnforceOidc = environment.oidc.enable && !(environment.devBypassAdminAuth && !environment.production);
const oidcGuard = (shouldEnforceOidc)
  ? [autoLoginPartialRoutesGuard]
  : [];

const appRoutes: Routes = [
  {
    path: '', children: [
      { path: '', canActivate: [AuthRedirectGuard], component: HomeComponent },
      { path: 'home', canMatch: [RpctHomeGuard], children: [] },
      { path: 'home', component: HomeComponent },
      { path: 'search', component: SearchComponent },
      { path: 'company-search', component: CompanySearchComponent },
      { path: 'company-map', component: CompanyMapComponent },
      { path: 'company-graph', component: CompanyGraphComponent },
      { path: 'result-pie', component: ResultPieComponent },
      { path: 'credits', component: CreditsComponent },
      {
        path: 'dashboard',
        component: RpctDashboardComponent,
        canActivate: [...oidcGuard, AuthGuard],
        data: { role: RoleEnum.RPCT }
      },
      {
        // Spec 021: RPCT solo i propri enti (controllo nel componente); ADMIN e SUPERUSER tutte le PA
        path: 'dashboard/:codiceIpa',
        component: RpctDetailComponent,
        canActivate: [...oidcGuard, AuthGuard],
        data: { role: [RoleEnum.RPCT, RoleEnum.ADMIN, RoleEnum.SUPERUSER] }
      },
      {
        // RPCT: solo i propri enti (controllo nel componente); ADMIN e SUPERUSER: tutte le PA
        path: 'dashboard/:codiceIpa/atmap',
        component: RpctAtmapComponent,
        canActivate: [...oidcGuard, AuthGuard],
        data: { role: [RoleEnum.RPCT, RoleEnum.ADMIN, RoleEnum.SUPERUSER] }
      },
      {
        // Spec 016: Monitoraggio AT map, solo amministratori
        path: 'admin/monitoraggio-atmap',
        component: AtmapMonitorComponent,
        canActivate: [...oidcGuard, AuthGuard],
        data: { role: [RoleEnum.ADMIN, RoleEnum.SUPERUSER] }
      },
      {
        path: 'history',
        component: HistoryComponent,
        canActivate: [...oidcGuard, AuthGuard],
        data: { role: [RoleEnum.ADMIN, RoleEnum.SUPERUSER] }
      },
      {
        path: 'result-pie-rule',
        component: ResultPieRuleComponent,
        canActivate: [...oidcGuard, AuthGuard],
        data: { role: [RoleEnum.ADMIN, RoleEnum.SUPERUSER] }
      },
      {
        path: 'result-rule',
        component: ResultRuleListComponent,
        canActivate: [...oidcGuard, AuthGuard],
        data: { role: [RoleEnum.ADMIN, RoleEnum.SUPERUSER] }
      },
      {
        path: 'configuration',
        component: MainConfigurationComponent,
        canActivate: [...oidcGuard, AuthGuard],
        data: { role: RoleEnum.ADMIN }
      },
      {
        path: 'service-info',
        component: ServiceInfoComponent,
        canActivate: [...oidcGuard, AuthGuard],
        data: { role: RoleEnum.ADMIN }
      },
      {
        path: 'chat-ai',
        component: ChatComponent,
        canActivate: [...oidcGuard, AuthGuard],
        data: { role: RoleEnum.ADMIN }
      },
    ]
  },
  { path: 'privacy-policy', component: PrivacyPolicyComponent },
  { path: 'note-legali', component: NoteLegaliComponent },
  {
    path: 'error/unauthorized',
    component: ItErrorPageComponent,
    data: {
      errorCode: 401,
      errorTitle: "Accesso negato",
      errorDescription: "L'accesso alla risorsa richiesta richiede una autenticazione che non è stata fornita!"
    }
  },
  { path: 'error/not-found', component: ItErrorPageComponent, data: { errorCode: 404 } },
  { path: 'error/forbidden', component: ItErrorPageComponent, data: { errorCode: 403 } },
  { path: 'error/server-error', component: ItErrorPageComponent, data: { errorCode: 500 } },
  { path: 'error/not-found-no-back', component: ItErrorPageComponent, data: { errorCode: 404, showBackButton: false } }
];

@NgModule({
  imports: [
    RouterModule.forRoot(appRoutes, {
      useHash: true,
      scrollPositionRestoration: 'enabled'
    })
  ],
  exports: [RouterModule]
})
export class AppRoutingModule {}
