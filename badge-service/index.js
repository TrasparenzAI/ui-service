// index.js
const echarts = require('echarts');
const sharp = require('sharp');
const express = require('express');
const { buildGaugeOption } = require('./gauge-options');

const app = express();
const RESULT_API_URL = process.env.RESULT_API_URL;
const RULE_API_URL = process.env.RULE_API_URL;
const COMPANY_API_URL = process.env.COMPANY_API_URL;

app.disable('x-powered-by');

// Limiti dell'immagine: evitano che una richiesta faccia generare PNG enormi
const MIN_SIZE = 100;
const MAX_SIZE = 2000;
// Codice IPA: lettere, cifre, underscore, trattino e punto
const CODICE_IPA_PATTERN = /^[A-Za-z0-9_.-]{1,64}$/;

function sizeParam(value, defaultValue) {
  const n = parseInt(value, 10);
  if (!Number.isFinite(n)) return defaultValue;
  return Math.min(MAX_SIZE, Math.max(MIN_SIZE, n));
}

function countRules(node) {
  let count = 1; // conta questo nodo
  if (node.childs) {
    for (const child of Object.values(node.childs)) {
      count += countRules(child);
    }
  }
  return count;
}

// Recupera il totale delle regole dal rule-service
async function getTotalRules(rootRule) {
  const response = await fetch(`${RULE_API_URL}/v1/rules`);
  if (!response.ok) throw new Error(`Rule service non raggiungibile`);
  const allRules = await response.json();
  const rootNode = allRules[rootRule];
  if (!rootNode) throw new Error(`Root rule '${rootRule}' non trovata in jsonrules`);

  const total = Object.values(rootNode.childs ?? {})
    .reduce((sum, child) => sum + countRules(child), 0) + 1;
  
  return total;
}

app.get('/badge/:codiceIpa.png', async (req, res) => {
  try {
    const { codiceIpa } = req.params;
    if (!CODICE_IPA_PATTERN.test(codiceIpa)) return res.status(400).end();
    // parametri opzionali con default, limitati tra MIN_SIZE e MAX_SIZE
    const width  = sizeParam(req.query.width, 400);
    const height = sizeParam(req.query.height, 300);

    console.log('[REQUEST BADGE]', {
      codiceIpa,
      width,
      height,
      time: new Date().toISOString()
    });

    const companyUrl = `${COMPANY_API_URL}/v1/companies?codiceIpa=${encodeURIComponent(codiceIpa)}`;
    const responseCompany = await fetch(companyUrl);
    const companyData = await responseCompany.json();
    const companysArray = companyData.content || []; 
    
    if (companysArray.length == 0) return res.status(404).end();

    const url = `${RESULT_API_URL}/v1/results/codiceipa/count?codiceIpa=${encodeURIComponent(codiceIpa)}&status=200&status=202`;

    const response = await fetch(url);

    const data = await response.json();

    // 2. Filtra sull'array identificato
    const rulesOK = data.total;

    const rootRule = data.rule;
    const totalRules = await getTotalRules(rootRule); 

    const gaugeData = {
      rulesOK: rulesOK,
      total: totalRules,
      denominazioneEnte: companysArray[0].denominazioneEnte,
      codiceIpa
    };

    // ECharts SSR ufficiale — genera SVG senza browser né canvas
    const chart = echarts.init(null, null, {
      renderer: 'svg',
      ssr: true,
      width: width,
      height: height
    });

    chart.setOption(buildGaugeOption(gaugeData, {
      showTitle: true,
      containerWidth: width + 250,
      showToolbox: false,
      ssr: true
    }));

    const svgStr = chart.renderToSVGString();
    chart.dispose();

    // SVG → PNG con sharp
    const buffer = await sharp(Buffer.from(svgStr))
      .png()
      .toBuffer();

    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'public, max-age=86400');          // 1 giorno browser
    res.setHeader('Expires', new Date(Date.now() + 86400000).toUTCString()); // fallback HTTP/1.0
    res.setHeader('ETag', `${codiceIpa}-${width}-${height}`);         // revalidazione
    res.end(buffer);

  } catch (e) {
    console.error(e);
    // il dettaglio resta nel log: al client non vanno informazioni sui servizi interni
    res.status(500).json({ error: 'Errore nella generazione del badge' });
  }
});

app.listen(3001, () => console.log('Badge service on :3001'));