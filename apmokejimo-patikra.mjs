// Apmokėjimo kelio patikra.
// Svečias: prekė į krepšelį → apmokėjimo puslapis → ar rodomi Paysera ir siuntimo būdai.
// Užsakymo NEPATEIKIA, nieko neperka, slaptažodžių ir raktų nenaudoja.
// GA4 įvykių nesiunčia: be slapukų sutikimo Complianz Google žymos neįkelia.
import { chromium } from 'playwright';

const SITE = (process.env.SKR_SITE || 'https://skruostukai.lt').replace(/\/$/, '');
const UA_SUFFIX = ' SkruostukaiPatikra/1.0 (+info@skruostukai.lt)';
const LAUKIAMA = [
  { vardas: 'Paysera mokėjimas', rx: /Apmokėti per Paysera/i },
  { vardas: 'Omniva', rx: /Omniva/i },
  { vardas: 'LP EXPRESS', rx: /LP\s*EXPRESS/i },
];
const KLAIDOS = /(Fatal error|Parse error|Warning:|Notice:|Kritinė klaida|There has been a critical error)/;

function fail(msg) {
  console.error('NEPAVYKO: ' + msg);
  process.exitCode = 1;
}

const browser = await chromium.launch();
const base = await browser.newContext().then(async (c) => {
  const ua = await (await c.newPage()).evaluate(() => navigator.userAgent);
  await c.close();
  return ua;
});
const ctx = await browser.newContext({ userAgent: base + UA_SUFFIX, viewport: { width: 390, height: 844 }, locale: 'lt-LT' });
const page = await ctx.newPage();
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });

/** Atsitiktinė prekė, kurios pristatymo eilutė (ta pati kaip kortelėje) mini paštomatą. */
let atsake = 0;
let klaida = '';
async function suPastomatu(prekes, bandymai) {
  const eile = prekes.map((p) => [Math.random(), p]).sort((a, b) => a[0] - b[0]).map((x) => x[1]).slice(0, bandymai);
  for (const p of eile) {
    try {
      const m = await page.request.post(`${SITE}/wp-json/skrf/v1/mcp`, {
        data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_product', arguments: { id: p.id } } },
      });
      const eilute = m.ok() ? (await m.json()).result?.structuredContent?.delivery_cost : undefined;
      if (typeof eilute !== 'string') { klaida = `HTTP ${m.status()}`; } else {
        atsake++;
        if (/paštomat/i.test(eilute)) return p;
        console.log(`Praleista, siunčiama tik kurjeriu: ${p.name} (#${p.id})`);
      }
    } catch (e) { klaida = e.message.split('\n')[0]; }
    await page.waitForTimeout(500);
  }
  return null;
}

try {
  // 1. Paprasta, turima, perkama prekė per viešą Store API
  const gauti = async (tvarka) => {
    const r = await page.request.get(`${SITE}/wp-json/wc/store/v1/products?type=simple&stock_status=instock&per_page=100&${tvarka}`);
    if (!r.ok()) throw new Error(`Store API atsakė ${r.status()}`);
    return (await r.json()).filter((p) => p.is_purchasable && p.is_in_stock && Number(p.prices?.price) > 0);
  };
  const naujos = await gauti('orderby=date');
  if (!naujos.length) throw new Error('Store API negrąžino nė vienos perkamos prekės');
  // Tik prekė, kuriai pati parduotuvė žada paštomatą. Didelės siunčiamos tik kurjeriu, jų apmokėjime
  // „Omniva“ ir „LP EXPRESS“ neturi būti. Pažadas ir apmokėjimas skaičiuojami atskirai, todėl tikras gedimas matomas.
  // Tarp naujausių daug baldų ir didelių žaislų, todėl po 10 nesėkmingų bandymų imamos pigiausios (mažos) prekės.
  const preke = await suPastomatu(naujos, 10) || await suPastomatu(await gauti('orderby=price&order=asc'), 30);
  if (!preke) throw new Error(atsake
    ? `iš ${atsake} patikrintų prekių nė viena nežada paštomato (paštomatų kaina ar pristatymo klasės?)`
    : `parduotuvė neatsako, kaip pristatomos prekės (${klaida})`);
  console.log(`Prekė: ${preke.name} (#${preke.id})`);

  // 2. Į krepšelį (WooCommerce ?add-to-cart, kaip ir svetainės atsarginė nuoroda)
  const cartResp = await page.goto(`${SITE}/krepselis/?add-to-cart=${preke.id}`, { waitUntil: 'domcontentloaded' });
  if (!cartResp || cartResp.status() >= 400) throw new Error(`Krepšelis atsakė ${cartResp?.status()}`);
  await page.waitForLoadState('networkidle', { timeout: 20000 }).catch(() => {});

  // 3. Apmokėjimo puslapis – nuoroda iš krepšelio, atsarginiai adresai
  let checkoutUrl = await page.evaluate(() => {
    const a = document.querySelector('a.checkout-button, .wc-proceed-to-checkout a, a[href*="apmok"], a[href*="checkout"]');
    return a ? a.href : null;
  });
  if (!checkoutUrl) checkoutUrl = `${SITE}/apmokejimas/`;
  const co = await page.goto(checkoutUrl, { waitUntil: 'domcontentloaded' });
  if (!co || co.status() >= 400) throw new Error(`Apmokėjimas atsakė ${co?.status()} (${checkoutUrl})`);
  if (/krepselis\/?$/.test(new URL(page.url()).pathname)) throw new Error('Apmokėjimas nukreipė atgal į krepšelį (krepšelis tuščias?)');

  // 4. Laukiami elementai (blokų apmokėjimas pasikrauna per JS)
  for (const l of LAUKIAMA) {
    const ok = await page.getByText(l.rx).first().waitFor({ state: 'visible', timeout: 30000 }).then(() => true, () => false);
    if (ok) console.log(`✓ ${l.vardas}`); else fail(`nerastas „${l.vardas}“ apmokėjimo puslapyje`);
  }
  const html = await page.content();
  const k = html.match(KLAIDOS);
  if (k) fail(`puslapyje PHP klaida: ${k[0]}`);
  if (consoleErrors.length) console.log(`Konsolės klaidos (${consoleErrors.length}): ${consoleErrors.slice(0, 3).join(' | ')}`);
} catch (e) {
  fail(e.message);
} finally {
  if (process.exitCode) await page.screenshot({ path: 'patikra-klaida.png', fullPage: true }).catch(() => {});
  // Krepšelį ištuštinti, kad neliktų sesijos su preke
  await page.goto(`${SITE}/krepselis/`, { waitUntil: 'domcontentloaded' }).catch(() => {});
  await page.evaluate(async () => {
    for (const a of document.querySelectorAll('a.remove, a[href*="remove_item"]')) await fetch(a.href, { credentials: 'include' });
  }).catch(() => {});
  await browser.close();
}
if (!process.exitCode) console.log('Apmokėjimo kelias veikia.');
