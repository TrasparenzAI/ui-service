import type { AtmapSchemaSet } from './atmap-schema-detector';

/**
 * Spec 021 (FR-022): voci del file AT map raccolte in sezioni e sottosezioni, solo per consultarle.
 * Nessun confronto con lo schema: ogni voce del file compare una volta, senza dire se è prevista o se ne mancano.
 */
export interface AtmapVoce { key: string; nome: string; url: string; }
/** voce null: nel file ci sono sottosezioni ma non la voce della sezione. */
export interface AtmapTreeSection { key: string; nome: string; voce: AtmapVoce | null; figli: AtmapVoce[]; }
export interface AtmapTree {
  /** Voci fuori dalle sezioni, a partire dalla pagina principale (es. amministrazione_trasparente). */
  radice: AtmapVoce[];
  sezioni: AtmapTreeSection[];
  altre: AtmapVoce[];
  totale: number;
}

const HOME = ['amministrazione_trasparente', 'societa_trasparente'];

export function buildAtmapTree(entries: { key: string; value: string }[], set: AtmapSchemaSet | null): AtmapTree {
  const nome = (key: string) => set?.labels.get(key) || key;
  const sections = new Map<string, AtmapTreeSection>();
  const tree: AtmapTree = { radice: [], sezioni: [], altre: [], totale: entries.length };
  entries.forEach(({ key, value }) => {
    const voce: AtmapVoce = { key, nome: nome(key), url: value };
    const sectionKey = set?.sezioni.includes(key) ? key : set?.parents.get(key);
    if (HOME.includes(key)) { tree.radice.push(voce); return; }
    if (!sectionKey) { tree.altre.push(voce); return; }
    let section = sections.get(sectionKey);
    if (!section) sections.set(sectionKey, section = { key: sectionKey, nome: nome(sectionKey), voce: null, figli: [] });
    if (key === sectionKey && !section.voce) section.voce = voce; else section.figli.push(voce);
  });
  tree.sezioni = (set?.sezioni || []).map(k => sections.get(k)).filter((s): s is AtmapTreeSection => !!s);
  return tree;
}
