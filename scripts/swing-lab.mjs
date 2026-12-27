// Swing Lab runner (GitHub Action). Downloads daily candles from Upstox for a stock universe, runs the
// backtests in src/smart/swingEngine.js and writes swing-lab/results.json to the DATA repo.
// Env: UPSTOX_ACCESS_TOKEN GH_TOKEN GH_USER GH_REPO  (+ optional SWING_UNIVERSE=top500|fo|all<N>, SWING_YEARS=5, SWING_LIMIT=<n> for a quick test)
import zlib from 'node:zlib';
import { promisify } from 'node:util';
import { analyze } from '../src/smart/swingRun.js';

const gunzip = promisify(zlib.gunzip);
const { GH_TOKEN, GH_USER, GH_REPO } = process.env;
// Tolerate a pasted secret with spaces, a trailing newline, quotes or a "Bearer " prefix.
const TOK = String(process.env.UPSTOX_ACCESS_TOKEN || '').trim().replace(/^Bearer\s+/i, '').replace(/^["']+|["']+$/g, '').trim();
const UNIVERSE = (process.env.SWING_UNIVERSE || 'top500').toLowerCase();
const YEARS = Math.min(10, Math.max(2, parseInt(process.env.SWING_YEARS || '5', 10)));
const LIMIT = parseInt(process.env.SWING_LIMIT || '0', 10);
if (!TOK || (!process.env.DRY && (!GH_TOKEN || !GH_USER || !GH_REPO))) { console.error('Missing env: UPSTOX_ACCESS_TOKEN GH_TOKEN GH_USER GH_REPO'); process.exit(1); }

const UP = { Authorization: `Bearer ${TOK}`, Accept: 'application/json' };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ymd = (d) => d.toISOString().slice(0, 10);

// Global pacing: every request waits for its slot, so parallel workers never burst past Upstox's rate limit.
let GAP = 220, nextSlot = 0;
async function pace() { const now = Date.now(), at = Math.max(now, nextSlot); nextSlot = at + GAP; if (at > now) await sleep(at - now); }

// Never guess: every failure carries Upstox's own reply (status + error code/message), minus the token.
async function upGet(url, tries = 7) {
  for (let a = 0; a < tries; a++) {
    await pace();
    const r = await fetch(url, { headers: UP });
    if (r.status === 429 || r.status >= 500) {
      const ra = parseFloat(r.headers.get('retry-after') || '');
      const wait = Number.isFinite(ra) ? ra * 1000 : Math.min(30000, 1000 * 2 ** a);
      nextSlot = Math.max(nextSlot, Date.now() + wait);   // pause every worker, not just this one
      continue;
    }
    if (!r.ok) {
      const body = (await r.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 220);
      const err = new Error(`Upstox ${r.status} for ${url.replace(/instrument_key=[^&]{40,}/, 'instrument_key=…').slice(0, 110)} → ${body}`);
      err.status = r.status; err.body = body; throw err;
    }
    return r.json();
  }
  throw new Error('Upstox kept failing (429/5xx): ' + url.slice(0, 90));
}
const isTokenError = (e) => e.status === 401 && /UDAPI100050|invalid token|token/i.test(e.body || '');

// Facts about the token that are safe to print (length, shape, issue/expiry time) — never the token itself.
const ist = (d) => d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }) + ' IST';
function describeToken(t) {
  const parts = t.split('.'), out = { len: t.length, jwt: parts.length === 3 };
  if (out.jwt) {
    try {
      const p = JSON.parse(Buffer.from(parts[1].replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8'));
      if (p.exp) out.exp = new Date(p.exp * 1000);
      if (p.iat) out.iat = new Date(p.iat * 1000);
    } catch { /* not decodable */ }
  }
  return out;
}

// One-key request, the same call shape the other workflows use, so a bad token shows up here with its real reason.
async function checkToken() {
  const d = describeToken(TOK), repo = process.env.GITHUB_REPOSITORY || 'this repo';
  console.log(`Secret UPSTOX_ACCESS_TOKEN read from ${repo}: ${d.len} chars, ${d.jwt ? 'JWT shape ok' : 'NOT a JWT (wrong value pasted?)'}` +
    (d.iat ? `, issued ${ist(d.iat)}` : '') + (d.exp ? `, expires ${ist(d.exp)}` : '') + `, now ${ist(new Date())}`);
  try {
    const j = await upGet('https://api.upstox.com/v2/market-quote/quotes?instrument_key=' + encodeURIComponent('NSE_INDEX|Nifty 50'));
    const q = Object.values(j.data || {})[0];
    console.log(`Token OK — Nifty ${q?.last_price ?? '?'}`);
  } catch (e) {
    if (!isTokenError(e)) throw e;
    const why = d.exp && d.exp < new Date() ? `It expired at ${ist(d.exp)}.` : d.exp ? `It is not past its expiry (${ist(d.exp)}), so it may be a different or revoked token.` : 'Its expiry could not be read.';
    throw new Error(`Upstox rejected the UPSTOX_ACCESS_TOKEN secret stored in ${repo}. ${why} Open ${repo} → Settings → Secrets and variables → Actions → UPSTOX_ACCESS_TOKEN → update it with today's token (raw token, no "Bearer"). The app only copies the token there when GitHub is set up in Settings, your GitHub token has "Secrets: write", and Settings points at ${repo}.`);
  }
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
  for (let i = 0; i < eq.length; i += 50) {          // 50 per request, like the app
    const batch = eq.slice(i, i + 50);
    try {
      const j = await upGet('https://api.upstox.com/v2/market-quote/quotes?instrument_key=' + encodeURIComponent(batch.map((x) => x.instrument_key).join(',')));
      for (const v of Object.values(j.data || {})) { const x = batch.find((b) => b.instrument_key === v.instrument_token); if (x && v.last_price > 0) turnover.push([x, v.last_price * (v.volume || 0)]); }
    } catch (e) { if (isTokenError(e)) throw e; console.warn('quote batch failed:', e.message); }
    await sleep(100);
  }
  return turnover.sort((a, b) => b[1] - a[1]).slice(0, want).map((x) => x[0]);
}

// Today's daily candle is unfinished until the market closes: drop it before ~15:45 IST so no signal uses a half-day bar.
const istNow = new Date(Date.now() + 19800e3), TODAY_IST = istNow.toISOString().slice(0, 10);
const DAY_FINAL = istNow.getUTCHours() * 60 + istNow.getUTCMinutes() >= 15 * 60 + 45 || [0, 6].includes(istNow.getUTCDay());
async function candles(key, from, to) {
  const j = await upGet(`https://api.upstox.com/v3/historical-candle/${encodeURIComponent(key)}/days/1/${to}/${from}`);
  return (j.data?.candles || []).map((c) => ({ date: String(c[0]).slice(0, 10), o: +c[1], h: +c[2], l: +c[3], c: +c[4], v: +c[5] || 0 }))
    .filter((r) => DAY_FINAL || r.date !== TODAY_IST);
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
await checkToken();
const to = ymd(new Date()), from = ymd(new Date(Date.now() - (YEARS * 365 + 30) * 86400e3));
let uni = await pickUniverse();
if (LIMIT) uni = uni.slice(0, LIMIT);
console.log(`Universe ${UNIVERSE}: ${uni.length} stocks, ${from} → ${to}`);
const nifty = await candles('NSE_INDEX|Nifty 50', from, to);
console.log('Nifty bars', nifty.length);

const frames = {}, names = {}; let done = 0;
const failed = [];
let next = 0;
const fetchOne = async (x) => { frames[x.trading_symbol] = await candles(x.instrument_key, from, to); names[x.trading_symbol] = x.name; };
await Promise.all(Array.from({ length: 3 }, async () => {
  while (next < uni.length) {
    const x = uni[next++];
    try { await fetchOne(x); }
    catch (e) { if (isTokenError(e)) throw e; failed.push(x); if (failed.length <= 5) console.warn('retry later:', x.trading_symbol, e.message.slice(0, 120)); }
    if (++done % 50 === 0) console.log(`  candles ${done}/${uni.length}`);
  }
}));
if (failed.length) {                         // second pass, slower, one at a time
  console.log(`Retrying ${failed.length} stocks slowly…`); GAP = 700; let still = 0;
  for (const x of failed) { try { await fetchOne(x); } catch (e) { if (isTokenError(e)) throw e; still++; } }
  console.log(`Second pass: ${failed.length - still} recovered, ${still} still failing`);
}
const fail = uni.length - Object.keys(frames).length;
console.log(`Candles done: ${Object.keys(frames).length} ok, ${fail} failed, ${Math.round((Date.now() - t0) / 1000)}s`);
if (Object.keys(frames).length < 30) throw new Error('Too few stocks downloaded (' + Object.keys(frames).length + ') — see the "skip" lines above for Upstox\'s reason');

const out = analyze({ frames, niftyRows: nifty, names, universeLabel: UNIVERSE === 'fo' ? 'F&O stocks' : `Top ${uni.length} NSE stocks by turnover (today's list)` });
console.log(`Analysed: ${out.stocks} stocks, ${out.trades} trades, ${out.working} working strategy/exit pairs, ${Math.round((Date.now() - t0) / 1000)}s`);
if (process.env.DRY) { console.log(JSON.stringify(out.system.metrics)); process.exit(0); }
await ghPut('swing-lab/results.json', { schema: 1, ...out });
console.log('Saved swing-lab/results.json');
