import { RpctAtMapEntry } from '../rpct/rpct-atmap-parser';

/**
 * Spec 016 (D-D): voci dell'AT map raggruppate come l'albero di Amministrazione Trasparente (D.Lgs. 33/2013).
 * Usate dal Monitoraggio AT map per la colonna "Sezioni mappate" e per l'albero del pannello di dettaglio.
 *
 * Come è stato costruito: l'elenco (68 voci) è ricavato dai file AT map validi raccolti dalla piattaforma
 * (novembre 2026), molti dei quali usano il contenitore at_art2_bis_c1 e nomi di voce di una versione
 * precedente dello schema. Nessun servizio interno conosce l'elenco ufficiale delle sezioni: il
 * result-service salva solo il file e l'esito (valid), il flusso at_map_workflow controlla solo che il file
 * sia un XML/JSON leggibile con le parole chiave attese.
 *
 * Differenze note con lo schema ufficiale ANAC v2.0 (template urlmap-c1.v2.0, pubbliche amministrazioni):
 * 62 voci in comune; 13 voci solo in ANAC (es. piao_yyyy, titolari_incarichi_politici, oiv,
 * posizioni_organizzative); 6 solo qui, con nomi precedenti (es.
 * piano_triennale_prevenzione_corruzione_e_trasparenza, IBAN_e_pagamenti_informatici).
 * Lo schema v2.0 prevede la radice at_map e un contenitore per tipo di ente (amm_pubbliche,
 * enti_societa_c2, enti_societa_c3, ordini_collegi).
 *
 * TODO(schema): da valutare come definire l'elenco delle sezioni, senza chiamate a servizi ANAC
 * dall'applicazione. Possibili strade:
 * - copiare nel codice lo schema ufficiale v2.0 (una volta, aggiornandolo a mano alle nuove versioni),
 *   con un elenco per tipo di ente e il riconoscimento dei nomi precedenti ancora usati dagli enti;
 * - spostare l'elenco nel backend (es. result-service o configurazione), così UI e flusso di scansione
 *   usano la stessa definizione e la validazione delle voci si fa una volta sola;
 * - lasciare questo elenco ricavato dai file, accettando che alcune voci v2.0 risultino "altre voci".
 */
export interface AtmapSchemaNode {
  key: string;
  nome: string;
  figli?: AtmapSchemaNode[];
}

const n = (key: string, nome: string, figli?: AtmapSchemaNode[]): AtmapSchemaNode => ({ key, nome, figli });

