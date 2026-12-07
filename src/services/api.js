import { THROTTLE_MS } from '../constants/config.js';
import { sleep } from '../utils/marketTime.js';
import { localIsOpen } from '../utils/marketTime.js';

// ── Per-proxy cooldown registry ──
const _proxyCooldown = { corsproxy: 0 };
const PROXY_COOLDOWN_MS = 45000;
let _lastCallTs = 0;

export function normalizeAccessToken(raw) {
  let v = String(raw || '').trim();
  if (!v) return '';

  try {
    const parsed = JSON.parse(v);
    v = String(parsed.access_token || parsed.token || v).trim();
  } catch (e) { /* plain token */ }

  const tokenMatch = v.match(/access_token["'\s:=]+([A-Za-z0-9._~+/=-]+)/i);
  if (tokenMatch) v = tokenMatch[1];

  return v
    .replace(/^Authorization:\s*/i, '')
    .replace(/^Bearer\s+/i, '')
    .replace(/^["']|["']$/g, '')
    .replace(/\s+/g, '')
    .trim();
}

export function getStoredAccessToken() {
  try {
    return normalizeAccessToken(localStorage.getItem('scanner_token') || '');
  } catch (e) {
    return '';
  }
}

export function resolveAccessToken(token) {
  return normalizeAccessToken(token) || getStoredAccessToken();
}

function _proxyAvailable(name) {
  return !_proxyCooldown[name] || Date.now() > _proxyCooldown[name];
}
function _proxySetCooldown(name, ms = PROXY_COOLDOWN_MS) {
  _proxyCooldown[name] = Date.now() + ms;
}

async function throttle() {
  const now = Date.now(), gap = now - _lastCallTs;
  if (gap < THROTTLE_MS) await sleep(THROTTLE_MS - gap);
  _lastCallTs = Date.now();
}

function _parseUpstoxResponse(txt) {
  let d = JSON.parse(txt);
  if (d && typeof d.contents === 'string') {
    try { d = JSON.parse(d.contents); } catch (e) { /* ignore */ }
  }
  return d;
}

export async function withRetry(fn, label = '', retries = 3) {
  for (let attempt = 1; attempt <= retries; attempt++) {
    try {
      await throttle();
      return await fn();
    } catch (e) {
      if (e.message === 'TOKEN_EXPIRED') throw e;
      if (e.message?.startsWith('HTTP 4')) throw e;
      if (attempt === retries) throw e;
      const wait = attempt * 1500 + Math.random() * 500;
      await sleep(wait);
    }
  }
}

// ── Core API GET with proxy rotation ──
export async function apiGet(url, token, onTokenExpired) {
  const full = 'https://api.upstox.com' + url;
  const hdrs = { Authorization: 'Bearer ' + resolveAccessToken(token), Accept: 'application/json' };

  const buildProxies = () => {
    const list = [];
    list.push({ n: 'direct', f: () => fetch(full, { headers: hdrs }) });
    if (_proxyAvailable('corsproxy'))
      list.push({ n: 'corsproxy', f: () => fetch('https://corsproxy.io/?' + encodeURIComponent(full), { headers: hdrs }) });
    if (list.length === 1)
      list.push({ n: 'corsproxy', f: () => fetch('https://corsproxy.io/?' + encodeURIComponent(full), { headers: hdrs }), forced: true });
    return list;
  };

  for (const p of buildProxies()) {
    try {
      const res = await p.f();
      if (res.status === 401) {
        if (onTokenExpired) onTokenExpired();
        throw new Error('TOKEN_EXPIRED');
      }
      if (res.status === 429) {
        if (!p.forced) _proxySetCooldown(p.n);
        await sleep(800 + Math.random() * 400);
        continue;
      }
      if (res.status === 503 || res.status === 502) continue;
      if (res.status === 400) throw new Error('HTTP 400 (data not available yet)');
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const txt = await res.text();
      return _parseUpstoxResponse(txt);
    } catch (e) {
      if (e.message === 'TOKEN_EXPIRED') throw e;
      if (e.message?.startsWith('HTTP 4')) throw e;
    }
  }
  throw new Error('API failed for: ' + url.slice(0, 60));
}

// ── Normalized quote fetch ──
export async function fetchQ(keys, token, onTokenExpired) {
  const cleaned = [...new Set(
    String(keys || '').split(',').map((k) => k.trim()).filter(Boolean)
  )].join(',');
  if (!cleaned) return {};
  const d = await withRetry(
    () => apiGet('/v2/market-quote/quotes?instrument_key=' + encodeURIComponent(cleaned), token, onTokenExpired),
    'fetchQ'
  );
  const raw = d?.data || {};
  const out = {};
  for (const [k, v] of Object.entries(raw)) {
    out[k.replace(/:/g, '|')] = v;
    // Upstox keys equity quotes by "EXCHANGE:SYMBOL" (NSE_EQ:RELIANCE), but
    // stocks.json carries ISIN-based instrument keys (NSE_EQ|INE002A01018) — so a
    // lookup by the key the caller actually requested missed, silently dropping
    // the stock (e.g. from the F&O options universe, which ranks by REST volume).
    // Index keys happened to match because they're name-based. Also index each
    // quote by the instrument_token it carries so lookups by the requested key
    // always resolve; a no-op where the two already agree.
    const tok = typeof v?.instrument_token === 'string' ? v.instrument_token.replace(/:/g, '|') : '';
    if (tok && out[tok] === undefined) out[tok] = v;
  }
  return out;
}

// ── Historical candles ──
export async function fetchCandles(key, from, to, interval = 'day', token, onTokenExpired) {
  const d = await withRetry(
    () => apiGet(
      '/v2/historical-candle/' + encodeURIComponent(key) + '/' + interval + '/' + to + '/' + from,
      token, onTokenExpired
    ),
    'candle:' + interval
  );
  return d?.data?.candles || [];
}

// ── Intraday candles ──
export async function fetchIntraday(key, interval = '30minute', token, onTokenExpired) {
  if (!localIsOpen()) return [];
  const d = await withRetry(
    () => apiGet('/v2/historical-candle/intraday/' + encodeURIComponent(key) + '/' + interval, token, onTokenExpired),
    'intraday:' + interval
  );
  return d?.data?.candles || [];
}

// -- V3 candles: any unit/interval (minutes 1-300, hours 1-5, days, weeks, months) --
// Limits per Upstox docs: minutes 1-15 -> max 1 month per request, >15 min and hours -> 1
// quarter, days -> 1 decade, weeks/months unlimited. Minute/hour history starts Jan 2022.
// Path order is .../:unit/:interval/:to_date/:from_date (note: to before from).
export async function fetchCandlesV3(key, unit, interval, from, to, token, onTokenExpired) {
  const d = await withRetry(
    () => apiGet(
      '/v3/historical-candle/' + encodeURIComponent(key) + '/' + unit + '/' + interval + '/' + to + '/' + from,
      token, onTokenExpired
    ),
    'candleV3:' + unit + interval
  );
  return d?.data?.candles || [];
}

// Today's candles for any unit/interval (V3 intraday). Returns [] when the market is closed.
export async function fetchIntradayV3(key, unit, interval, token, onTokenExpired) {
  if (!localIsOpen()) return [];
  const d = await withRetry(
    () => apiGet(
      '/v3/historical-candle/intraday/' + encodeURIComponent(key) + '/' + unit + '/' + interval,
      token, onTokenExpired
    ),
    'intradayV3:' + unit + interval
  );
  return d?.data?.candles || [];
}

// ── Live option greeks (delta/theta/gamma/vega/iv/oi) — WS 'full' mode
// technically carries these but Upstox hasn't published the proto field
// numbers for optionGreeks, so we poll this REST endpoint instead of
// guessing binary offsets. Keyed by instrument_key for easy merging.
export async function fetchOptionGreeks(keys, token, onTokenExpired) {
  const cleaned = [...new Set(
    (Array.isArray(keys) ? keys : String(keys || '').split(',')).map((k) => k.trim()).filter(Boolean)
  )].join(',');
  if (!cleaned) return {};
  const d = await withRetry(
    () => apiGet('/v3/market-quote/option-greek?instrument_key=' + encodeURIComponent(cleaned), token, onTokenExpired),
    'fetchOptionGreeks'
  );
  const raw = d?.data || {};
  const out = {};
  for (const v of Object.values(raw)) {
    const key = (v?.instrument_token || '').replace(/:/g, '|');
    if (key) out[key] = { iv: v.iv ?? 0, delta: v.delta ?? 0, theta: v.theta ?? 0, gamma: v.gamma ?? 0, vega: v.vega ?? 0, oi: v.oi ?? 0 };
  }
  return out;
}

// ── Live FII/DII activity (replaces manually-updated fii-dii/latest.json
// GitHub file). Normalizes into the exact shape interpretFIIDII/applyFIIBias
// already expect: { fii_net, dii_net, fii_idx_fut_long, fii_idx_fut_short, fetched_at }
function _num(v) { return typeof v === 'number' ? v : parseFloat(v) || 0; }

async function _fetchInstitutionalActivity(kind, dataType, token, onTokenExpired) {
  const d = await withRetry(
    () => apiGet(`/v2/market/${kind}?data_type=${encodeURIComponent(dataType)}&interval=1D`, token, onTokenExpired),
    `fetch${kind}`
  );
  return d?.data?.[dataType] || [];
}

// Picks the truly most-recent row by timestamp — does NOT assume the API
// returns rows in any particular order (a prior version assumed oldest-first
// and could silently show stale data if Upstox returns newest-first instead).
function _latestRow(rows) {
  if (!rows?.length) return {};
  return rows.reduce((latest, r) => {
    const t = Number(r?.time_stamp) || 0;
    const bestT = Number(latest?.time_stamp) || 0;
    return t >= bestT ? r : latest;
  }, rows[0]);
}

export async function fetchFIIDIIData(token, onTokenExpired) {
  // DII is confirmed CASH-segment only (Upstox rejects any other data_type
  // for /v2/market/dii). FII DOES support NSE_FO|INDEX_FUTURES for real
  // long/short positioning — fetch both segments for FII.
  const [fiiCashRows, fiiIdxFutRows, diiRows] = await Promise.all([
    _fetchInstitutionalActivity('fii', 'NSE_EQ|CASH', token, onTokenExpired),
    _fetchInstitutionalActivity('fii', 'NSE_FO|INDEX_FUTURES', token, onTokenExpired).catch(() => []),
    _fetchInstitutionalActivity('dii', 'NSE_EQ|CASH', token, onTokenExpired).catch(() => []),
  ]);
  if (!fiiCashRows.length && !diiRows.length) return null;

  const netOf = (row) => _num(row.buy_value ?? row.buy_amount ?? row.buyValue) - _num(row.sell_value ?? row.sell_amount ?? row.sellValue);

  const fiiLatest = _latestRow(fiiCashRows);
  const diiLatest = _latestRow(diiRows);
  const fiiIdxFutLatest = _latestRow(fiiIdxFutRows);

  return {
    fii_net: +netOf(fiiLatest).toFixed(2),
    dii_net: +netOf(diiLatest).toFixed(2),
    fii_idx_fut_long: _num(fiiIdxFutLatest.total_long_contracts),
    fii_idx_fut_short: _num(fiiIdxFutLatest.total_short_contracts),
    fetched_at: new Date().toISOString(),
    _fiiTimestamp: fiiLatest?.time_stamp || null,
    _diiTimestamp: diiLatest?.time_stamp || null,
    source: 'upstox',
  };
}

// ── Options chain ──
export async function fetchOptions(instrKey, expiry, token, onTokenExpired) {
  const d = await withRetry(
    () => apiGet(
      '/v2/option/chain?instrument_key=' + encodeURIComponent(instrKey) + '&expiry_date=' + expiry,
      token, onTokenExpired
    ),
    'options'
  );
  return d?.data || [];
}

export async function fetchOptionContracts(instrKey, token, onTokenExpired) {
  const d = await withRetry(
    () => apiGet('/v2/option/contract?instrument_key=' + encodeURIComponent(instrKey), token, onTokenExpired),
    'option-contracts'
  );
  return d?.data || [];
}

// ── Portfolio: positions & holdings ──
export async function fetchPortfolio(token, onTokenExpired) {
  const [posRes, holdRes] = await Promise.allSettled([
    withRetry(() => apiGet('/v2/portfolio/short-term-positions', token, onTokenExpired), 'positions'),
    withRetry(() => apiGet('/v2/portfolio/long-term-holdings', token, onTokenExpired), 'holdings'),
  ]);

  // Surface errors — if both fail, throw so the pane shows a visible error banner
  if (posRes.status === 'rejected' && holdRes.status === 'rejected') {
    throw new Error(
      `Portfolio API failed — positions: ${posRes.reason?.message || posRes.reason}; ` +
      `holdings: ${holdRes.reason?.message || holdRes.reason}`
    );
  }

  const positions = posRes.status === 'fulfilled' ? (posRes.value?.data ?? []) : [];
  const holdings  = holdRes.status === 'fulfilled' ? (holdRes.value?.data ?? []) : [];

  // Warn in console if one of the two calls failed
  if (posRes.status === 'rejected')
    console.warn('[SCANNER] fetchPortfolio positions failed:', posRes.reason?.message || posRes.reason);
  if (holdRes.status === 'rejected')
    console.warn('[SCANNER] fetchPortfolio holdings failed:', holdRes.reason?.message || holdRes.reason);

  return { positions, holdings };
}

// ── User profile ──
export async function fetchUserProfile(token, onTokenExpired) {
  const d = await withRetry(() => apiGet('/v2/user/profile', token, onTokenExpired), 'profile');
  return d?.data || null;
}

// ── Market status ──
/** NSE market holidays (YYYY-MM-DD) from Upstox — used so the stock time stop skips them. */
export async function fetchMarketHolidays(token) {
  const url = 'https://api.upstox.com/v2/market/holidays';
  const hdrs = { Authorization: 'Bearer ' + resolveAccessToken(token), Accept: 'application/json' };
  for (const fetchUrl of [url, 'https://corsproxy.io/?' + encodeURIComponent(url)]) {
    try {
      const res = await fetch(fetchUrl, { headers: hdrs });
      if (!res.ok) continue;
      let d = JSON.parse(await res.text());
      if (d.contents) d = JSON.parse(d.contents);
      if (!Array.isArray(d?.data)) continue;
      return d.data
        .filter((h) => !h.closed_exchanges?.length || h.closed_exchanges.includes('NSE') || (h.open_exchanges || []).every((e) => e.exchange !== 'NSE'))
        .map((h) => h.date);
    } catch (_) { /* try next */ }
  }
  return null;
}

export async function fetchMarketStatus(token) {
  try {
    const url = 'https://api.upstox.com/v2/market/status/NSE';
    const hdrs = { Authorization: 'Bearer ' + resolveAccessToken(token), Accept: 'application/json' };
    for (const fetchUrl of [url, 'https://corsproxy.io/?' + encodeURIComponent(url)]) {
      try {
        const res = await fetch(fetchUrl, { headers: hdrs });
        if (!res.ok) continue;
        const txt = await res.text();
        let d = JSON.parse(txt);
        if (d.contents) d = JSON.parse(d.contents);
        const data = d?.data;
        if (!data) continue;
        const status   = (data.status || '').toLowerCase();
        const exStatus = (data.exchange_status || '').toLowerCase();
        const open = status === 'open' || status === 'normal_open' ||
                     status === 'market_open' || exStatus === 'market_open';
        return { open, status, exStatus };
      } catch (e) { /* try next */ }
    }
  } catch (e) { /* fallback */ }
  return null;
}

// ── Fundamentals (Upstox /v2/fundamentals/:isin/<endpoint>) ──
// endpoint: profile | key-ratios | share-holdings | income-statement | balance-sheet | cash-flow | ...
export async function fetchFundamental(isin, endpoint, token, onTokenExpired, query = '') {
  const d = await withRetry(
    () => apiGet(`/v2/fundamentals/${encodeURIComponent(isin)}/${endpoint}${query}`, token, onTokenExpired),
    'fundamentals-' + endpoint,
    1
  );
  return d?.data ?? null;
}
