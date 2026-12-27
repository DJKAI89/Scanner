// Shared Upstox quote helpers (browser + Node scripts).

/** Index each quote under "EXCH|SYMBOL" and under its instrument_token (the ISIN key callers ask for). */
export function normalizeQuoteMap(raw = {}) {
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    out[k.replace(/:/g, '|')] = v;
    const tok = typeof v?.instrument_token === 'string' ? v.instrument_token.replace(/:/g, '|') : '';
    if (tok && out[tok] === undefined) out[tok] = v;
  }
  return out;
}

/** Previous close. net_change first: during market hours ohlc.close can equal the last price. */
export function prevClose(q) {
  const ltp = Number(q?.last_price) || 0;
  if (q?.net_change != null && ltp > 0) return ltp - Number(q.net_change);
  return Number(q?.ohlc?.close) || ltp;
}

export function getChgPct(q) {
  const ltp = Number(q?.last_price) || 0;
  const prev = prevClose(q);
  return ltp > 0 && prev > 0 ? (ltp - prev) / prev * 100 : 0;
}
