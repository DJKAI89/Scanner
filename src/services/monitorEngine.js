// The one browser-side way to resolve an open signal (global monitor and "check outcomes").
import { apiGet, withRetry } from './api';
import { evaluateSignalExit, tradingDaysBetween } from './tradeManagement';
import { replayCandles, replayWindow, sortCandles } from './replay.js';

const cache = new Map(); // key|window -> { bucket, rows }

async function fetchCandles5m(key, from, to, today, token, onExp) {
  const ck = `${key}|${from}|${to}`;
  const bucket = Math.floor(Date.now() / 300000);
  const hit = cache.get(ck);
  if (hit?.bucket === bucket) return hit.rows;
  const enc = encodeURIComponent(key);
  const urls = [];
  if (from !== to) urls.push(`/v3/historical-candle/${enc}/minutes/5/${to}/${from}`);
  if (to >= today) urls.push(`/v3/historical-candle/intraday/${enc}/minutes/5`);
  let rows = [];
  for (const url of urls) {
    try { rows = rows.concat((await withRetry(() => apiGet(url, token, onExp), 'monitor'))?.data?.candles || []); }
    catch (e) { if (e.message === 'TOKEN_EXPIRED') throw e; }
  }
  const sorted = sortCandles(rows);
  if (cache.size >= 300) cache.clear();
  cache.set(ck, { bucket, rows: sorted });
  return sorted;
}

/** Returns the signal unchanged, updated (still OPEN) or closed. */
export async function resolveOpenSignal(s, { ltp, today, now, cfg, token, onTokenExpired }) {
  const key = s.instrKey || s.key;
  const expired = s.type === 'OPTION' && s.expiry && today > s.expiry;
  let state = s;
  if (key && !expired) {
    const { from, to } = replayWindow(s, today);
    const rp = replayCandles(s, await fetchCandles5m(key, from, to, today, token, onTokenExpired));
    state = rp.state;
    if (rp.closed) return state;
    // Too old for today's price: the server monitor closes it from its own window.
    const age = s.type === 'OPTION' ? (Date.parse(today) - Date.parse(s.date)) / 86400000 : tradingDaysBetween(s.date, today);
    if (age > (s.holdDays || 3) + 2) return state;
  }
  if (!ltp && !expired) return state;
  const r = evaluateSignalExit(state, ltp ?? s.entry, today, now, { ...cfg, noQuote: !ltp });
  return r ? { ...state, ...r } : state;
}
