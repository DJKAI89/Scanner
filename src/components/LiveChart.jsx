/**
 * LiveChart — interactive live candlestick chart (TradingView's lightweight-charts)
 *
 * - Pinch/drag/scroll zoom, crosshair with OHLCV legend, volume pane
 * - Target / Entry / Stop-loss price lines, EMA 9/21/50/200 and SuperTrend overlays
 * - Candles normalised (sorted oldest→newest, de-duplicated) for any source
 * - Upstox V3 candles for every interval (1m/5m/15m/30m/1H/1D) + today's intraday merge
 * - Live ticks update the forming candle AND open a new candle at each interval boundary
 * - Silent background refresh while market is open (no loading flicker, scroll kept)
 * - EMA 9/21/50/200 + SuperTrend computed on the FULL series, then sliced to the view
 */

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { createChart, ColorType, CrosshairMode, LineStyle } from 'lightweight-charts';
import { useApp } from '../context/AppContext';
import { resolveAccessToken, fetchCandles, fetchCandlesV3, fetchIntradayV3 } from '../services/api';
import { useMarketFeed } from '../hooks/useMarketFeed';
import { localIsOpen, istYmd as _istYmd } from '../utils/marketTime';

// ── Helpers ───────────────────────────────────────────────────
const IST = { timeZone: 'Asia/Kolkata' };
const istYmd = _istYmd;
const istMidnight = (ms = Date.now()) => Date.parse(istYmd(ms) + 'T00:00:00+05:30');
const SESSION_OPEN_MS = (9 * 60 + 15) * 60000;

// Upstox candle rows → [tsMs, o, h, l, c, v], oldest first, unique by timestamp
function normalize(raw) {
  const m = new Map();
  for (const c of raw || []) {
    const t = typeof c?.[0] === 'number' ? c[0] : Date.parse(c?.[0]);
    const o = +c?.[1], h = +c?.[2], l = +c?.[3], cl = +c?.[4];
    if (!Number.isFinite(t) || !(h > 0) || !(l > 0) || !(cl > 0)) continue;
    m.set(t, [t, o, h, l, cl, +c[5] || 0]);
  }
  return [...m.values()].sort((a, b) => a[0] - b[0]);
}

export function ema(src, p) {
  const n = src.length;
  const out = new Array(n).fill(null);
  if (n < p) return out;
  const k = 2 / (p + 1);
  let v = 0;
  for (let i = 0; i < p; i++) v += src[i];
  v /= p;
  out[p - 1] = v;
  for (let i = p; i < n; i++) { v = src[i] * k + v * (1 - k); out[i] = v; }
  return out;
}

// Standard SuperTrend (Wilder ATR). Returns array aligned to candles: {st, bull} | null
export function supertrend(c, period = 10, mult = 3) {
  const n = c.length;
  const out = new Array(n).fill(null);
  if (n <= period) return out;
  const tr = new Array(n).fill(0);
  for (let i = 1; i < n; i++) {
    tr[i] = Math.max(c[i][2] - c[i][3], Math.abs(c[i][2] - c[i - 1][4]), Math.abs(c[i][3] - c[i - 1][4]));
  }
  let atr = 0;
  for (let i = 1; i <= period; i++) atr += tr[i];
  atr /= period;
  let fu = 0, fl = 0, bull = true;
  for (let i = period; i < n; i++) {
    if (i > period) atr = (atr * (period - 1) + tr[i]) / period;
    const hl2 = (c[i][2] + c[i][3]) / 2;
    const bu = hl2 + mult * atr, bl = hl2 - mult * atr;
    if (i === period) { fu = bu; fl = bl; bull = c[i][4] > hl2; }
    else {
      const pc = c[i - 1][4];
      fu = (bu < fu || pc > fu) ? bu : fu;
      fl = (bl > fl || pc < fl) ? bl : fl;
      if (bull && c[i][4] < fl) bull = false;
      else if (!bull && c[i][4] > fu) bull = true;
    }
    out[i] = { st: bull ? fl : fu, bull };
  }
  return out;
}

function fmtP(p) {
  if (!p || isNaN(p)) return '—';
  if (p >= 100000) return (p / 100000).toFixed(2) + 'L';
  if (p >= 1000)   return p.toFixed(0);
  if (p >= 100)    return p.toFixed(1);
  return p.toFixed(2);
}

