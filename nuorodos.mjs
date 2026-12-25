// Savaitinė nuorodų patikra. Tik skaito: jokių formų, jokio JS vykdymo, analitikos žymos nesiunčiamos.
// Eiga: sitemap → puslapiai → <a href> ir <img src> → kiekviena nuoroda.
// Krenta (exit 1): sitemap puslapis ne 200, vidinė nuoroda ne 200 arba su peradresavimu, išorinė nuoroda 404 / 410 / 5xx / tinklo klaida.
// Tik įspėjimas: išorinės 400 / 401 / 403 / 405 / 429 / 999 (dažnai robotų blokavimas) ir žinomi robotų blokuotojai (IGNORE).
// Ataskaita – $GITHUB_STEP_SUMMARY ir nuorodos-ataskaita.json.
import { writeFileSync, appendFileSync } from 'node:fs';

const SITE = process.env.SKR_SITE || 'https://skruostukai.lt';
const HOST = new URL(SITE).host;
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 SkruostukaiLinkCheck';
const CONC = 6;
// Svetainės, kurios automatiniam tikrinimui grąžina klaidą, nors žmogui atsidaro (patikrinta 2026-12-09 / -10 tikroje naršyklėje).
const IGNORE = [/^https?:\/\/(www\.)?facebook\.com\//, /^https?:\/\/(www\.)?instagram\.com\//, /^https?:\/\/(www\.)?tiktok\.com\//, /^https?:\/\/e-seimas\.lrs\.lt\//];
const SOFT = new Set([400, 401, 403, 405, 429, 999]);
// Svetainės, kurios GitHub serveriams grąžina 404, nors žmogui puslapis yra (2026-12-10: fda.gov – iš kompiuterio 200, iš GitHub 404).
// 2026-12-25: canada.ca ir service.simba-dickie.com GitHub serveriams neatsako, nors puslapiai veikia.
const SOFT_HOSTS = [/(^|\.)fda\.gov$/, /(^|\.)canada\.ca$/, /^service\.simba-dickie\.com$/];
const SKIP = /add-to-cart=|\/wp-admin|\/feed\/?$|[?&](orderby|filter_|min_price|max_price|rating_filter)=/;

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function get(url, { redirect = 'manual', tries = 2 } = {}) {
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { redirect, headers: { 'User-Agent': UA, 'Accept': 'text/html,*/*', 'Accept-Language': 'lt,en;q=0.8' }, signal: AbortSignal.timeout(30000) });
      return r;
    } catch (e) {
      if (i === tries - 1) return { status: 'ERR ' + String(e.message || e).slice(0, 80), headers: new Headers(), text: async () => '' };
      await sleep(2000);
    }
  }
}
const locs = t => [...t.matchAll(/<loc>(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?<\/loc>/g)].map(m => m[1]);
const decode = s => s.replace(/&amp;/g, '&').replace(/&#038;/g, '&').replace(/&#0?39;/g, "'").replace(/&quot;/g, '"');
async function pool(items, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: CONC }, async () => { while (i < items.length) { const x = items[i++]; await fn(x); } }));
}

async function check(u) {
  let cur = u; const hops = [];
  for (let h = 0; h < 6; h++) {
    const r = await get(cur);
    const s = r.status;
    const loc = r.headers.get('location');
    if (typeof s === 'number' && s >= 300 && s < 400 && loc) { hops.push(s); cur = new URL(loc, cur).href; continue; }
    return { s, hops, final: cur !== u ? cur : undefined };
  }
  return { s: 'TOO_MANY_REDIRECTS', hops };
}

const t0 = Date.now();
const idx = locs(await (await get(SITE + '/sitemap.xml', { redirect: 'follow' })).text());
const pages = new Set();
for (const sm of idx) locs(await (await get(sm, { redirect: 'follow' })).text()).forEach(u => pages.add(u));
if (!pages.size) { console.error('Sitemap tuščias arba nepasiekiamas'); process.exit(1); }

const pageStatus = {}; const links = new Map(); // nuoroda -> puslapiai (iki 3)
await pool([...pages], async p => {
  const r = await get(p);
  pageStatus[p] = r.status;
  if (r.status !== 200) return;
  const html = (await r.text()).replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<noscript[\s\S]*?<\/noscript>/gi, '');
  for (const m of html.matchAll(/<(?:a\b[^>]*?\shref|img\b[^>]*?\ssrc)\s*=\s*["']([^"']+)["']/gi)) {
    const raw = decode(m[1]);
    if (/^(mailto:|tel:|javascript:|#|data:|sms:|viber:|whatsapp:)/i.test(raw)) continue;
    let u; try { u = new URL(raw, p); } catch { continue; }
    if (!/^https?:$/.test(u.protocol)) continue;
    u.hash = '';
    const k = u.href;
    if (SKIP.test(k)) continue;
    if (!links.has(k)) links.set(k, []);
    const arr = links.get(k); if (arr.length < 3 && !arr.includes(p)) arr.push(p);
  }
});

const known200 = new Set(Object.entries(pageStatus).filter(([, s]) => s === 200).map(([k]) => k));
const toCheck = [...links.keys()].filter(u => !known200.has(u));
const res = {};
await pool(toCheck, async u => { res[u] = await check(u); });

const bad = [], warn = [];
for (const [p, s] of Object.entries(pageStatus)) if (s !== 200) bad.push({ u: p, s, why: 'sitemap puslapis', from: [] });
for (const [u, r] of Object.entries(res)) {
  const internal = new URL(u).host.replace(/^www\./, '') === HOST.replace(/^www\./, '');
  const from = links.get(u);
  if (internal) {
    if (r.s !== 200) bad.push({ u, s: r.s, why: 'vidinė', from });
    else if (r.hops.length) warn.push({ u, s: r.s, why: 'vidinė su peradresavimu → ' + r.final, from });
    continue;
  }
  if (r.s === 200 || r.s === 203 || r.s === 204) { if (r.hops.length && !IGNORE.some(x => x.test(u))) warn.push({ u, s: r.s, why: 'išorinė su peradresavimu → ' + r.final, from }); continue; }
  if (IGNORE.some(x => x.test(u))) continue;
  if (SOFT.has(r.s) || ((r.s === 404 || String(r.s).startsWith('ERR')) && SOFT_HOSTS.some(x => x.test(new URL(u).host)))) warn.push({ u, s: r.s, why: 'išorinė – galimai robotų blokavimas, patikrinti naršyklėje', from });
  else bad.push({ u, s: r.s, why: 'išorinė', from });
}

const sum = [];
sum.push(`# Nuorodų patikra – ${new Date().toISOString().slice(0, 10)}`);
sum.push(`Puslapiai: ${pages.size} · nuorodos ir paveikslėliai: ${links.size} (patikrinta ${toCheck.length}) · ${Math.round((Date.now() - t0) / 1000)} s`);
sum.push(`\n## Neveikia: ${bad.length}`);
for (const b of bad) sum.push(`- \`${b.s}\` ${b.why}: ${b.u}  \n  rasta: ${(b.from || []).join(', ') || '–'}`);
sum.push(`\n## Įspėjimai: ${warn.length}`);
for (const w of warn) sum.push(`- \`${w.s}\` ${w.why}: ${w.u}  \n  rasta: ${(w.from || []).join(', ') || '–'}`);
const md = sum.join('\n');
console.log(md);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, md + '\n');
writeFileSync('nuorodos-ataskaita.json', JSON.stringify({ date: new Date().toISOString(), pages: pages.size, links: links.size, bad, warn }, null, 1));
process.exit(bad.length ? 1 : 0);
