/**
 * Spec 016/021: logica dei filtri del Monitoraggio AT map, senza Angular (testata in atmap-monitor-filters.spec.ts).
 *
 * Regole:
 * - ricerca, Tipologia, "Presenza AT map" e i due filtri dello schema si combinano tra loro (AND);
 * - per ogni scelta dei menu si calcola quante amministrazioni restano con gli altri filtri attivi: una scelta che
 *   darebbe 0 risultati non si può selezionare (salvo quella già attiva);
 * - i riquadri in alto sono viste complete: azzerano gli altri filtri, così la lista ha il numero scritto sul riquadro;
 *   un secondo clic sul riquadro attivo torna a tutte le amministrazioni.
 */

/** Filtro "Presenza AT map". */
export type AtmapFiltro = 'tutte' | 'con' | 'senza' | 'nonverificate';
/** Versione dell'elenco degli schemi (es. v2.0), 'nr' = non rilevato, '' = tutte. */
export type AtmapVer = string;
export type AtmapDich = '' | 'si' | 'no' | 'altro';
export type AtmapSchemaFilter = 'ver' | 'dich';
/** Riquadri in alto: uno per stato. */
export type AtmapTile = AtmapFiltro;

export const FILTRI: AtmapFiltro[] = ['tutte', 'con', 'senza', 'nonverificate'];

export type AtmapStatoValue = 'PRESENTE' | 'NON_PRESENTE' | 'NON_VERIFICATA' | string;

/** Quello che serve ai filtri di una riga. */
export interface AtmapFilterRow {
  stato: AtmapStatoValue;
  search: string;
  codiceTipologia: string;
  /** Analisi dello schema: undefined = in corso, null = nessun file. */
  schema?: { versione: string | null; versioneDichiarata: string | null; dichiarazione: string | null } | null;
}

export interface AtmapFilterState {
  /** Testo di ricerca già normalizzato. */
  q: string;
  tipo: string;
  filtro: AtmapFiltro;
  ver: AtmapVer;
  dich: AtmapDich;
}

export const EMPTY_FILTERS: AtmapFilterState = { q: '', tipo: '', filtro: 'tutte', ver: '', dich: '' };

export function matchesStato(stato: AtmapStatoValue, filtro: AtmapFiltro): boolean {
  switch (filtro) {
    case 'con': return stato === 'PRESENTE';
    case 'senza': return stato === 'NON_PRESENTE';
    case 'nonverificate': return stato === 'NON_VERIFICATA';
    default: return true;
  }
}

/** Filtri dello schema in AND; una riga senza analisi (o ancora in analisi) non li soddisfa. */
export function matchesSchema(r: AtmapFilterRow, f: Pick<AtmapFilterState, AtmapSchemaFilter>): boolean {
  if (!f.ver && !f.dich) return true;
  const a = r.schema;
  if (!a) return false;
  if (f.ver === 'nr' ? !!a.versione : (f.ver && a.versione !== f.ver)) return false;
  if (f.dich === 'si' && !a.versioneDichiarata) return false;
  if (f.dich === 'no' && a.dichiarazione) return false;
  if (f.dich === 'altro' && (!a.dichiarazione || a.versioneDichiarata)) return false;
  return true;
}

function matchesAll(r: AtmapFilterRow, s: AtmapFilterState): boolean {
  return (!s.q || r.search.includes(s.q)) && (!s.tipo || r.codiceTipologia === s.tipo)
    && matchesStato(r.stato, s.filtro) && matchesSchema(r, s);
}

export interface AtmapFilterView<R extends AtmapFilterRow> {
  filtered: R[];
  /** Righe per ogni scelta di "Presenza AT map", con gli altri filtri attivi. */
  counts: Record<AtmapFiltro, number>;
  /** Righe per ogni scelta dei filtri dello schema ("gruppo:valore"), con gli altri filtri attivi. */
  facets: Record<string, number>;
  /** Righe per ogni tipologia, con gli altri filtri attivi. */
  tipoCounts: Record<string, number>;
}

/**
 * Righe filtrate e, per ogni scelta di ogni menu, quante righe darebbe sostituendo solo quella scelta.
 * `schemaOptions` sono i valori dei due menu dello schema (le versioni arrivano dall'elenco degli schemi).
 */
export function computeView<R extends AtmapFilterRow>(
  rows: R[], s: AtmapFilterState, schemaOptions: Record<AtmapSchemaFilter, string[]>
): AtmapFilterView<R> {
  const filtered = rows.filter(r => matchesAll(r, s));
  const counts = {} as Record<AtmapFiltro, number>;
  FILTRI.forEach(f => counts[f] = f === s.filtro ? filtered.length : rows.filter(r => matchesAll(r, { ...s, filtro: f })).length);
  const facets: Record<string, number> = {};
  (Object.keys(schemaOptions) as AtmapSchemaFilter[]).forEach(name => schemaOptions[name].forEach(value => {
    facets[`${name}:${value}`] = rows.filter(r => matchesAll(r, { ...s, [name]: value })).length;
  }));
  const tipoCounts: Record<string, number> = {};
  const noTipo = { ...s, tipo: '' };
  rows.forEach(r => { if (matchesAll(r, noTipo)) tipoCounts[r.codiceTipologia] = (tipoCounts[r.codiceTipologia] || 0) + 1; });
  return { filtered, counts, facets, tipoCounts };
}

/** True se lo stato dei filtri è esattamente la vista del riquadro (per aria-pressed). */
export function isTileActive(s: AtmapFilterState, tile: AtmapTile): boolean {
  const target = tileState(tile);
  return (Object.keys(EMPTY_FILTERS) as (keyof AtmapFilterState)[]).every(k => s[k] === target[k]);
}

/** Filtri della vista di un riquadro: tutti gli altri azzerati. */
export function tileState(tile: AtmapTile): AtmapFilterState {
  return { ...EMPTY_FILTERS, filtro: tile };
}

/** Clic su un riquadro: la sua vista, oppure tutte le amministrazioni se era già attivo. */
export function clickTile(s: AtmapFilterState, tile: AtmapTile): AtmapFilterState {
  return isTileActive(s, tile) && tile !== 'tutte' ? { ...EMPTY_FILTERS } : tileState(tile);
}

/**
 * Una scelta di un menu si può selezionare se dà almeno una riga con gli altri filtri, se è già quella attiva,
 * oppure se i numeri non sono ancora definitivi (analisi degli schemi in corso).
 */
export function canPick(count: number, selected: boolean, provisional: boolean): boolean {
  return selected || provisional || count > 0;
}

const FILTRO_TESTO: Record<AtmapFiltro, string> = {
  tutte: 'Tutte le amministrazioni',
  con: 'Con AT map',
  senza: 'Senza AT map',
  nonverificate: 'Non verificabili'
};

/** Un filtro attivo; `key` è il filtro da togliere con la ×, null = non si toglie (nessun filtro sulla presenza). */
export interface AtmapChip { key: keyof AtmapFilterState | null; label: string; }

/** "Stai filtrando su": prima la vista del riquadro (una sola, si sostituisce), poi un chip per ogni altro filtro attivo. */
export function filterChips(filtro: AtmapFiltro, altri: { key: keyof AtmapFilterState; label: string; value: string }[]): AtmapChip[] {
  return [
    { key: filtro === 'tutte' ? null : 'filtro', label: FILTRO_TESTO[filtro] },
    ...altri.filter(a => a.value).map(a => ({ key: a.key, label: `${a.label}: ${a.value}` }))
  ];
}
