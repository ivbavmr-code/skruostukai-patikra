// Patikra po įkėlimo ir kas savaitę.
// Svečias, be slapukų sutikimo, du pločiai (390 ir 1366 px). Nieko neperka, formų nepateikia.
// Krenta, jei: puslapis ne 200, tekste PHP klaida, horizontalus slinkimas, mūsų scenarijų klaida konsolėje,
// arba axe randa NAUJĄ rimtą (serious / critical) prieinamumo pažeidimą, kurio nėra axe-bazine.json.
// Ekrano nuotraukos ir axe ataskaita – „Artifacts“ (palyginti akimis). Pirmas paleidimas be bazinės linijos – tik ataskaita.
import { chromium } from 'playwright';
import AxeBuilder from '@axe-core/playwright';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { diAgentai } from './di-agentai.mjs';

const SITE = (process.env.SKR_SITE || 'https://skruostukai.lt').replace(/\/$/, '');
const OUT = process.env.SKR_OUT || 'po-ikelimo';
const BAZE = process.env.SKR_AXE_BAZE || 'axe-bazine.json';
const UA_SUFFIX = ' SkruostukaiPatikra/1.0 (+info@skruostukai.lt)';
const PAGES = [
  ['pradzia', '/'],
  ['parduotuve', '/parduotuve/'],
  ['preke', null], // pirmoji perkama prekė iš Store API
  ['virtuve', '/virtuve/'],
  ['virtuve-receptas', '/virtuve/#receptas/RCP-20261130-2343-06'],
  ['krepselis', '/krepselis/'],
];
const WIDTHS = [390, 1366];
const PHP_ERR = /(Fatal error|Parse error|Warning:|Notice:|Kritinė klaida|There has been a critical error)/;
const OUR_SRC = new RegExp(SITE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '/wp-content/(plugins/skr|plugins/skruostukai|themes/skruostukai)');

mkdirSync(OUT, { recursive: true });
const fails = [];
const axeAll = {};
const base = existsSync(BAZE) ? JSON.parse(readFileSync(BAZE, 'utf8')) : null;

const browser = await chromium.launch();
const ua = await (async () => { const c = await browser.newContext(); const u = await (await c.newPage()).evaluate(() => navigator.userAgent); await c.close(); return u; })();

async function productUrl(ctx) {
  const r = await ctx.request.get(`${SITE}/wp-json/wc/store/v1/products?stock_status=instock&per_page=5&orderby=date`);
  if (!r.ok()) { fails.push(`Store API atsakė ${r.status()}`); return null; }
  const p = (await r.json()).find((x) => x.permalink);
  return p ? new URL(p.permalink).pathname : null;
}

for (const w of WIDTHS) {
  const ctx = await browser.newContext({ userAgent: ua + UA_SUFFIX, viewport: { width: w, height: w < 600 ? 844 : 900 }, locale: 'lt-LT' });
  const prod = await productUrl(ctx);
  for (const [name, path0] of PAGES) {
    const path = path0 ?? prod;
    if (!path) continue;
    const page = await ctx.newPage();
    const errs = [];
    page.on('pageerror', (e) => errs.push(`pageerror: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error' && OUR_SRC.test(m.location()?.url || '')) errs.push(m.text()); });
    const tag = `${name}@${w}`;
    try {
      const resp = await page.goto(SITE + path, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
      await page.waitForTimeout(1500);
      if (!resp || resp.status() !== 200) fails.push(`${tag}: HTTP ${resp?.status()}`);
      const text = await page.evaluate(() => document.body.innerText);
      if (PHP_ERR.test(text)) fails.push(`${tag}: PHP klaida tekste`);
      const [vw, sw] = await page.evaluate(() => [window.innerWidth, document.documentElement.scrollWidth]);
      if (sw > vw + 1) fails.push(`${tag}: horizontalus slinkimas (${sw} > ${vw})`);
      if (errs.length) fails.push(`${tag}: konsolės klaidos – ${errs.slice(0, 3).join(' | ')}`);
      await page.screenshot({ path: `${OUT}/${tag}.png`, fullPage: false });
      const axe = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
      const rimti = axe.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical');
      axeAll[tag] = rimti.map((v) => v.id).sort();
      // detalės žurnale (Artifacts ne visada pasiekiami) – taisyklė, svarba, kas negerai, iki 3 elementų
      for (const v of rimti) {
        console.log(`AXE ${tag} | ${v.id} | ${v.impact} | ${v.help} | elementų: ${v.nodes.length}`);
        for (const n of v.nodes.slice(0, 3)) {
          console.log(`  ${n.target.join(' ')} | ${n.html.replace(/\s+/g, ' ').slice(0, 160)}`);
          if (n.failureSummary) console.log(`    ${n.failureSummary.replace(/\s+/g, ' ').slice(0, 220)}`);
        }
      }
      if (base) {
        const naujos = axeAll[tag].filter((id) => !(base[tag] ?? []).includes(id));
        if (naujos.length) fails.push(`${tag}: nauji prieinamumo pažeidimai – ${naujos.join(', ')}`);
      }
    } catch (e) {
      fails.push(`${tag}: ${e.message.split('\n')[0]}`);
      await page.screenshot({ path: `${OUT}/${tag}-klaida.png` }).catch(() => {});
    }
    await page.close();
  }
  await ctx.close();
}
await browser.close();

fails.push(...(await diAgentai(SITE, UA_SUFFIX.trim()))); // DI agentų failai sutampa su parduotuve

writeFileSync(`${OUT}/axe-ataskaita.json`, JSON.stringify(axeAll, null, 1) + '\n');
console.log(`Patikrinta ${Object.keys(axeAll).length} puslapių vaizdų. axe rimti: ${Object.values(axeAll).flat().length}${base ? '' : ' (bazinės linijos dar nėra – tik ataskaita; po peržiūros axe-ataskaita.json išsaugoti kaip axe-bazine.json)'}`);
if (fails.length) {
  console.error('NEPAVYKO:\n  ' + fails.join('\n  '));
  process.exitCode = 1;
} else console.log('Viskas gerai.');
