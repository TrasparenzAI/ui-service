/**
 * Spec 021: quale schema ANAC usa una AT map (v1.0, v2.0, …). Solo riconoscimento: il file NON viene validato.
 * ANAC non ha ancora indicato quali sezioni valgono per ogni amministrazione, quindi niente conformità,
 * sezioni previste o mancanti (decisione dell'utente, 2026-12-21).
 *
 * - "indicato": il file indica lo schema ($schema nel JSON; xsi:schemaLocation o spazio dei nomi nell'XML);
 * - "rilevato": il file non lo indica (o indica un riferimento sconosciuto) ma contenitori e nomi delle voci
 *   corrispondono a una versione;
 * - versione null: schema non rilevato.
 *
 * File senza dipendenze da Angular: il DOMParser si passa da fuori (browser o @xmldom/xmldom nei test).
 */
const XS = 'http://www.w3.org/2001/XMLSchema';
const XSI = 'http://www.w3.org/2001/XMLSchema-instance';

export interface AtmapSchemaSource { versione: string; xsdName: string; jsonName: string; xsd: string; }

/** Raggruppamento delle voci in sezioni: vedi README di assets/atmap-schemas. */
export interface AtmapAlbero {
  ordine: string;
  sezioni: string[];
  sottosezioni?: Record<string, string>;
}

interface SchemaVersion {
  versione: string;
  /** Nomi dei file dello schema (XSD e JSON), minuscoli. */
  files: string[];
  ns: string;
  /** Tutti i nomi di voce. */
  names: Set<string>;
  /** Voci che contengono altre voci (radice, contenitori). */
  structural: Set<string>;
}

export interface AtmapSchemaSet {
  /** Versione richiesta da ANAC. */
  ufficiale: string;
  versioni: SchemaVersion[];
  /** Nomi leggibili delle voci (dai commenti degli XSD), per chiave. */
  labels: Map<string, string>;
  /** Sezioni, nell'ordine in cui si mostrano. */
  sezioni: string[];
  /** Sezione di appartenenza di ogni sottosezione. */
  parents: Map<string, string>;
  domParser: DOMParser;
}

export interface AtmapSchemaInfo {
  /** Riferimento allo schema scritto nel file, così com'è (null = schema non indicato). */
  dichiarazione: string | null;
  /** Versione a cui corrisponde il riferimento (null se assente o sconosciuto). */
  versioneDichiarata: string | null;
  /** Schema adottato, indicato nel file o rilevato; null = non rilevato. */
  versione: string | null;
  origine: 'indicato' | 'rilevato' | null;
  /** True se `versione` è quella richiesta da ANAC. */
  ufficiale: boolean;
  versioneUfficiale: string;
}

function elements(node: Document | Element, ns: string | null, name: string): Element[] {
  const list = ns ? node.getElementsByTagNameNS(ns, name) : node.getElementsByTagName(name);
  return Array.from({ length: list.length }, (_, i) => list[i]);
}

/** Commento che precede l'elemento (le etichette delle voci negli XSD ANAC). */
function precedingComment(el: Element): string | null {
  let node = el.previousSibling;
  while (node && node.nodeType === 3 && !(node.nodeValue || '').trim()) node = node.previousSibling;
  return node && node.nodeType === 8 ? (node.nodeValue || '').trim() || null : null;
}

export function compileSchemas(
  sources: AtmapSchemaSource[], ufficiale: string, albero: AtmapAlbero | null, domParser: DOMParser
): AtmapSchemaSet {
  const labels = new Map<string, string>();
  const parents = new Map<string, string>(Object.entries(albero?.sottosezioni || {}));
  const sezioni = albero?.sezioni || [];
  const versioni = sources.map(src => {
    const doc = domParser.parseFromString(src.xsd, 'application/xml');
    const types = elements(doc, XS, 'complexType').filter(t => t.getAttribute('name'));
    const typeNames = new Set(types.map(t => t.getAttribute('name')));
    const nameOf = (el: Element) => el.getAttribute('name') || '';
    const all = elements(doc, XS, 'element');
    const structural = new Set(all
      .filter(el => typeNames.has((el.getAttribute('type') || '').replace(/^.*:/, '')) || elements(el, XS, 'complexType').length)
      .map(nameOf));
    all.forEach(el => {
      const label = precedingComment(el);
      if (label && !labels.has(nameOf(el))) labels.set(nameOf(el), label);
    });
    // Nella versione `ordine` ogni sezione è seguita dalle sue sottosezioni
    if (src.versione === albero?.ordine) types.forEach(type => {
      let current: string | null = null;
      elements(type, XS, 'element').map(nameOf).forEach(key => {
        if (sezioni.includes(key)) current = key;
        else if (current && !parents.has(key)) parents.set(key, current);
      });
    });
    return {
      versione: src.versione, files: [src.xsdName.toLowerCase(), src.jsonName.toLowerCase()],
      ns: normalizeRef(doc.documentElement.getAttribute('targetNamespace') || ''), names: new Set(all.map(nameOf)), structural
    };
  });
  return { ufficiale, versioni, labels, sezioni, parents, domParser };
}

