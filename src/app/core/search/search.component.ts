import { Component, OnInit, ChangeDetectionStrategy, ViewEncapsulation, ChangeDetectorRef, AfterViewInit } from '@angular/core';
import { FormBuilder, FormGroup, FormControl } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslateService } from '@ngx-translate/core';
import { ConductorService } from '../conductor/conductor.service';
import { Workflow } from '../conductor/workflow.model';
import { DatePipe } from '@angular/common';
import { Status } from '../rule/status.enum';
import { RuleService } from '../rule/rule.service';
import { Rule, SelectRule } from '../rule/rule.model';
import { HttpParams } from '@angular/common/http';
import { debounceTime } from 'rxjs/operators';
import { ResultService } from '../result/result.service';
import { CodiceCategoria } from '../../common/model/codice-categoria.enum';
import { Regione } from '../../common/model/regione.enum';
import { AuthGuard } from '../../auth/auth-guard';
import { RoleEnum } from '../../auth/role.enum';
import saveAs from 'file-saver';

@Component({
    selector: 'app-search',
    changeDetection: ChangeDetectionStrategy.Default,
    templateUrl: './search.component.html',
    providers: [DatePipe],
    standalone: false
})
export class SearchComponent implements OnInit {
  
  protected filterFormSearch: FormGroup;
  protected collapse: boolean = false;
  protected isLoadingCsv: boolean = false;
  protected ruleName: string;
  options: Array<any> = [];
  optionsWorkflow: Array<any> = [];
  optionsStatus: Array<any> = [];
  optionsRule: Array<any>;
  optionsCategoria: Array<any> = [];
  optionsRegione: Array<any> = [];
  isCSVVisible: boolean = false;

  constructor(private formBuilder: FormBuilder,
              private route: ActivatedRoute,
              private conductorService: ConductorService,
              private ruleService: RuleService,
              private resultService: ResultService,
              private translateService: TranslateService,
              private changeDetectorRef: ChangeDetectorRef,
              private authGuard: AuthGuard,
              private datepipe: DatePipe,
              protected router: Router) {
  }

  /**
   * Stati non applicabili alla regola selezionata:
   * - radice Amministrazione Trasparente: 404 (Non Trovato) vale solo per i sottolivelli;
   * - sottolivelli: 400, 407 e 500 descrivono la homepage/il sito e valgono solo per la radice;
   *   con "Regole figlie non trovate" attivo restano abilitati anche 400 e 407.
   * Con regola '*' (tutte) nessuno stato è disabilitato.
   */
  isStatusDisabled(status: number | string, ruleName: string, child?: boolean | string): boolean {
    const code = Number(status);
    if (!ruleName || isNaN(code)) {
      return false;
    }
    if (ruleName === Rule.AMMINISTRAZIONE_TRASPARENTE) {
      return code === Status.NOT_FOUND;
    }
    if (child === true || child === 'true') {
      return code === Status.INTERNAL_SERVER_ERROR;
    }
    return [Status.BAD_REQUEST, Status.PROXY_AUTHENTICATION_REQUIRED, Status.INTERNAL_SERVER_ERROR].includes(code);
  }

  manageOptionStatus(ruleName: string, child?: boolean | string) {
    this.optionsStatus = this.optionsStatus.map((option: any) => ({
      ...option,
      disabled: this.isStatusDisabled(option.value, ruleName, child)
    }));
    const statusControl = this.filterFormSearch?.controls['status'];
    if (statusControl && this.isStatusDisabled(statusControl.value, ruleName, child)) {
      statusControl.patchValue('');
    }
    this.changeDetectorRef.detectChanges();
  }