const INTERVALS = [
  { key: 'day',      label: '1D',  days: 730, isIntra: false, unit: 'days',    n: 1,  durMin: 1440, poll: 60000, v2: true  },
  { key: '1minute',  label: '1m',  days: 5,   isIntra: true,  unit: 'minutes', n: 1,  durMin: 1,    poll: 15000, v2: true  },
  { key: '5minute',  label: '5m',  days: 10,  isIntra: true,  unit: 'minutes', n: 5,  durMin: 5,    poll: 20000, v2: false },
  { key: '10minute', label: '10m', days: 20,  isIntra: true,  unit: 'minutes', n: 10, durMin: 10,   poll: 25000, v2: false },
  { key: '15minute', label: '15m', days: 30,  isIntra: true,  unit: 'minutes', n: 15, durMin: 15,   poll: 30000, v2: false },
  { key: '30minute', label: '30m', days: 60,  isIntra: true,  unit: 'minutes', n: 30, durMin: 30,   poll: 30000, v2: true  },
  { key: '60minute', label: '1H',  days: 85,  isIntra: true,  unit: 'hours',   n: 1,  durMin: 60,   poll: 45000, v2: false },
];

// ── Candle cache (module-level: survives closing/reopening the sheet) ──
const CACHE_FRESH_OPEN   = 30000;   // market open: reuse for 30 s
const CACHE_FRESH_CLOSED = 600000;  // market closed: data can't change, 10 min
const CACHE_MAX = 40;
const _cache    = new Map();        // key -> { at, data }
const _inflight = new Map();        // key -> Promise (share concurrent requests)
const cacheKey  = (instrKey, ivl) => `${instrKey}|${ivl}`;

async function loadCandles(instrKey, meta, token) {
  const today = istYmd();
  const from  = istYmd(Date.now() - meta.days * 86400000);
  let hist = [];
  try { hist = await fetchCandlesV3(instrKey, meta.unit, meta.n, from, today, token); } catch (_) {}
  if (!hist.length && meta.v2) {
    try { hist = await fetchCandles(instrKey, from, today, meta.key, token); } catch (_) {}
  }
  let intra = [];
  if (localIsOpen()) {
    try { intra = await fetchIntradayV3(instrKey, meta.unit, meta.n, token); } catch (_) {}
  }
  return normalize([...hist, ...intra]);
}

function getCandles(instrKey, meta, token, force) {
  const k = cacheKey(instrKey, meta.key);
  const hit = _cache.get(k);
  if (!force && hit && Date.now() - hit.at < (localIsOpen() ? CACHE_FRESH_OPEN : CACHE_FRESH_CLOSED)) return Promise.resolve(hit.data);
  if (_inflight.has(k)) return _inflight.get(k);
  const p = loadCandles(instrKey, meta, token)
    .then(data => {
      if (data.length) {
        _cache.delete(k);
        _cache.set(k, { at: Date.now(), data });
        while (_cache.size > CACHE_MAX) _cache.delete(_cache.keys().next().value);
      }
      return data;
    })
    .finally(() => _inflight.delete(k));
  _inflight.set(k, p);
  return p;
}