function normalizeRef(ref: string): string {
  return ref.trim().replace(/\\\//g, '/').replace(/#$/, '').toLowerCase();
}

/** Versione a cui punta un riferimento: stesso nome di file (XSD o JSON), oppure stesso spazio dei nomi. */
function versionOfRef(ref: string, set: AtmapSchemaSet, isNamespace: boolean): string | null {
  const norm = normalizeRef(ref);
  const file = norm.split(/[/?]/).filter(Boolean).pop() || '';
  return set.versioni.find(v => isNamespace ? norm === v.ns : v.files.includes(file))?.versione || null;
}

/** Nomi delle voci del file e, a parte, di quelle che ne contengono altre. */
function fileNames(data: unknown, doc: Document | null): { all: Set<string>; structural: Set<string> } {
  const all = new Set<string>();
  const structural = new Set<string>();
  if (doc) {
    elements(doc, null, '*').forEach(el => {
      all.add(el.localName);
      if (el.getElementsByTagName('*').length) structural.add(el.localName);
    });
  } else {
    const walk = (value: unknown) => {
      if (!value || typeof value !== 'object') return;
      Object.entries(value).forEach(([key, child]) => {
        if (!Array.isArray(value)) {
          all.add(key);
          if (child && typeof child === 'object') structural.add(key);
        }
        walk(child);
      });
    };
    walk(data);
  }
  return { all, structural };
}

/** Versione con la struttura più vicina: contano di più i contenitori, poi le voci in comune, meno quelle sconosciute. */
function closestVersion(data: unknown, doc: Document | null, set: AtmapSchemaSet): string | null {
  const names = fileNames(data, doc);
  let best = 0;
  let versione: string | null = null;
  set.versioni.forEach(v => {
    const known = [...names.all].filter(n => v.names.has(n)).length;
    const score = 10 * [...names.structural].filter(n => v.structural.has(n)).length + known - (names.all.size - known) / 2;
    // A parità resta la prima dell'elenco (la più vecchia): non si attribuisce lo schema richiesto senza una prova
    if (score > best) { best = score; versione = v.versione; }
  });
  return versione;
}

export function detectSchema(content: string | null | undefined, format: string | null | undefined, set: AtmapSchemaSet): AtmapSchemaInfo {
  const text = (content || '').replace(/^\uFEFF/, '').trim();
  const isXml = format ? format.toUpperCase() === 'XML' : text.startsWith('<');
  const result: AtmapSchemaInfo = {
    dichiarazione: null, versioneDichiarata: null, versione: null, origine: null, ufficiale: false, versioneUfficiale: set.ufficiale
  };
  let doc: Document | null = null;
  let data: unknown = null;
  // File vuoto o non leggibile: schema non rilevato
  try {
    if (isXml) {
      doc = set.domParser.parseFromString(text, 'application/xml');
      if (!doc?.documentElement || doc.getElementsByTagName('parsererror').length) return result;
    } else {
      data = JSON.parse(text);
      if (!data || typeof data !== 'object' || Array.isArray(data)) return result;
    }
  } catch { return result; }

  if (doc) {
    const root = doc.documentElement;
    const tokens = (root.getAttributeNS(XSI, 'schemaLocation') || '').trim().split(/\s+/).filter(Boolean);
    const noNs = root.getAttributeNS(XSI, 'noNamespaceSchemaLocation');
    const files = [...tokens.filter((_, i) => i % 2 === 1), ...(noNs ? [noNs] : [])];
    const spaces = [...tokens.filter((_, i) => i % 2 === 0), ...(root.namespaceURI ? [root.namespaceURI] : [])];
    result.dichiarazione = [...new Set([...tokens, ...(noNs ? [noNs] : []), ...spaces])].join(' ') || null;
    // Il nome del file dello schema prevale sullo spazio dei nomi
    result.versioneDichiarata = files.map(r => versionOfRef(r, set, false)).find(Boolean)
      || spaces.map(r => versionOfRef(r, set, true)).find(Boolean) || null;
  } else {
    const ref = (data as Record<string, unknown>)['$schema'];
    if (typeof ref === 'string' && ref.trim()) {
      result.dichiarazione = ref.trim();
      result.versioneDichiarata = versionOfRef(ref, set, false);
    }
  }
  result.versione = result.versioneDichiarata || closestVersion(data, doc, set);
  result.origine = result.versioneDichiarata ? 'indicato' : result.versione ? 'rilevato' : null;
  result.ufficiale = result.versione === set.ufficiale;
  return result;
}

/** Cosa dice il file sullo schema: gli stessi tre termini in filtri, pannello e CSV. */
export function schemaNelFile(a: AtmapSchemaInfo): string {
  return a.versioneDichiarata ? 'Indicato' : a.dichiarazione ? 'Non riconosciuto' : 'Non indicato';
}

/** Da dove viene lo schema adottato, in breve (tabella): indicato nel file, rilevato dal contenuto, oppure perché manca. */
export function origineLabel(a: AtmapSchemaInfo): string {
  return a.origine || schemaNelFile(a).toLowerCase();
}

/** La stessa cosa per esteso (tooltip della tabella). */
export function origineTitle(a: AtmapSchemaInfo): string {
  if (a.versioneDichiarata) return `Schema indicato nel file: ${a.dichiarazione}`;
  const ref = a.dichiarazione ? `Schema indicato nel file non riconosciuto: ${a.dichiarazione}` : 'Schema non indicato nel file';
  return `${ref}. ${a.versione ? 'Schema rilevato automaticamente dal contenuto' : 'Schema non rilevato dal contenuto'}`;
}