  private loadOptionsStatus(ruleName: string, child?: boolean | string) {
    const keys = Object.values(Status)
      .filter(key => !isNaN(Number(key)))
      .map(key => `it.rule.status.${key}`);
    this.translateService.get(keys).subscribe((labels: any) => {
      this.optionsStatus = [
        { value: '', text: '*', disabled: false },
        ...keys.map((key: string) => {
          const status = key.substring(key.lastIndexOf('.') + 1);
          return {
            value: status,
            text: labels[key]?.ruletitle,
            disabled: this.isStatusDisabled(status, ruleName, child)
          };
        })
      ];
      this.changeDetectorRef.detectChanges();
    });
  }

  ngOnInit(): void {
    this.translateService.get('it').subscribe((labels: any) => {
      this.options.push({ value: 'company.codiceIpa', text: labels?.company?.codiceIpa });
      this.options.push({ value: 'company.denominazioneEnte', text: labels?.company?.denominazioneEnte });
      this.options.push({ value: 'createdAt,desc', text: labels?.order?.createdAt?.desc });
    });
    Object.keys(CodiceCategoria).forEach((key) => {
      this.optionsCategoria.push({ value: key, text: `${key} - ${CodiceCategoria[key]}`});
    });
    Object.values(Regione).forEach((regione) => {
      this.optionsRegione.push({ value: regione, text: regione });
    });
    this.authGuard.hasRole([RoleEnum.ADMIN, RoleEnum.SUPERUSER]).subscribe((hasRole: boolean) => {
      this.isCSVVisible = hasRole;
    });
    this.route.queryParams.subscribe((queryParams) => {
      this.ruleName = queryParams.ruleName == '' ? '': queryParams.ruleName||Rule.AMMINISTRAZIONE_TRASPARENTE;
      let workflowId = queryParams.workflowId;
      // updateQueryParams() fa riemettere queryParams: le opzioni e la sottoscrizione a
      // valueChanges vanno create una sola volta, alle emissioni successive si riallinea solo il form.
      if (this.filterFormSearch) {
        this.filterFormSearch.patchValue({
          workflowId: workflowId ?? '',
          child: queryParams.child,
          codiceIpa: queryParams.codiceIpa,
          codiceCategoria: this.toArray(queryParams.codiceCategoria),
          comune: queryParams.comune,
          provincia: queryParams.provincia,
          regione: this.toArray(queryParams.regione),
          status: queryParams.status||'',
          sort: queryParams.sort
        }, { emitEvent: false });
        return;
      }
      this.loadOptionsStatus(this.ruleName, queryParams.child);
      this.resultService.listWorkflows().subscribe((workflows: Workflow[]) => {
        this.optionsWorkflow = [{value: '', text: '*', selected: false}];
        workflows.forEach((workflow: Workflow) => {
          this.optionsWorkflow.push({
            value: workflow.workflowId,
            text: this.translateService.instant('it.workflow.text', {
              startTime: this.datepipe.transform(workflow.startTime, 'dd/MM/yyyy HH:mm:ss'),
              status: this.translateService.instant(`it.workflow.status.${workflow.status}`)
            }),
            ruleName: workflow.root_rule || Rule.AMMINISTRAZIONE_TRASPARENTE,
            selected: workflow.workflowId === queryParams['workflowId']
          });
        });
        this.filterFormSearch = this.formBuilder.group({
          workflowId: new FormControl(workflowId),
          child: new FormControl(queryParams.child),
          status: new FormControl(queryParams.status||''),
          denominazioneEnte: new FormControl(queryParams.denominazioneEnte),
          codiceFiscaleEnte: new FormControl(queryParams.codiceFiscaleEnte),
          codiceIpa: new FormControl(queryParams.codiceIpa),
          codiceCategoria: new FormControl(this.toArray(queryParams.codiceCategoria)),
          comune: new FormControl(queryParams.comune),
          provincia: new FormControl(queryParams.provincia),
          regione: new FormControl(this.toArray(queryParams.regione)),
          sort: new FormControl(queryParams.sort),
        });
        if (workflowId == undefined && workflows.length > 0) {
          workflowId = workflows[0].workflowId;
          this.optionsWorkflow[0].selected = true;
          this.filterFormSearch.controls['workflowId'].patchValue(workflowId);
        }
        this.loadRules(workflowId);
        let currentRuleName = this.ruleName;
        let currentChild = queryParams.child;
        let currentWorkflowId = workflowId;
        this.filterFormSearch.valueChanges.pipe(debounceTime(300)).subscribe((value: any) => {
          const ruleName = value.ruleName !== undefined ? value.ruleName : currentRuleName;
          if (ruleName !== currentRuleName || value.child !== currentChild) {
            currentRuleName = ruleName;
            currentChild = value.child;
            this.manageOptionStatus(ruleName, value.child);
          }
          if (value.workflowId !== currentWorkflowId) {
            currentWorkflowId = value.workflowId;
            this.loadRules(value.workflowId);
          }
          this.updateQueryParams(this.filterFormSearch.value);
        });
      });
    });
  }