export const ATMAP_SCHEMA: AtmapSchemaNode = n('amministrazione_trasparente', 'Amministrazione trasparente', [
  n('disposizioni_generali', 'Disposizioni generali', [
    n('piano_triennale_prevenzione_corruzione_e_trasparenza', 'Piano triennale per la prevenzione della corruzione e della trasparenza'),
    n('atti_generali', 'Atti generali'),
  ]),
  n('organizzazione', 'Organizzazione', [
    n('organi_di_indirizzo_politico_amministativo', 'Titolari di incarichi politici, di amministrazione, di direzione o di governo'),
    n('sanzioni_mancata_comunicazione_dati', 'Sanzioni per mancata comunicazione dei dati'),
    n('articolazione_uffici', 'Articolazione degli uffici'),
    n('telefono_e_posta_elettronica', 'Telefono e posta elettronica'),
  ]),
  n('consulenti_collaboratori', 'Consulenti e collaboratori', [
    n('titolari_incarichi_collaborazione_consulenza', 'Titolari di incarichi di collaborazione o consulenza'),
  ]),
  n('personale', 'Personale', [
    n('incarichi_amministrativi_di_vertice', 'Incarichi amministrativi di vertice'),
    n('titolari_incarichi_dirigenziali_non_generali', 'Titolari di incarichi dirigenziali'),
    n('dirigenti_cessati', 'Dirigenti cessati'),
    n('dotazione_organica', 'Dotazione organica'),
    n('tassi_di_assenza', 'Tassi di assenza'),
    n('incarichi_conferiti_e_autorizzati_ai_dipendenti', 'Incarichi conferiti e autorizzati ai dipendenti'),
    n('contrattazione_collettiva', 'Contrattazione collettiva'),
    n('contrattazione_integrativa', 'Contrattazione integrativa'),
  ]),
  n('bandi_di_concorso', 'Bandi di concorso'),
  n('performance', 'Performance', [
    n('ammontare_complessivo_dei_premi', 'Ammontare complessivo dei premi'),
    n('dati_relativi_ai_premi', 'Dati relativi ai premi'),
  ]),
  n('enti_controllati', 'Enti controllati', [
    n('societa_partecipate', 'Società partecipate'),
    n('enti_diritto_privato_controllati', 'Enti di diritto privato controllati'),
    n('rappresentazione_grafica', 'Rappresentazione grafica'),
  ]),
  n('attivita_e_procedimenti', 'Attività e procedimenti', [
    n('tipologie_di_procedimento', 'Tipologie di procedimento'),
  ]),
  n('provvedimenti', 'Provvedimenti', [
    n('provvedimenti_organo_indirizzo_politico', 'Provvedimenti organi di indirizzo politico'),
    n('provvedimenti_dirigenti_amministrativi', 'Provvedimenti dirigenti amministrativi'),
  ]),
  n('bandi_gara_e_contratti', 'Bandi di gara e contratti'),
  n('sovvenzioni', 'Sovvenzioni, contributi, sussidi, vantaggi economici', [
    n('criteri_e_modalita', 'Criteri e modalità'),
    n('atti_di_concessione', 'Atti di concessione'),
  ]),
  n('bilanci', 'Bilanci', [
    n('bilancio_preventivo_e_consuntivo', 'Bilancio preventivo e consuntivo'),
  ]),
  n('beni_immobili', 'Beni immobili e gestione patrimonio', [
    n('patrimonio_immobiliare', 'Patrimonio immobiliare'),
    n('canoni_locazione_o_affitto', 'Canoni di locazione o affitto'),
  ]),
  n('controlli_e_rilievi', "Controlli e rilievi sull'amministrazione", [
    n('nuclei_di_valutazione', 'Organismi indipendenti di valutazione, nuclei di valutazione'),
    n('organi_revisione_amministrativa_e_contabile', 'Organi di revisione amministrativa e contabile'),
    n('corte_dei_conti', 'Corte dei conti'),
  ]),
  n('servizi_erogati', 'Servizi erogati', [
    n('servizi_e_standard_di_qualita', 'Carta dei servizi e standard di qualità'),
    n('class_action', 'Class action'),
    n('costi_contabilizzati', 'Costi contabilizzati'),
    n('liste_di_attesa', 'Liste di attesa'),
    n('servizi_in_rete', 'Servizi in rete'),
  ]),
  n('pagamenti', "Pagamenti dell'amministrazione", [
    n('dati_sui_pagamenti', 'Dati sui pagamenti'),
    n('tempestivita_dei_pagamenti', 'Indicatore di tempestività dei pagamenti'),
    n('IBAN_e_pagamenti_informatici', 'IBAN e pagamenti informatici'),
  ]),
  n('opere_pubbliche', 'Opere pubbliche', [
    n('atti_programmazione_opere_pubbliche', 'Atti di programmazione delle opere pubbliche'),
    n('tempi_costi_opere_pubbliche', 'Tempi, costi e indicatori di realizzazione delle opere pubbliche'),
  ]),
  n('pianificazione_governo_territorio', 'Pianificazione e governo del territorio'),
  n('informazioni_ambientali', 'Informazioni ambientali'),
  n('strutture_sanitarie_accreditate', 'Strutture sanitarie private accreditate'),
  n('interventi_straordinari', 'Interventi straordinari e di emergenza'),
  n('altri_contenuti', 'Altri contenuti', [
    n('prevenzione_della_corruzione', 'Prevenzione della corruzione'),
    n('accesso_civico', 'Accesso civico'),
    n('accessibilita_e_catalogo_dati', 'Accessibilità e catalogo dei dati, metadati e banche dati'),
    n('dati_ulteriori', 'Dati ulteriori'),
  ]),
]);

/** Nodo dell'albero mostrato nel pannello: voce dello schema con il link trovato nel file (o null). */
export interface AtmapTreeNode {
  key: string;
  nome: string;
  url: string | null;
  presente: boolean;
  figli: AtmapTreeNode[];
}

export interface AtmapTree {
  radice: AtmapTreeNode;
  /** Voci presenti nel file ma non previste dallo schema (es. chiavi scritte diversamente). */
  extra: RpctAtMapEntry[];
  mappate: number;
  previste: number;
}

function countSchema(node: AtmapSchemaNode): number {
  return 1 + (node.figli || []).reduce((sum, child) => sum + countSchema(child), 0);
}

/** Numero di voci previste dallo schema (radice compresa). */
export const ATMAP_SCHEMA_SIZE = countSchema(ATMAP_SCHEMA);

/** Spec 016: unisce lo schema con le voci del file. Ogni voce dello schema c'è sempre; presente = trovata nel file. */
export function buildAtmapTree(entries: RpctAtMapEntry[]): AtmapTree {
  const byKey = new Map<string, string>();
  entries.forEach(entry => {
    const key = entry.key.trim().toLowerCase();
    if (!byKey.has(key)) byKey.set(key, entry.value);
  });
  const used = new Set<string>();
  let mappate = 0;
  const build = (node: AtmapSchemaNode): AtmapTreeNode => {
    const key = node.key.toLowerCase();
    const presente = byKey.has(key);
    if (presente) {
      used.add(key);
      mappate++;
    }
    const value = byKey.get(key) || '';
    return {
      key: node.key,
      nome: node.nome,
      url: presente && value ? value : null,
      presente,
      figli: (node.figli || []).map(build)
    };
  };
  const radice = build(ATMAP_SCHEMA);
  const extra = entries.filter(entry => !used.has(entry.key.trim().toLowerCase()));
  return { radice, extra, mappate, previste: ATMAP_SCHEMA_SIZE };
}

/** Voci mappate e previste senza costruire l'albero (colonna "Sezioni mappate"). */
export function countMapped(entries: RpctAtMapEntry[]): { mappate: number; previste: number } {
  const { mappate, previste } = buildAtmapTree(entries);
  return { mappate, previste };
}
