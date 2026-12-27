// ── Shared candle loader for the Smart pages (read-only use of the existing api.js) ──
import { fetchCandlesV3, fetchQ, apiGet, withRetry } from '../services/api';
import { prevFromQuote, sessionStarted } from './live.js';
import { toBars, istDay } from './smc.js';

export const TFS = {
  '1m':  { label: '1m',  unit: 'minutes', n: 1,  days: 5,   intra: true },
  '5m':  { label: '5m',  unit: 'minutes', n: 5,  days: 20,  intra: true },
  '15m': { label: '15m', unit: 'minutes', n: 15, days: 30,  intra: true },
  '1H':  { label: '1H',  unit: 'hours',   n: 1,  days: 90,  intra: true },
  D:     { label: 'D',   unit: 'days',    n: 1,  days: 420, intra: false },
};

// Today's candles (V3 intraday). Same endpoint as the app's fetchIntradayV3, but with a correct IST clock check and
// 400 ("no data yet", e.g. a holiday) treated as empty instead of an error.
async function fetchIntraday(key, unit, n, token, onExp) {
  if (!sessionStarted()) return [];
  try {
    const d = await withRetry(() => apiGet('/v3/historical-candle/intraday/' + encodeURIComponent(key) + '/' + unit + '/' + n, token, onExp), 'intraday:' + unit + n);
    return d?.data?.candles || [];
  } catch (e) {
    if (e.message?.startsWith('HTTP 400')) return [];
    throw e;
  }
}

const cache = new Map(); // key|tf -> { at, bars }
const ymd = (d) => d.toISOString().slice(0, 10);

function merge(a, b) {
  const m = new Map();
  for (const x of a) m.set(x.t, x);
  for (const x of b) m.set(x.t, x);
  return [...m.values()].sort((p, q) => p.t - q.t);
}

// Ascending bars for an instrument key at a timeframe (history + today's session when open).
export async function loadBars(key, tf, token, onExp, { ttl, days } = {}) {
  const cfg = { ...(TFS[tf] || TFS.D), ...(days ? { days } : {}) };
  const ck = key + '|' + tf + (days ? '|' + days : '');
  const maxAge = ttl ?? (cfg.intra ? 45e3 : 6 * 3600e3);
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.at < maxAge) return hit.bars;
  const to = new Date(), from = new Date(Date.now() - cfg.days * 86400e3);
  let hist = [];
  try { hist = toBars(await fetchCandlesV3(key, cfg.unit, cfg.n, ymd(from), ymd(to), token, onExp)); }
  catch (e) { if (e.message === 'TOKEN_EXPIRED') throw e; }
  let today = [], intraErr = '';
  if (cfg.intra) {
    try { today = toBars(await fetchIntraday(key, cfg.unit, cfg.n, token, onExp)); }
    catch (e) { if (e.message === 'TOKEN_EXPIRED') throw e; intraErr = e.message; }
  }
  const bars = merge(hist, today);
  bars.intraErr = intraErr;
  cache.delete(ck);
  cache.set(ck, { at: Date.now(), bars });
  if (cache.size > 300) cache.delete(cache.keys().next().value); // bounded
  return bars;
}

// Only the bars of the latest trading day in a frame.
export function lastSession(bars) {
  if (!bars.length) return [];
  const d = istDay(bars[bars.length - 1].t);
  return bars.filter((b) => istDay(b.t) === d);
}
export const prevDayClose = (bars) => {
  if (!bars.length) return 0;
  const d = istDay(bars[bars.length - 1].t);
  for (let i = bars.length - 1; i >= 0; i--) if (istDay(bars[i].t) < d) return bars[i].c;
  return bars[0].o;
};

// Run async jobs with a small concurrency, reporting progress (the api layer already throttles).
export async function pool(items, worker, { concurrency = 3, onProgress, isCancelled } = {}) {
  let i = 0, done = 0;
  const run = async () => {
    while (i < items.length) {
      if (isCancelled?.()) return;
      const it = items[i++];
      try { await worker(it); } catch (e) { if (e.message === 'TOKEN_EXPIRED') return; }
      done++; onProgress?.(done, items.length);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, run));
}

// Recent 5-minute bars (a few days, enough to find the last session and its previous close).
export const loadSession5 = (key, token, onExp, ttl) => loadBars(key, '5m', token, onExp, { days: 6, ttl });

// Batched REST quotes: key -> { ltp, prev, volume }. prev comes from net_change (see live.js).
export async function loadQuotes(keys, token, onExp) {
  const out = {};
  const uniq = [...new Set(keys)];
  for (let i = 0; i < uniq.length; i += 50) {
    const batch = uniq.slice(i, i + 50);
    const raw = await fetchQ(batch.join(','), token, onExp);
    for (const k of batch) {
      const v = raw[k] || raw[k.replace('|', ':')];
      const ltp = Number(v?.last_price) || 0;
      if (ltp > 0) out[k] = { ltp, prev: prevFromQuote(v), volume: Number(v?.volume) || 0 };
    }
  }
  return out;
}
