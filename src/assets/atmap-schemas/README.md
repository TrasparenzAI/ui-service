# Schemi ANAC della AT map

Copie degli XSD ufficiali pubblicati da ANAC sulla guida servizi
(https://guida-servizi.anticorruzione.it/help/trasparenza/sitemap/schemas/), scaricati il 2026-12-18 e non modificati.
L'applicazione li legge da qui e non chiama mai i servizi ANAC.

Servono solo a riconoscere quale versione dello schema usa una AT map e a mostrare i nomi leggibili delle voci.
**Il file non viene validato**: nessuna verifica di conformità o delle sezioni.

- `index.json`: elenco delle versioni, con il file XSD e il nome del file JSON Schema (usato solo per riconoscere il
  riferimento `$schema`; il file non è copiato qui), e `ufficiale`, la versione richiesta da ANAC.
- Nuova versione ANAC: copiare qui l'XSD, aggiungerla a `versioni` e, se è quella richiesta, cambiare `ufficiale`.

## Raggruppamento delle voci (`albero` in `index.json`)

Gli schemi ANAC sono elenchi piatti. Per mostrare le voci del file in sezioni e sottosezioni:

- `ordine`: versione in cui ogni sezione è seguita dalle sue sottosezioni (v2.0);
- `sezioni`: le voci che sono sezioni, nell'ordine in cui si mostrano;
- `sottosezioni`: le voci che quell'ordine non copre.
