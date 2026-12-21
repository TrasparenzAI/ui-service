import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { forkJoin, Observable, of } from 'rxjs';
import { catchError, map, shareReplay, switchMap } from 'rxjs/operators';
import { AtmapAlbero, AtmapSchemaInfo, AtmapSchemaSet, compileSchemas, detectSchema } from './atmap-schema-detector';

/** Spec 021: elenco degli schemi ANAC copiati in src/assets/atmap-schemas. */
interface SchemaIndex {
  ufficiale: string;
  /** `json` serve solo a riconoscere il riferimento scritto nel file: lo schema JSON non viene letto. */
  versioni: { versione: string; xsd: string; json: string }[];
  albero?: AtmapAlbero;
}

const BASE = 'assets/atmap-schemas/';

/**
 * Spec 021: carica una sola volta gli schemi ANAC copiati nell'applicazione (nessuna chiamata ai servizi ANAC).
 * null = schemi non disponibili: le pagine mostrano l'AT map senza la versione dello schema.
 */
@Injectable({ providedIn: 'root' })
export class AtmapSchemaService {

  private set$: Observable<AtmapSchemaSet | null>;

  constructor(private httpClient: HttpClient) {
    this.set$ = this.httpClient.get<SchemaIndex>(BASE + 'index.json').pipe(
      switchMap(index => forkJoin(index.versioni.map(v => this.httpClient.get(BASE + v.xsd, { responseType: 'text' }).pipe(
        map(xsd => ({ versione: v.versione, xsdName: v.xsd, jsonName: v.json, xsd }))
      ))).pipe(map(sources => compileSchemas(sources, index.ufficiale, index.albero || null, new DOMParser())))),
      catchError(() => of(null)),
      shareReplay(1)
    );
  }

  schemas(): Observable<AtmapSchemaSet | null> {
    return this.set$;
  }

  /** Schema adottato da un file AT map; null se gli schemi non sono disponibili. */
  detect(content: string | null | undefined, format: string | null | undefined): Observable<AtmapSchemaInfo | null> {
    return this.set$.pipe(map(set => set ? detectSchema(content, format, set) : null));
  }
}
