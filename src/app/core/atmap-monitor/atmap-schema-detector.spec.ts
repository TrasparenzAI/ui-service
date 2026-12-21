import type { AtmapSchemaSet } from './atmap-schema-detector';
import { compileSchemas, detectSchema, origineLabel, schemaNelFile } from './atmap-schema-detector';
import { buildAtmapTree } from './atmap-tree';

const xsd = (ns: string, body: string) =>
  `<xs:schema xmlns:xs="http://www.w3.org/2001/XMLSchema" targetNamespace="${ns}">${body}</xs:schema>`;
const el = (name: string, type = 'Link') => `<!-- ${name.toUpperCase()} --><xs:element name="${name}" type="${type}"/>`;
const V1 = xsd('urn:v1', `<xs:complexType name="C"><xs:sequence>${['home', 'personale', 'incarichi'].map(n => el(n)).join('')}</xs:sequence></xs:complexType>
  <xs:element name="map"><xs:complexType><xs:sequence>${el('gruppo_v1', 'C')}</xs:sequence></xs:complexType></xs:element>`);
const V2 = xsd('urn:v2', `<xs:complexType name="C"><xs:sequence>${['home', 'personale', 'dotazione', 'bilanci', 'preventivo'].map(n => el(n)).join('')}</xs:sequence></xs:complexType>
  <xs:element name="at_map"><xs:complexType><xs:sequence>${el('gruppo_v2', 'C')}</xs:sequence></xs:complexType></xs:element>`);

describe('Schema adottato dalla AT map', () => {
  let set: AtmapSchemaSet;
  beforeAll(() => set = compileSchemas([
    { versione: 'v1.0', xsdName: 'urlmap-v1.0.schema.xsd', jsonName: 'urlmap-v1.0.schema.json', xsd: V1 },
    { versione: 'v2.0', xsdName: 'urlmap-v2.0.schema.xsd', jsonName: 'urlmap-v2.0.schema.json', xsd: V2 }
  ], 'v2.0', { ordine: 'v2.0', sezioni: ['personale', 'bilanci'], sottosezioni: { incarichi: 'personale' } }, new DOMParser()));

  const json = (value: unknown) => detectSchema(JSON.stringify(value), 'JSON', set);

  it('schema indicato nel JSON, anche se il contenuto non corrisponde: nessun giudizio di conformità', () => {
    const a = json({ $schema: 'https://x/urlmap-v2.0.schema.json', gruppo_v1: { home: 'http://a' } });
    expect([a.versione, a.origine, a.ufficiale]).toEqual(['v2.0', 'indicato', true]);
    expect(Object.keys(a)).not.toContain('conforme');
  });

  it('schema indicato nell\'XML: nome del file dello schema, poi spazio dei nomi', () => {
    const loc = (ns: string, ref: string) => `<map xmlns="${ns}" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="${ns} ${ref}"/>`;
    expect(detectSchema(loc('urn:altro', 'https://x/URLMAP-v1.0.schema.xsd'), 'XML', set).versioneDichiarata).toBe('v1.0');
    expect(detectSchema('<at_map xmlns="urn:v2"/>', 'XML', set).versioneDichiarata).toBe('v2.0');
  });

  it('schema non indicato ma riconosciuto dal contenuto: rilevato', () => {
    const a = json({ gruppo_v1: { home: 'http://a', personale: 'http://b' } });
    expect([a.versione, a.origine, a.dichiarazione, a.ufficiale]).toEqual(['v1.0', 'rilevato', null, false]);
    expect(origineLabel(a)).toBe('rilevato');
  });

  it('riferimento sconosciuto: si rileva dal contenuto e si conserva il riferimento', () => {
    const a = json({ $schema: 'https://x/1.0.0/urlmap.schema.json', gruppo_v1: { home: 'http://a' } });
    expect([a.versione, a.origine, a.versioneDichiarata]).toEqual(['v1.0', 'rilevato', null]);
    expect(a.dichiarazione).toBe('https://x/1.0.0/urlmap.schema.json');
    expect(schemaNelFile(a)).toBe('Non riconosciuto');
  });

  it('file misto in parità (radice v2, contenitore v1): resta la versione più vecchia', () => {
    expect(detectSchema('<at_map xmlns="urn:altro"><gruppo_v1><item/></gruppo_v1></at_map>', 'XML', set).versione).toBe('v1.0');
  });

  it('non rilevato: contenuto estraneo, vuoto o non leggibile', () => {
    [['{"a":{"b":"c"}}', 'JSON'], ['', 'JSON'], ['{', 'JSON'], ['[]', 'JSON'], ['<html><body>Not Found</body></html>', 'XML']].forEach(([text, format]) => {
      const a = detectSchema(text, format, set);
      expect([a.versione, a.origine]).withContext(text).toEqual([null, null]);
      expect(origineLabel(a)).toBe('non indicato');
    });
  });

  it('albero: ogni voce del file una volta sola, senza voci mancanti', () => {
    const entries = ['amministrazione_trasparente', 'dotazione', 'personale', 'incarichi', 'preventivo', 'sconosciuta', 'personale']
      .map((key, i) => ({ key, value: `http://${i}` }));
    const t = buildAtmapTree(entries, set);
    expect(t.radice.map(v => v.key)).toEqual(['amministrazione_trasparente']);
    expect(t.sezioni.map(s => [s.key, s.nome, s.voce?.url, s.figli.map(f => f.key)])).toEqual([
      ['personale', 'PERSONALE', 'http://2', ['dotazione', 'incarichi', 'personale']],
      ['bilanci', 'BILANCI', undefined, ['preventivo']]
    ]);
    expect(t.altre.map(v => v.key)).toEqual(['sconosciuta']);
    expect(t.radice.length + t.altre.length + t.sezioni.reduce((n, s) => n + s.figli.length + (s.voce ? 1 : 0), 0)).toBe(t.totale);
    expect(buildAtmapTree(entries, null).altre.length).toBe(6);
  });
});
