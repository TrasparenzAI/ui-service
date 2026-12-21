import type { AtmapFilterRow, AtmapFilterState, AtmapSchemaFilter, AtmapTile } from './atmap-monitor-filters';
import { EMPTY_FILTERS, FILTRI, canPick, clickTile, computeView, filterChips, isTileActive, matchesSchema, tileState } from './atmap-monitor-filters';

/** Righe di prova: tutti gli stati, versioni e dichiarazioni, due tipologie. */
function makeRows(): AtmapFilterRow[] {
  const rows: AtmapFilterRow[] = [];
  const schemas: AtmapFilterRow['schema'][] = [
    { versione: 'v2.0', versioneDichiarata: 'v2.0', dichiarazione: 'urlmap-v2.0.schema.json' },
    { versione: 'v2.0', versioneDichiarata: 'v2.0', dichiarazione: 'urlmap-v2.0.schema.json' },
    { versione: 'v1.0', versioneDichiarata: 'v1.0', dichiarazione: 'urlmap-v1.0.schema.xsd' },
    { versione: 'v1.0', versioneDichiarata: null, dichiarazione: null },
    { versione: 'v1.0', versioneDichiarata: null, dichiarazione: '.../1.0.0/urlmap.schema.json' },
    { versione: null, versioneDichiarata: null, dichiarazione: null }
  ];
  ['L6', 'C13'].forEach(tipo => {
    schemas.forEach((schema, i) => rows.push({ stato: 'PRESENTE', search: `comune ${tipo} ${i}`, codiceTipologia: tipo, schema }));
    rows.push({ stato: 'NON_PRESENTE', search: `ente senza ${tipo}`, codiceTipologia: tipo, schema: null });
    rows.push({ stato: 'NON_VERIFICATA', search: `ente non verificato ${tipo}`, codiceTipologia: tipo, schema: null });
  });
  return rows;
}

const OPTIONS: Record<AtmapSchemaFilter, string[]> = { ver: ['v2.0', 'v1.0', 'nr'], dich: ['si', 'no', 'altro'] };
const TILES: AtmapTile[] = ['tutte', 'con', 'senza', 'nonverificate'];

/** Numero scritto sul riquadro (riepilogo su tutte le righe). */
function tileNumber(rows: AtmapFilterRow[], tile: AtmapTile): number {
  switch (tile) {
    case 'tutte': return rows.length;
    case 'con': return rows.filter(r => r.stato === 'PRESENTE').length;
    case 'senza': return rows.filter(r => r.stato === 'NON_PRESENTE').length;
    case 'nonverificate': return rows.filter(r => r.stato === 'NON_VERIFICATA').length;
  }
}

/** Generatore pseudo-casuale con seme fisso: i test danno sempre lo stesso risultato. */
function rng(seed: number): () => number {
  return () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
}