// ── Main component ────────────────────────────────────────────
export default function LiveChart({
  instrKey = '',
  candles: seedCandles = [],
  closes:  seedCloses  = [], // eslint-disable-line no-unused-vars
  entry  = 0,
  sl     = 0,
  target = 0,
  symbol = '',
  interval = 'day',
  style  = {},
  livePrice = null,    // fallback price when own live feed has no tick yet
  liveChgPct = null,   // fallback change % when own feed has no tick yet
  clean = false,       // Neuron page: no EMA / SuperTrend / timeframe pills — just candles, volume, forecast
  forecast = null,     // optional: [{ id, name, color, rows:[{date,close,high,low,signal}], markers?, band? }] — drawn on the 1D view
}) {
  const { token, marketStatus } = useApp();
  const accessToken = resolveAccessToken(token);

  const containerRef = useRef(null);
  const reqRef       = useRef(0);
  const seedRef      = useRef(seedCandles);
  seedRef.current = seedCandles;

  const [allCandles,   setAllCandles]   = useState(() => normalize(seedCandles));
  const [selInterval,  setSelInterval]  = useState(interval);
  const [loading,      setLoading]      = useState(false);
  const [error,        setError]        = useState('');
  const [containerW,   setContainerW]   = useState(360);
  const [tickTime,     setTickTime]     = useState('');

  const intervalMeta = INTERVALS.find(i => i.key === selInterval) || INTERVALS[0];
  const marketOpen = !!marketStatus?.open;

  useEffect(() => {
    if (!containerRef.current) return;
    const obs = new ResizeObserver(([e]) => setContainerW(Math.floor(e.contentRect.width)));
    obs.observe(containerRef.current);
    return () => obs.disconnect();
  }, []);

  // ── Fetch candles (cached + de-duplicated; see getCandles) ────
  const fetchData = useCallback(async (silent = false) => {
    if (!instrKey || !accessToken) return;
    const meta  = INTERVALS.find(i => i.key === selInterval) || INTERVALS[0];
    const reqId = ++reqRef.current;
    let quiet = silent;
    if (!silent) {
      const hit = _cache.get(cacheKey(instrKey, meta.key));
      if (hit) {
        // Show cached candles instantly; only hit the API if they're stale
        setAllCandles(hit.data); setError(''); setLoading(false);
        if (Date.now() - hit.at < (localIsOpen() ? CACHE_FRESH_OPEN : CACHE_FRESH_CLOSED)) return;
        quiet = true;
      } else {
        setAllCandles([]); setLoading(true); setError('');
      }
    }
    try {
      const data = await getCandles(instrKey, meta, accessToken, silent);
      if (reqId !== reqRef.current) return; // stale (interval switched)
      if (data.length) {
        setAllCandles(data);
        setError('');
      } else if (!quiet) {
        setError(`No ${meta.label} candle data available`);
        setAllCandles(meta.key === 'day' ? normalize(seedRef.current) : []);
      }
    } catch (e) {
      if (reqId === reqRef.current && !quiet) {
        setError('Fetch error: ' + e.message);
        setAllCandles(selInterval === 'day' ? normalize(seedRef.current) : []);
      }
    } finally {
      if (!quiet && reqId === reqRef.current) setLoading(false);
    }
  }, [instrKey, selInterval, accessToken]);

  // Load on open / interval change
  useEffect(() => {
    if (instrKey) fetchData(false);
    else setAllCandles(normalize(seedRef.current));
  }, [fetchData, instrKey]);

  // Continuous refresh while market is open (silent: keeps scroll, no spinner)
  useEffect(() => {
    if (!instrKey || !marketOpen) return;
    const id = setInterval(() => { if (!document.hidden && localIsOpen()) fetchData(true); }, intervalMeta.poll);
    const onVis = () => { if (!document.hidden) fetchData(true); };
    document.addEventListener('visibilitychange', onVis);
    return () => { clearInterval(id); document.removeEventListener('visibilitychange', onVis); };
  }, [instrKey, marketOpen, intervalMeta.poll, fetchData]);

  // ── Live tick (own feed always; parent price only as fallback) ─
  const wsKeys = useMemo(() => (instrKey ? [instrKey] : []), [instrKey]);
  const { lastPrices, connected, wsMode } = useMarketFeed(
    accessToken, wsKeys, wsKeys.length > 0 && marketOpen,
    { mode: 'ltpc', pollFallback: true }
  );
  const tick  = instrKey ? lastPrices[instrKey] : null;
  const price = tick?.ltp > 0 ? tick.ltp : (livePrice > 0 ? livePrice : 0);

  // Feed health: tickAt = last time a price arrived; `now` re-evaluates staleness every 5 s
  const tickAtRef = useRef(0);
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!marketOpen) return;
    const id = setInterval(() => setNow(Date.now()), 5000);
    return () => clearInterval(id);
  }, [marketOpen]);
  useEffect(() => { if (tick?.ltp) tickAtRef.current = Date.now(); }, [tick?.ltp]);
  const hasTick = !!tick?.ltp || tickAtRef.current > 0;
  const feedStale = hasTick && now - tickAtRef.current > 20000;
  const feedState = !marketOpen ? 'closed'
    : (!connected || wsMode !== 'ws' || feedStale) ? (hasTick ? 'delayed' : 'connecting')
    : 'live';

  useEffect(() => {
    if (tick?.ltp) setTickTime(new Date().toLocaleTimeString('en-IN', { ...IST, hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' }));
  }, [tick?.ltp]);

  // Merge the live price into the series: update forming candle or open a new one
  const merged = useMemo(() => {
    if (!allCandles.length || !(price > 0) || !marketOpen || !localIsOpen()) return allCandles;
    const out  = allCandles.slice();
    const last = out[out.length - 1];
    const now  = Date.now();
    const meta = intervalMeta;
    const upd  = (c) => [c[0], c[1], Math.max(c[2], price), Math.min(c[3], price), price, c[5]];

    if (!meta.isIntra) {
      const dayStart = istMidnight(now);
      if (last[0] >= dayStart) out[out.length - 1] = upd(last);
      else {
        const o = tick?.open > 0 ? tick.open : price;
        out.push([dayStart, o, Math.max(o, price, tick?.high || 0), Math.min(o, price, tick?.low > 0 ? tick.low : price), price, 0]);
      }
      return out;
    }
    const open = istMidnight(now) + SESSION_OPEN_MS;
    if (now < open) return out;
    const dur = meta.durMin * 60000;
    const bucketT = open + Math.floor((now - open) / dur) * dur;
    if (last[0] >= bucketT) out[out.length - 1] = upd(last);
    else out.push([bucketT, last[4], Math.max(last[4], price), Math.min(last[4], price), price, 0]);
    return out;
  }, [allCandles, price, marketOpen, intervalMeta, tick?.open, tick?.high, tick?.low]);

  // ── Indicators on the FULL series ─────────────────────────────
  const ind = useMemo(() => {
    if (clean) return { e9: [], e21: [], e50: [], e200: [], st: [] };
    const closes = merged.map(c => c[4]);
    return { e9: ema(closes, 9), e21: ema(closes, 21), e50: ema(closes, 50), e200: ema(closes, 200), st: supertrend(merged) };
  }, [merged, clean]);

  const isIntra = intervalMeta.isIntra;
  const ltp = price || merged[merged.length - 1]?.[4] || 0;
  const chgPct = tick?.chgPct != null ? tick.chgPct
    : liveChgPct != null ? liveChgPct
    : (() => { const pc = merged[merged.length - 2]?.[4] || ltp; return pc > 0 ? (ltp - pc) / pc * 100 : 0; })();
  const chgColor = chgPct >= 0 ? '#16a34a' : '#ef4444';
  const chartH = Math.round(Math.min(Math.max(containerW * 0.85, 280), 460));

  // ── Chart (created once, kept for the life of the component) ──
  const hostRef    = useRef(null);
  const legendRef  = useRef(null);
  const chartRef   = useRef(null);
  const sRef       = useRef({});
  const linesRef   = useRef([]);
  const rowsRef    = useRef(new Map());
  const lastRowRef = useRef(null);
  const appliedRef = useRef({ key: '', times: [] });
  const levelsRef  = useRef({ entry, sl, target });
  const intraRef   = useRef(isIntra);
  levelsRef.current = { entry, sl, target };
  intraRef.current = isIntra;

  useEffect(() => {
    const el = hostRef.current;
    if (!el) return undefined;
    const chart = createChart(el, {
      width: Math.max(el.clientWidth, 200),
      height: chartH,
      layout: { background: { type: ColorType.Solid, color: '#ffffff' }, textColor: '#475569', fontSize: 11, attributionLogo: false },
      grid: { vertLines: { color: '#f1f5f9' }, horzLines: { color: '#f1f5f9' } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: '#e2e8f0', scaleMargins: { top: 0.06, bottom: 0.22 } },
      timeScale: { borderColor: '#e2e8f0', rightOffset: 3, timeVisible: true, secondsVisible: false },
      handleScroll: { vertTouchDrag: false }, // vertical swipes still scroll the page / sheet on phones
    });
    chartRef.current = chart;

    // Creation order = drawing order: volume, EMAs, SuperTrend, then candles on top
    const vol = chart.addHistogramSeries({ priceFormat: { type: 'volume' }, priceScaleId: 'volume', lastValueVisible: false, priceLineVisible: false });
    chart.priceScale('volume').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    const line = (color, lineWidth, lineStyle = LineStyle.Solid) =>
      chart.addLineSeries({ color, lineWidth, lineStyle, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    const e9 = line('#0d9488', 1), e21 = line('#0ea5e9', 1);
    const e50 = line('#2563eb', 2, LineStyle.Dashed), e200 = line('#9333ea', 2, LineStyle.Dotted);
    const bull = line('#16a34a', 2), bear = line('#ef4444', 2);
    // Target / entry / SL that are reasonably close join the price range; far ones stay off-screen (chips below show them)
    const autoscale = (orig) => {
      const r = orig();
      if (!r || !r.priceRange) return r;
      let { minValue: lo, maxValue: hi } = r.priceRange;
      const span = (hi - lo) || 1, cHi = hi, cLo = lo;
      const L = levelsRef.current;
      [L.entry, L.sl, L.target].forEach(v => { if (v > 0 && v <= cHi + span * 0.25 && v >= cLo - span * 0.25) { hi = Math.max(hi, v); lo = Math.min(lo, v); } });
      return { ...r, priceRange: { minValue: lo, maxValue: hi } };
    };
    const candle = chart.addCandlestickSeries({
      upColor: '#16a34a', downColor: '#ef4444', borderVisible: false, wickUpColor: '#16a34a', wickDownColor: '#ef4444',
      priceLineVisible: true, lastValueVisible: true, autoscaleInfoProvider: autoscale,
    });
    const fline = (color, lineWidth, lineStyle) => chart.addLineSeries({ color, lineWidth, lineStyle, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    const f0 = fline('#4f46e5', 2, LineStyle.Dashed), f1 = fline('#4f46e5', 2, LineStyle.Dashed);
    const f2 = fline('#4f46e5', 2, LineStyle.Dashed), f3 = fline('#4f46e5', 2, LineStyle.Dashed);
    const fh = fline('rgba(22,163,74,.6)', 1, LineStyle.Dotted), fl = fline('rgba(220,38,38,.6)', 1, LineStyle.Dotted);
    sRef.current = { vol, e9, e21, e50, e200, bull, bear, candle, autoscale, f0, f1, f2, f3, fh, fl };

    chart.subscribeCrosshairMove((p) => {
      const box = legendRef.current;
      if (!box) return;
      let t = p.time;
      if (t && typeof t === 'object') t = `${t.year}-${String(t.month).padStart(2, '0')}-${String(t.day).padStart(2, '0')}`;
      const row = t ? rowsRef.current.get(t) : null;
      renderLegend(box, row || lastRowRef.current, intraRef.current);
    });

    return () => { chart.remove(); chartRef.current = null; sRef.current = {}; linesRef.current = []; appliedRef.current = { key: '', times: [] }; };
  }, []); // eslint-disable-line

  // Size follows the container
  useEffect(() => {
    chartRef.current?.applyOptions({ width: Math.max(containerW - 2, 200), height: chartH });
  }, [containerW, chartH]);

  // Push data: full setData on a new instrument/interval or a big change, cheap update() for live ticks
  useEffect(() => {
    const chart = chartRef.current, S = sRef.current;
    if (!chart || !S.candle) return;
    if (!merged.length) {
      ['candle', 'vol', 'e9', 'e21', 'e50', 'e200', 'bull', 'bear'].forEach(k => S[k].setData([]));
      appliedRef.current = { key: '', times: [] };
      lastRowRef.current = null;
      if (legendRef.current) legendRef.current.replaceChildren();
      return;
    }
    const key = `${instrKey}|${selInterval}`;
    const b = buildSeries(merged, ind, isIntra);
    const n = b.times.length;
    rowsRef.current = b.rows;
    lastRowRef.current = b.rows.get(b.times[n - 1]);
    const ap = appliedRef.current, pn = ap.times.length;
    const incremental = ap.key === key && pn > 1 && n >= pn && n <= pn + 1
      && b.times[pn - 1] === ap.times[pn - 1] && b.times[pn - 2] === ap.times[pn - 2];

    if (incremental) {
      for (let j = pn - 1; j < n; j++) {
        S.candle.update(b.candles[j]); S.vol.update(b.vols[j]);
        if (!clean) {
          S.e9.update(b.e9[j]); S.e21.update(b.e21[j]); S.e50.update(b.e50[j]); S.e200.update(b.e200[j]);
          S.bull.update(b.bull[j]); S.bear.update(b.bear[j]);
        }
      }
    } else {
      const keep = ap.key === key ? chart.timeScale().getVisibleLogicalRange() : null;
      S.candle.setData(b.candles); S.vol.setData(b.vols);
      S.e9.setData(clean ? [] : b.e9); S.e21.setData(clean ? [] : b.e21); S.e50.setData(clean ? [] : b.e50); S.e200.setData(clean ? [] : b.e200);
      S.bull.setData(clean ? [] : b.bull); S.bear.setData(clean ? [] : b.bear);
      if (keep) chart.timeScale().setVisibleLogicalRange(keep);
      else chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, n - 60), to: n + 3 + (selInterval === 'day' && forecast ? (forecast[0]?.rows?.length || 0) : 0) });
    }
    appliedRef.current = { key, times: b.times };
    if (legendRef.current) renderLegend(legendRef.current, lastRowRef.current, isIntra);
  }, [merged, ind, isIntra, instrKey, selInterval, clean]); // eslint-disable-line react-hooks/exhaustive-deps -- forecast only sets the first zoom

  // Target / Entry / Stop-loss price lines
  useEffect(() => {
    const S = sRef.current;
    if (!S.candle) return;
    linesRef.current.forEach(l => S.candle.removePriceLine(l));
    linesRef.current = [
      { p: target, color: '#16a34a', title: 'TGT',   style: LineStyle.Solid },
      { p: entry,  color: '#1d4ed8', title: 'ENTRY', style: LineStyle.Dashed },
      { p: sl,     color: '#ef4444', title: 'SL',    style: LineStyle.Solid },
    ].filter(x => x.p > 0).map(x => S.candle.createPriceLine({ price: x.p, color: x.color, lineWidth: 1, lineStyle: x.style, axisLabelVisible: true, title: x.title }));
    S.candle.applyOptions({ autoscaleInfoProvider: S.autoscale }); // re-run autoscale with the new levels
  }, [entry, sl, target]);

  // Forecast overlay (daily view only): dashed close line joined to the last real candle, BUY/SELL/HOLD markers,
  // and dotted forecast High/Low when a single model is shown.
  const lastRow = merged[merged.length - 1];
  const lastKey = lastRow ? `${lastRow[0]}|${lastRow[4]}` : '';
  const showForecast = !!forecast && selInterval === 'day' && !!lastRow;
  useEffect(() => {
    const S = sRef.current;
    if (!S.f0) return;
    const lines = showForecast ? forecast : [];
    const fc = buildForecast(lines, lastRow ? toTime(lastRow[0], false) : null, lastRow ? lastRow[4] : 0, containerW < 480);
    ['f0', 'f1', 'f2', 'f3'].forEach((k, i) => {
      const l = fc.lines[i];
      S[k].setData(l ? l.points : []);
      S[k].setMarkers(l ? l.markers : []);
      if (l) S[k].applyOptions({ color: l.color });
    });
    S.fh.setData(fc.highs); S.fl.setData(fc.lows);
  }, [forecast, showForecast, lastKey, containerW < 480]); // eslint-disable-line

  const showChart = !loading && merged.length > 0;

  // ── Render ────────────────────────────────────────────────────
  return (
    <div ref={containerRef} style={{ width: '100%', userSelect: 'none', ...style }}>

      {/* Header: price + WS status */}
      <div style={{ display:'flex', justifyContent:'space-between', alignItems:'center', marginBottom:6, padding:'0 2px' }}>
        <div style={{ display:'flex', alignItems:'baseline', gap:6 }}>
          {symbol && <span style={{ fontSize:12, fontWeight:800, color:'#0f172a' }}>{symbol}</span>}
          <span style={{ fontSize:17, fontWeight:900, color:'#0f172a' }}>₹{fmtP(ltp)}</span>
          <span style={{ fontSize:11, fontWeight:700, color:chgColor }}>{chgPct>=0?'+':''}{chgPct.toFixed(2)}%</span>
        </div>
        {feedState === 'live' && (
          <div style={{ display:'flex', alignItems:'center', gap:3, fontSize:10, color:'#16a34a', fontWeight:700 }}>
            <div style={{ width:6, height:6, borderRadius:'50%', background:'#16a34a', animation:'pulse 1.5s infinite' }} />
            LIVE {tickTime}
          </div>
        )}
        {(feedState === 'delayed' || feedState === 'connecting') && (
          <div style={{ display:'flex', alignItems:'center', gap:3, fontSize:10, color:'#d97706', fontWeight:700 }}>
            <div style={{ width:6, height:6, borderRadius:'50%', background:'#f59e0b' }} />
            {feedState === 'connecting' ? 'Connecting…' : `Live data delayed${tickTime ? ' · ' + tickTime : ''}`}
          </div>
        )}
      </div>

      {/* Interval pills + view controls */}
      {!clean && <div style={{ display:'flex', gap:4, marginBottom:8, alignItems:'center' }}>
        <div style={{ display:'flex', gap:4, overflowX:'auto', flex:1, minWidth:0 }}>
          {INTERVALS.map(({ key, label }) => (
            <button key={key} onClick={() => setSelInterval(key)}
              style={{ padding:'3px 11px', fontSize:10, fontWeight:700, borderRadius:16, border:'none', cursor:'pointer', flexShrink:0,
                background: selInterval===key ? '#0f172a' : '#f1f5f9',
                color:      selInterval===key ? '#fff'    : '#64748b',
              }}>{label}</button>
          ))}
        </div>
        {showChart && (
          <div style={{ display:'flex', gap:4, flexShrink:0 }}>
            <button onClick={() => chartRef.current?.timeScale().scrollToRealTime()} style={ctrlBtn}>Latest</button>
            <button onClick={() => chartRef.current?.timeScale().fitContent()} style={ctrlBtn}>Fit</button>
          </div>
        )}
      </div>}

      {/* Chart */}
      <div style={{ position:'relative' }}>
        <div ref={hostRef} style={{ width:'100%', height:chartH, borderRadius:10, border:'1px solid #e2e8f0', background:'#fff', overflow:'hidden', visibility: showChart ? 'visible' : 'hidden' }} />
        <div ref={legendRef} style={{ position:'absolute', top:6, left:8, zIndex:5, pointerEvents:'none', maxWidth:'92%', fontSize:10.5, color:'#334155', background:'rgba(255,255,255,.88)', borderRadius:6, padding:'2px 6px', fontFamily:'ui-monospace,Consolas,monospace', visibility: showChart ? 'visible' : 'hidden' }} />
        {loading && (
          <div style={{ position:'absolute', inset:0, display:'flex', alignItems:'center', justifyContent:'center', flexDirection:'column', gap:8 }}>
            <div style={{ width:26,height:26,border:'3px solid #e2e8f0',borderTopColor:'#16a34a',borderRadius:'50%',animation:'spin .7s linear infinite' }}/>
            <span style={{ fontSize:11, color:'#94a3b8' }}>Loading {intervalMeta.label} candles…</span>
          </div>
        )}
        {!loading && error && !merged.length && (
          <div style={{ position:'absolute', inset:0, display:'flex', alignItems:'center', justifyContent:'center', fontSize:11, color:'#ef4444', padding:'0 12px', textAlign:'center' }}>{error}</div>
        )}
      </div>

      {/* Legend: indicators + trade levels (levels far from the price are off-screen on the chart, so always list them here) */}
      {showChart && (
        <div style={{ display:'flex', flexWrap:'wrap', gap:'4px 10px', marginTop:6, fontSize:10, fontWeight:700, padding:'0 2px', alignItems:'center' }}>
          {!clean && [['#0d9488','EMA 9'],['#0ea5e9','21'],['#2563eb','50'],['#9333ea','200']].map(([c, l]) => (
            <span key={l} style={{ color:c, display:'inline-flex', alignItems:'center', gap:3 }}><i style={{ width:12, height:0, borderTop:`2px solid ${c}`, display:'inline-block' }} />{l}</span>
          ))}
          {!clean && <span style={{ color:'#16a34a' }}>▬ <span style={{ color:'#ef4444' }}>▬</span> SuperTrend</span>}
          {showForecast && forecast.length > 1 && forecast.map(l => (
            <span key={l.id} style={{ color:'#475569', display:'inline-flex', alignItems:'center', gap:3 }}><i style={{ width:12, height:0, borderTop:`2px dashed ${l.color}`, display:'inline-block' }} />{l.name}</span>
          ))}
          {showForecast && forecast.length === 1 && <span style={{ color:forecast[0].color }}>- - {forecast[0].name} forecast</span>}
          {target > 0 && <span style={{ color:'#16a34a' }}>TGT ₹{fmtP(target)}</span>}
          {entry > 0 && <span style={{ color:'#1d4ed8' }}>ENTRY ₹{fmtP(entry)}</span>}
          {sl > 0 && <span style={{ color:'#ef4444' }}>SL ₹{fmtP(sl)}</span>}
        </div>
      )}
      <div style={{ marginTop: 4, fontSize: 9, color: '#94a3b8', padding: '0 2px' }}>
        {ATTRIBUTION} · <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer" style={{ color: '#94a3b8' }}>https://www.tradingview.com/</a>
      </div>
    </div>
  );
}

const ATTRIBUTION = 'TradingView Lightweight Charts™ Copyright (с) 2024 TradingView, Inc.';

const ctrlBtn = {
  padding:'3px 9px', fontSize:10, fontWeight:700, borderRadius:6,
  border:'1px solid #e2e8f0', background:'#f8fafc', color:'#64748b',
  cursor:'pointer', flexShrink:0,
};

// ── Pure helpers (exported for tests) ─────────────────────────
// lightweight-charts wants business-day strings for daily bars and UTC seconds for intraday;
// intraday seconds are shifted +5:30 so the axis reads in IST.
export function toTime(ts, intra) { return intra ? Math.floor(ts / 1000) + 19800 : istYmd(ts); }

export function buildSeries(merged, ind, intra) {
  const m = new Map();
  merged.forEach((row, i) => m.set(toTime(row[0], intra), { row, i })); // de-duplicate, keep last
  const items = [...m.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const ws = (t) => ({ time: t }); // whitespace point keeps every series aligned to the candles
  const val = (t, v) => (v == null ? ws(t) : { time: t, value: v });
  const o = { times: [], rows: new Map(), candles: [], vols: [], e9: [], e21: [], e50: [], e200: [], bull: [], bear: [] };
  for (const [t, { row, i }] of items) {
    o.times.push(t);
    o.rows.set(t, row);
    o.candles.push({ time: t, open: row[1], high: row[2], low: row[3], close: row[4] });
    o.vols.push(row[5] > 0 ? { time: t, value: row[5], color: row[4] >= row[1] ? 'rgba(22,163,74,.3)' : 'rgba(239,68,68,.3)' } : ws(t));
    o.e9.push(val(t, ind.e9[i])); o.e21.push(val(t, ind.e21[i])); o.e50.push(val(t, ind.e50[i])); o.e200.push(val(t, ind.e200[i]));
    const st = ind.st[i];
    o.bull.push(st && st.bull ? { time: t, value: st.st } : ws(t));
    o.bear.push(st && !st.bull ? { time: t, value: st.st } : ws(t));
  }
  return o;
}

const SIGSTYLE = {
  BUY:  { color: '#16a34a', shape: 'arrowUp',   position: 'belowBar' },
  SELL: { color: '#dc2626', shape: 'arrowDown', position: 'aboveBar' },
  HOLD: { color: '#d97706', shape: 'circle',    position: 'inBar' },
};

// Forecast days → line points (bridged from the last candle, strictly after/at it) + markers + High/Low bands.
export function buildForecast(lines, lastT, lastClose, compact) {
  const out = { lines: [], highs: [], lows: [] };
  if (!lines || !lines.length || lastT == null) return out;
  const asc = (a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0);
  const uniq = (arr) => [...new Map(arr.map(p => [p.time, p])).values()].sort(asc);
  lines.slice(0, 4).forEach((l) => {
    const rows = (l.rows || []).filter(r => r.date && r.date >= lastT);
    const points = uniq(rows.map(r => ({ time: r.date, value: r.close })));
    if (!points.length || points[0].time !== lastT) points.unshift({ time: lastT, value: lastClose });
    const have = new Set(points.map(p => p.time));
    const markers = (l.markers ? rows : []).filter(r => r.signal?.label && have.has(r.date)).map((r) => {
      const c = SIGSTYLE[r.signal.label] || SIGSTYLE.HOLD;
      const pct = r.signal.confidence != null ? ` ${Number(r.signal.confidence).toFixed(0)}%` : '';
      return { time: r.date, position: c.position, color: c.color, shape: c.shape, text: compact ? r.signal.label : r.signal.label + pct };
    }).sort(asc);
    out.lines.push({ color: l.color, points, markers });
    if (lines.length === 1 && l.band) {
      out.highs = uniq(rows.map(r => ({ time: r.date, value: r.high })));
      out.lows = uniq(rows.map(r => ({ time: r.date, value: r.low })));
    }
  });
  return out;
}

function stamp(ts, intra) {
  const d = new Date(ts);
  if (isNaN(d)) return '';
  return intra
    ? d.toLocaleString('en-IN', { ...IST, day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false })
    : d.toLocaleDateString('en-IN', { ...IST, day: '2-digit', month: 'short', year: 'numeric' });
}

function renderLegend(box, row, intra) {
  if (!row) { box.replaceChildren(); return; }
  const [ts, o, h, l, c, v] = row;
  const up = c >= o ? '#16a34a' : '#ef4444';
  const vol = v >= 1e7 ? (v / 1e7).toFixed(2) + 'Cr' : v >= 1e5 ? (v / 1e5).toFixed(2) + 'L' : v >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : v > 0 ? String(Math.round(v)) : '';
  const el = (tag, text, color) => {
    const n = document.createElement(tag);
    n.textContent = text;
    if (color) n.style.color = color;
    return n;
  };
  const num = (x, color) => el('b', Number(x).toFixed(2), color);
  box.replaceChildren(el('span', stamp(ts, intra), '#64748b'), ' O ', num(o), ' H ', num(h, '#16a34a'),
    ' L ', num(l, '#ef4444'), ' C ', num(c, up), ...(vol ? [' V ', el('b', vol)] : []));
}
