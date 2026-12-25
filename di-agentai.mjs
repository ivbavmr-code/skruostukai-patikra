// DI agentų failai: ar instrukcija ir katalogas pasiekiami ir ar sutampa su parduotuve.
// Grąžina klaidų sąrašą. Tik skaito. Leidžiama iš po-ikelimo.mjs (po įkėlimo ir kas savaitę) arba: node di-agentai.mjs
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';

export async function diAgentai(SITE, UA) {
  const fails = [];
  const bad = (m) => fails.push(`DI agentai: ${m}`);
  const get = async (u, opt = {}) => {
    const r = await fetch(u, { ...opt, headers: { 'User-Agent': UA, ...opt.headers }, signal: AbortSignal.timeout(30000) });
    return { status: r.status, type: r.headers.get('content-type') || '', buf: Buffer.from(await r.arrayBuffer()) };
  };
  const json = async (path) => {
    const r = await get(SITE + path);
    if (r.status !== 200) { bad(`${path}: HTTP ${r.status}`); return null; }
    try { return JSON.parse(r.buf.toString('utf8')); } catch { bad(`${path}: netinkamas JSON`); return null; }
  };
  try {
    const idx = await json('/.well-known/agent-skills/index.json');
    const cat = await json('/.well-known/ai-catalog.json');
    await json('/.well-known/ard.json');
    const card = await json('/.well-known/mcp/server-card.json');
    const rpc = await get(`${SITE}/wp-json/skrf/v1/mcp`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_store_info', arguments: {} } }),
    });
    const store = rpc.status === 200 ? JSON.parse(rpc.buf.toString('utf8')).result?.structuredContent : null;
    if (!store) bad(`MCP get_store_info: HTTP ${rpc.status}`);
    for (const s of idx?.skills ?? []) {
      const r = await get(s.url);
      const text = r.buf.toString('utf8');
      if (r.status !== 200 || !/^text\/(markdown|plain)/.test(r.type)) { bad(`${s.url}: HTTP ${r.status}, ${r.type}`); continue; }
      if ('sha256:' + createHash('sha256').update(r.buf).digest('hex') !== s.digest) bad(`${s.name}: „digest“ neatitinka teksto (podėlyje senas failas?)`);
      if (store) for (const k of ['parcel_locker_from_eur', 'free_shipping_from_eur']) {
        if (!(store[k] > 0)) bad(`MCP ${k} = ${store[k]}`);
        else if (!text.includes(`from ${store[k].toFixed(2)} EUR`)) bad(`${s.name}: pasenusi kaina ${k}, parduotuvėje ${store[k]}`);
      }
      for (const t of card?.tools ?? []) if (!text.includes('`' + t.name + '`')) bad(`${s.name}: nėra įrankio ${t.name}`);
      const links = [...new Set(text.match(/https:\/\/[^\s)]+/g) ?? [])].map((u) => u.replace(/[.,:]+$/, '')).filter((u) => !/\/mcp$|\?q=/.test(u));
      for (const u of links) { const x = await get(u); if (x.status !== 200) bad(`${s.name}: nuoroda ${u} atsako ${x.status}`); }
    }
    const home = await fetch(SITE + '/', { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
    if (!/rel="ai-catalog"/.test(home.headers.get('link') || '')) bad('pradžios atsakyme nėra „Link“ antraštės su katalogu');
    if (!idx?.skills?.length) bad('instrukcijų rodyklė tuščia');
    if (cat && !cat.entries?.length) bad('katalogas tuščias');
    for (const e of cat?.entries ?? []) { const x = await get(e.url); if (x.status !== 200) bad(`katalogo adresas ${e.url} atsako ${x.status}`); }
  } catch (e) { bad(e.message); }
  if (!fails.length) console.log('DI agentų failai: sutampa su parduotuve.');
  return fails;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const f = await diAgentai((process.env.SKR_SITE || 'https://skruostukai.lt').replace(/\/$/, ''), 'SkruostukaiPatikra/1.0 (+info@skruostukai.lt)');
  if (f.length) { console.error('NEPAVYKO:\n  ' + f.join('\n  ')); process.exitCode = 1; }
}