  /** Il router restituisce un parametro ripetuto come array e uno singolo come stringa. */
  private toArray(value: string | string[]): string[] {
    if (value === undefined || value === null || value === '') {
      return [];
    }
    return Array.isArray(value) ? value : [value];
  }

  private updateQueryParams(value: any): void {
    const queryParams: any = {};
    Object.keys(value).forEach((key) => {
      if (Array.isArray(value[key]) && value[key].length === 0) {
        return;
      }
      if (value[key] !== null && value[key] !== undefined && value[key] !== '') {
        queryParams[key] = value[key];
      }
    });
    this.router.navigate([], {
      relativeTo: this.route,
      queryParams,
      replaceUrl: true
    });
  }

  loadRules(workflowId: string) {
    this.ruleService.getRules().subscribe((resultRules: Map<String, Rule>) => {
      this.optionsRule = [];
      if (workflowId) {
        let name = this.workflowRuleName(workflowId);
        this.loadFromRule(name, resultRules.get(name));
      } else {
        resultRules.forEach((index, name: string) => {
          this.loadFromRule(name, resultRules.get(name));
        });
      }
    });
  }

  loadFromRule(name: string, rule: any) {
    let rules: SelectRule[] = rule.getKeys(undefined, undefined, Rule.AMMINISTRAZIONE_TRASPARENTE, [], -1);
    this.optionsRule.push({
      value: '',
      text: '*',
      level: 0,
      name: name
    });
    Object.keys(rules).forEach((index) => {
      this.optionsRule.push({
        value: rules[index].key,
        text: rules[index].text,
        level: rules[index].level,
        class: `ps-${rules[index].level} fs-${rules[index].level + 3}`
      });
    });
  }

  workflowRuleName(workflowId: string): string {
    if (this.optionsWorkflow) {
      let workflows: any[] = this.optionsWorkflow.filter((value: any) => {
        if (value.value == workflowId) {
          return value;
        }
      });
      if (workflows.length == 1) {
        return workflows[0].ruleName;  
      }
    }
    return Rule.AMMINISTRAZIONE_TRASPARENTE;
  } 

  downloadCsv() {
    this.isLoadingCsv = true;
    let httpParams = new HttpParams();
    const formValue = this.filterFormSearch.value;
    const fileName = this.filterFormSearch.value['ruleName'] || Rule.AMMINISTRAZIONE_TRASPARENTE;
    for (const key in formValue) {
      if (Array.isArray(formValue[key])) {
        formValue[key].forEach((item: any) => httpParams = httpParams.append(key, item));
      } else if (formValue[key] && formValue[key] !== null) {
        httpParams = httpParams.append(key, formValue[key]);
      }
    }
    httpParams = httpParams.append(`terse`, true);
    httpParams = httpParams.append(`sort`, this.filterFormSearch.value['sort']||`company.codiceIpa,id`);
    this.resultService.downloadCSV(httpParams).subscribe( (response: any) => {
      saveAs(response, `${fileName}.csv`);
      this.isLoadingCsv = false;
    });
    return false;
  }
}