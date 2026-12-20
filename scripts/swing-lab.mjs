// Swing Lab runner (GitHub Action). Downloads daily candles from Upstox for a stock universe, runs the
// backtests in src/smart/swingEngine.js and writes swing-lab/results.json to the DATA repo.
// Env: UPSTOX_ACCESS_TOKEN GH_TOKEN GH_USER GH_REPO  (+ optional SWING_UNIVERSE=top500|fo|all<N>, SWING_YEARS=5, SWING_LIMIT=<n> for a quick test)
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { analyze } from '../src/smart/swingRun.js';

const gunzip = promisify(zlib.gunzip);
const { UPSTOX_ACCESS_TOKEN: TOK, GH_TOKEN, GH_USER, GH_REPO } = process.env;
const UNIVERSE = (process.env.SWING_UNIVERSE || 'top500').toLowerCase();
const YEARS = Math.min(10, Math.max(2, parseInt(process.env.SWING_YEARS || '5', 10)));
const LIMIT = parseInt(process.env.SWING_LIMIT || '0', 10);
if (!TOK || (!process.env.DRY && (!GH_TOKEN || !GH_USER || !GH_REPO))) { console.error('Missing env: UPSTOX_ACCESS_TOKEN GH_TOKEN GH_USER GH_REPO'); process.exit(1); }

const UP = { Authorization: `Bearer ${TOK}`, Accept: 'application/json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ymd = (d) => d.toISOString().slice(0, 10);

async function upGet(url, tries = 5) {
  for (let a = 0; a < tries; a++) {
    const r = await fetch(url, { headers: UP });
    if (r.status === 401) throw new Error('Upstox token expired — refresh the UPSTOX_ACCESS_TOKEN secret');
    if (r.status === 429 || r.status >= 500) { await sleep(800 * (a + 1) ** 2); continue; }
    if (!r.ok) throw new Error(`Upstox ${r.status} for ${url.slice(0, 90)}`);
    return r.json();
  }
  throw new Error('Upstox kept failing: ' + url.slice(0, 90));
}

async function instruments() {
  const r = await fetch('https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz');
  if (!r.ok) throw new Error('Could not download the NSE instrument list (' + r.status + ')');
  return JSON.parse((await gunzip(Buffer.from(await r.arrayBuffer()))).toString('utf8'));
}

async function pickUniverse() {
  const all = await instruments();
  const eq = all.filter((x) => x.segment === 'NSE_EQ' && x.instrument_type === 'EQ' && /^INE/.test(x.isin || x.instrument_key.split('|')[1] || '') && !/ETF|BEES/i.test(x.name || ''));
  const bySym = new Map(eq.map((x) => [x.trading_symbol, x]));
  if (UNIVERSE === 'fo') {
    const fo = new Set(all.filter((x) => x.segment === 'NSE_FO' && /FUT/.test(x.instrument_type || '')).map((x) => x.underlying_symbol));
    return [...fo].map((s) => bySym.get(s)).filter(Boolean);
  }
  const want = UNIVERSE.startsWith('all') ? parseInt(UNIVERSE.slice(3), 10) || 800 : 500;
  const turnover = [];
  for (let i = 0; i < eq.length; i += 200) {
    const batch = eq.slice(i, i + 200);
    try {
      const j = await upGet('https://api.upstox.com/v2/market-quote/quotes?instrument_key=' + encodeURIComponent(batch.map((x) => x.instrument_key).join(',')));
      for (const v of Object.values(j.data || {})) { const x = batch.find((b) => b.instrument_key === v.instrument_token); if (x && v.last_price > 0) turnover.push([x, v.last_price * (v.volume || 0)]); }
    } catch (e) { if (/expired/.test(e.message)) throw e; console.warn('quote batch failed', e.message); }
    await sleep(250);
  }
  return turnover.sort((a, b) => b[1] - a[1]).slice(0, want).map((x) => x[0]);
}

async function candles(key, from, to) {
  const j = await upGet(`https://api.upstox.com/v3/historical-candle/${encodeURIComponent(key)}/days/1/${to}/${from}`);
  return (j.data?.candles || []).map((c) => ({ date: String(c[0]).slice(0, 10), o: +c[1], h: +c[2], l: +c[3], c: +c[4], v: +c[5] || 0 }));
}

async function ghPut(path, obj) {
  const url = `https://api.github.com/repos/${GH_USER}/${GH_REPO}/contents/${path}`;
  const H = { Authorization: `Bearer ${GH_TOKEN}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  for (let a = 0; a < 3; a++) {
    const g = await fetch(url, { headers: H });
    const sha = g.ok ? (await g.json()).sha : undefined;
    const r = await fetch(url, { method: 'PUT', headers: { ...H, 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'Swing Lab results ' + new Date().toISOString().slice(0, 10), content: Buffer.from(JSON.stringify(obj)).toString('base64'), sha }) });
    if (r.ok) return; if (r.status !== 409 && r.status !== 422) throw new Error('GitHub write failed ' + r.status + ' ' + (await r.text()).slice(0, 200));
    await sleep(1500);
  }
  throw new Error('GitHub write kept conflicting');
}

const t0 = Date.now();
const to = ymd(new Date()), from = ymd(new Date(Date.now() - (YEARS * 365 + 30) * 86400e3));
let uni = await pickUniverse();
if (LIMIT) uni = uni.slice(0, LIMIT);
console.log(`Universe ${UNIVERSE}: ${uni.length} stocks, ${from} → ${to}`);
const nifty = await candles('NSE_INDEX|Nifty 50', from, to);
console.log('Nifty bars', nifty.length);

const frames = {}, names = {}; let done = 0, fail = 0;
let next = 0;
await Promise.all(Array.from({ length: 4 }, async () => {
  while (next < uni.length) {
    const x = uni[next++];
    try { frames[x.trading_symbol] = await candles(x.instrument_key, from, to); names[x.trading_symbol] = x.name; }
    catch (e) { if (/expired/.test(e.message)) throw e; fail++; console.warn('skip', x.trading_symbol, e.message); }
    if (++done % 50 === 0) console.log(`  candles ${done}/${uni.length}`);
    await sleep(60);
  }
}));
console.log(`Candles done: ${Object.keys(frames).length} ok, ${fail} failed, ${Math.round((Date.now() - t0) / 1000)}s`);

const out = analyze({ frames, niftyRows: nifty, names, universeLabel: UNIVERSE === 'fo' ? 'F&O stocks' : `Top ${uni.length} NSE stocks by turnover (today's list)` });
console.log(`Analysed: ${out.stocks} stocks, ${out.trades} trades, ${out.working} working strategy/exit pairs, ${Math.round((Date.now() - t0) / 1000)}s`);
if (process.env.DRY) { console.log(JSON.stringify(out.system.metrics)); process.exit(0); }
await ghPut('swing-lab/results.json', out);
console.log('Saved swing-lab/results.json');