describe('Filtri del Monitoraggio AT map', () => {
  const rows = makeRows();

  describe('riquadri', () => {
    it('ogni riquadro mostra nella lista esattamente il numero scritto sul riquadro, da qualsiasi stato di partenza', () => {
      const starts: AtmapFilterState[] = [
        EMPTY_FILTERS,
        { ...EMPTY_FILTERS, ver: 'v2.0' },
        { ...EMPTY_FILTERS, filtro: 'senza' },
        { ...EMPTY_FILTERS, ver: 'v1.0', dich: 'no' },
        { ...EMPTY_FILTERS, q: 'comune', tipo: 'C13' },
        { ...EMPTY_FILTERS, q: 'nessun risultato' }
      ];
      starts.forEach(start => TILES.forEach(tile => {
        const s = clickTile(start, tile);
        if (isTileActive(start, tile) && tile !== 'tutte') return; // secondo clic: vedi il test successivo
        expect(computeView(rows, s, OPTIONS).filtered.length).withContext(`${JSON.stringify(start)} → ${tile}`).toBe(tileNumber(rows, tile));
      }));
    });

    it('un secondo clic sul riquadro attivo torna a tutte le amministrazioni', () => {
      TILES.forEach(tile => {
        const twice = clickTile(clickTile(EMPTY_FILTERS, tile), tile);
        expect(twice).withContext(tile).toEqual(EMPTY_FILTERS);
        expect(computeView(rows, twice, OPTIONS).filtered.length).toBe(rows.length);
      });
    });

    it('molti clic di fila non portano mai a una lista vuota', () => {
      let s = EMPTY_FILTERS;
      const next = rng(7);
      for (let i = 0; i < 500; i++) {
        s = clickTile(s, TILES[Math.floor(next() * TILES.length)]);
        expect(computeView(rows, s, OPTIONS).filtered.length).withContext(JSON.stringify(s)).toBeGreaterThan(0);
      }
    });

    it('è segnato come attivo solo il riquadro della vista mostrata', () => {
      TILES.forEach(tile => {
        const s = tileState(tile);
        TILES.forEach(other => expect(isTileActive(s, other)).withContext(`${tile} / ${other}`).toBe(other === tile));
      });
      expect(TILES.some(t => isTileActive({ ...EMPTY_FILTERS, filtro: 'con', ver: 'v2.0' }, t))).toBeFalse();
    });
  });

  it('chip: uno solo per il riquadro, che si sostituisce, poi uno per ogni altro filtro attivo', () => {
    expect(TILES.map(t => filterChips(tileState(t).filtro, []))).toEqual([
      [{ key: null, label: 'Tutte le amministrazioni' }], [{ key: 'filtro', label: 'Con AT map' }],
      [{ key: 'filtro', label: 'Senza AT map' }], [{ key: 'filtro', label: 'Non verificabili' }]
    ]);
    expect(filterChips('con', [
      { key: 'tipo', label: 'Tipologia', value: '' }, { key: 'ver', label: 'Schema adottato', value: 'v1.0' }, { key: 'q', label: 'Ricerca', value: 'roma' }
    ])).toEqual([
      { key: 'filtro', label: 'Con AT map' }, { key: 'ver', label: 'Schema adottato: v1.0' }, { key: 'q', label: 'Ricerca: roma' }
    ]);
  });

  describe('menu a tendina', () => {
    /** Ogni scelta selezionabile dei menu, dato lo stato attuale. */
    function pickableMoves(s: AtmapFilterState): Partial<AtmapFilterState>[] {
      const v = computeView(rows, s, OPTIONS);
      const moves: Partial<AtmapFilterState>[] = [{ tipo: '' }, { filtro: 'tutte' }, { ver: '' }, { dich: '' }];
      Object.keys(v.tipoCounts).forEach(t => { if (canPick(v.tipoCounts[t], s.tipo === t, false)) moves.push({ tipo: t }); });
      FILTRI.forEach(f => { if (canPick(v.counts[f], s.filtro === f, false)) moves.push({ filtro: f }); });
      (Object.keys(OPTIONS) as AtmapSchemaFilter[]).forEach(name => OPTIONS[name].forEach(value => {
        if (canPick(v.facets[`${name}:${value}`], s[name] === value, false)) moves.push({ [name]: value });
      }));
      return moves;
    }

    it('il numero accanto a ogni scelta è quello che si ottiene selezionandola', () => {
      const states: AtmapFilterState[] = [EMPTY_FILTERS, { ...EMPTY_FILTERS, filtro: 'con', dich: 'no' }, { ...EMPTY_FILTERS, tipo: 'L6', ver: 'v1.0' }];
      states.forEach(s => {
        const v = computeView(rows, s, OPTIONS);
        FILTRI.forEach(f => expect(v.counts[f]).toBe(computeView(rows, { ...s, filtro: f }, OPTIONS).filtered.length));
        Object.keys(v.tipoCounts).forEach(t => expect(v.tipoCounts[t]).toBe(computeView(rows, { ...s, tipo: t }, OPTIONS).filtered.length));
        (Object.keys(OPTIONS) as AtmapSchemaFilter[]).forEach(name => OPTIONS[name].forEach(value =>
          expect(v.facets[`${name}:${value}`]).toBe(computeView(rows, { ...s, [name]: value }, OPTIONS).filtered.length)));
      });
    });

    it('le combinazioni impossibili non si possono selezionare', () => {
      const senza = computeView(rows, { ...EMPTY_FILTERS, filtro: 'senza' }, OPTIONS);
      expect(canPick(senza.facets['dich:si'], false, false)).toBeFalse();
      expect(canPick(senza.facets['ver:v2.0'], false, false)).toBeFalse();
      const dichiarate = computeView(rows, { ...EMPTY_FILTERS, dich: 'si' }, OPTIONS);
      expect(canPick(dichiarate.counts.senza, false, false)).toBeFalse();
      expect(canPick(dichiarate.counts.nonverificate, false, false)).toBeFalse();
      expect(canPick(dichiarate.facets['ver:nr'], false, false)).toBeFalse();
    });

    it('scegliendo solo le scelte selezionabili, in qualsiasi ordine, la lista non è mai vuota', () => {
      const next = rng(42);
      for (let run = 0; run < 50; run++) {
        let s = EMPTY_FILTERS;
        for (let i = 0; i < 40; i++) {
          const moves = pickableMoves(s);
          const move = next() < 0.1 ? clickTile(s, TILES[Math.floor(next() * TILES.length)]) : { ...s, ...moves[Math.floor(next() * moves.length)] };
          s = move;
          expect(computeView(rows, s, OPTIONS).filtered.length).withContext(JSON.stringify(s)).toBeGreaterThan(0);
        }
      }
    });

    it('durante l\'analisi degli schemi le scelte restano selezionabili (numeri provvisori)', () => {
      expect(canPick(0, false, true)).toBeTrue();
      expect(canPick(0, true, false)).toBeTrue();
      expect(canPick(0, false, false)).toBeFalse();
    });
  });

  describe('filtri dello schema', () => {
    const r = (schema: AtmapFilterRow['schema']): AtmapFilterRow => ({ stato: 'PRESENTE', search: '', codiceTipologia: 'L6', schema });
    const v1nd = r({ versione: 'v1.0', versioneDichiarata: null, dichiarazione: null });
    const altro = r({ versione: 'v1.0', versioneDichiarata: null, dichiarazione: 'x.json' });

    it('combina versione e dichiarazione', () => {
      expect(matchesSchema(v1nd, { ver: 'v1.0', dich: 'no' })).toBeTrue();
      expect(matchesSchema(v1nd, { ver: 'v2.0', dich: '' })).toBeFalse();
      expect(matchesSchema(v1nd, { ver: '', dich: 'si' })).toBeFalse();
      expect(matchesSchema(altro, { ver: '', dich: 'altro' })).toBeTrue();
      expect(matchesSchema(altro, { ver: '', dich: 'no' })).toBeFalse();
      expect(matchesSchema(r({ versione: null, versioneDichiarata: null, dichiarazione: null }), { ver: 'nr', dich: '' })).toBeTrue();
    });

    it('una riga senza file o ancora in analisi non soddisfa i filtri dello schema', () => {
      expect(matchesSchema(r(null), { ver: '', dich: 'no' })).toBeFalse();
      expect(matchesSchema(r(undefined), { ver: 'v1.0', dich: '' })).toBeFalse();
      expect(matchesSchema(r(undefined), { ver: '', dich: '' })).toBeTrue();
    });
  });
});
