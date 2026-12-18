import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import { resolveAccessToken } from '../services/api';
import { useMarketFeed } from '../hooks/useMarketFeed';
import { loadSession5, loadQuotes, lastSession, prevDayClose, pool } from '../smart/smartData';
import { readSmc, istMin, istDay, tileLine } from '../smart/smc';
import { liveChg } from '../smart/live';
import '../smart/smart.css';

const SIZES = [40, 80, 150];
const SESSION_MIN = 375;
const IDX = [{ key: 'NSE_INDEX|Nifty 50', s: 'NIFTY' }, { key: 'NSE_INDEX|Nifty Bank', s: 'BANKNIFTY' }];

export default function SmartMoneyPane() {
  const { token, stocks, onTokenExpired, marketStatus, setActiveTab, setPendingLookupSymbol } = useApp();
  const accessToken = resolveAccessToken(token);
  const fo = useMemo(() => stocks.filter((s) => s.fo && s.key), [stocks]);
  const [size, setSize] = useState(40);
  const [quotes, setQuotes] = useState({});   // key -> {ltp, prev, volume} (REST base; live ticks override)
  const [sess, setSess] = useState({});       // key -> { pts:[{m,p}], smc, last }
  const [idx, setIdx] = useState({});
  const [prog, setProg] = useState(null);
  const [err, setErr] = useState('');
  const [upd, setUpd] = useState('');
  const cancel = useRef(false);

  const loadQ = useCallback(async () => {
    if (!accessToken || !fo.length) return;
    try {
      const q = await loadQuotes([...IDX.map((i) => i.key), ...fo.map((x) => x.key)], accessToken, onTokenExpired);
      setQuotes(q); setUpd(new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })); setErr('');
    } catch (e) { setErr('Could not load quotes: ' + e.message); }
  }, [accessToken, fo, onTokenExpired]);

  useEffect(() => { loadQ(); }, [loadQ]);
  useEffect(() => {
    if (!marketStatus?.open) return undefined;
    const id = setInterval(loadQ, 60000); return () => clearInterval(id);
  }, [loadQ, marketStatus?.open]);

  // the N most-traded F&O stocks (by turnover) get a line
  const picks = useMemo(() => fo
    .filter((s) => quotes[s.key])
    .sort((a, b) => quotes[b.key].ltp * quotes[b.key].volume - quotes[a.key].ltp * quotes[a.key].volume)
    .slice(0, size), [fo, quotes, size]);
  const pickKey = picks.map((p) => p.key).join(',');

  // live ticks for the picked stocks + indices (shared WebSocket; falls back to polling)
  const feedKeys = useMemo(() => [...IDX.map((i) => i.key), ...picks.map((p) => p.key)], [pickKey]); // eslint-disable-line
  const { lastPrices, connected } = useMarketFeed(accessToken, feedKeys, feedKeys.length > 2, { pollFallback: true, mode: 'ltpc' });

  const build = useCallback((bars, prev) => {
    const day = lastSession(bars); if (!day.length) return null;
    const base = prev > 0 ? prev : prevDayClose(bars);
    if (!(base > 0)) return null;
    return { pts: day.map((b) => ({ m: istMin(b.t) - 555, p: (b.c / base - 1) * 100 })), smc: readSmc(day, { swing: 2 }), last: day[day.length - 1].c, base, day: istDay(day[0].t), err: bars.intraErr || '' };
  }, []);

  useEffect(() => {
    if (!accessToken || !picks.length) return undefined;
    cancel.current = false;
    const need = [...IDX.map((i) => ({ ...i, index: true })), ...picks].filter((s) => !(s.index ? idx[s.key] : sess[s.key]));
    if (!need.length) return undefined;
    setProg({ done: 0, total: need.length });
    pool(need, async (s) => {
      let bars = await loadSession5(s.key, accessToken, onTokenExpired);
      // market open but today's candles missing (a throttled call): retry once, forced
      if (marketStatus?.open && lastSession(bars).length && istDay(bars[bars.length - 1].t) < istDay(Date.now() / 1000)) bars = await loadSession5(s.key, accessToken, onTokenExpired, 0);
      const r = build(bars, quotes[s.key]?.prev);
      if (!r) return;
      if (s.index) setIdx((o) => ({ ...o, [s.key]: r })); else setSess((o) => ({ ...o, [s.key]: r }));
    }, { concurrency: 3, isCancelled: () => cancel.current, onProgress: (done, total) => setProg(done >= total ? null : { done, total }) });
    return () => { cancel.current = true; };
  }, [pickKey, accessToken]); // eslint-disable-line

  // rows: live tick % (exact previous close from the tick) → REST quote → last bar
  const nowM = Math.max(0, Math.min(SESSION_MIN, istMin(Date.now() / 1000) - 555));
  const todayIst = istDay(Date.now() / 1000);
  const withLive = (key, s) => {
    const lc = liveChg(quotes[key], lastPrices[key]);
    const chg = lc.chg ?? (s?.pts?.length ? s.pts[s.pts.length - 1].p : null);
    let pts = s?.pts;
    if (pts && marketStatus?.open && s.day === todayIst && lc.chg != null) pts = [...pts, { m: nowM, p: lc.chg }];
    return { ltp: lc.ltp || s?.last || 0, chg, pts };
  };
  const rows = useMemo(() => picks.map((p) => {
    const s = sess[p.key]; const l = withLive(p.key, s);
    return { ...p, ...l, smc: s?.smc, day: s?.day, err: s?.err };
  }).filter((r) => r.chg != null).sort((a, b) => b.chg - a.chg), [picks, quotes, sess, lastPrices, marketStatus?.open]); // eslint-disable-line
  const idxLive = useMemo(() => Object.fromEntries(IDX.map((i) => [i.key, withLive(i.key, idx[i.key])])), [idx, quotes, lastPrices, marketStatus?.open]); // eslint-disable-line
  const stale = marketStatus?.open && rows.length > 0 && rows.filter((r) => r.day != null && r.day < todayIst).length > rows.length / 2;
  const up = rows.filter((r) => r.chg > 0), dn = rows.filter((r) => r.chg < 0).reverse();
  const liveN = rows.filter((r) => lastPrices[r.key]?.ltp > 0).length;

  // ── canvas: every stock's move since the open ──
  const cv = useRef(null), box = useRef(null);
  const [w, setW] = useState(800);
  useEffect(() => { const el = box.current; if (!el) return undefined; const ro = new ResizeObserver(() => setW(el.clientWidth)); ro.observe(el); setW(el.clientWidth); return () => ro.disconnect(); }, []);
  useEffect(() => {
    const c = cv.current; if (!c) return;
    const H = 340, dpr = window.devicePixelRatio || 1;
    c.width = w * dpr; c.height = H * dpr; c.style.width = w + 'px'; c.style.height = H + 'px';
    const g = c.getContext('2d'); g.scale(dpr, dpr); g.clearRect(0, 0, w, H);
    const L = 40, Rr = 70, T = 12, B = 18;
    const all = rows.flatMap((r) => (r.pts || []).map((p) => Math.abs(p.p)));
    const ymax = Math.min(8, Math.max(2, Math.ceil((all.sort((a, b) => a - b)[Math.floor(all.length * 0.97)] || 2))));
    const X = (m) => L + (m / SESSION_MIN) * (w - L - Rr), Y = (v) => T + (H - T - B) * (1 - (Math.max(-ymax, Math.min(ymax, v)) + ymax) / (2 * ymax));
    g.font = '10px system-ui'; g.fillStyle = '#94a3b8'; g.strokeStyle = '#e2e8f0'; g.lineWidth = 1;
    for (let v = -ymax; v <= ymax; v += ymax / 2) { g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(w - Rr, Y(v)); g.stroke(); g.fillText((v > 0 ? '+' : '') + v.toFixed(1) + '%', 2, Y(v) + 3); }
    [['09:15', 0], ['11:15', 120], ['13:15', 240], ['15:15', 360]].forEach(([t, m]) => g.fillText(t, X(m) - 12, H - 4));
    const draw = (pts, color, width, dash) => { if (!pts?.length) return; g.beginPath(); pts.forEach((p, i) => (i ? g.lineTo(X(p.m), Y(p.p)) : g.moveTo(X(p.m), Y(p.p)))); g.strokeStyle = color; g.lineWidth = width; g.setLineDash(dash || []); g.stroke(); g.setLineDash([]); };
    rows.forEach((r) => draw(r.pts, r.chg >= 0 ? 'rgba(22,163,74,.28)' : 'rgba(220,38,38,.28)', 1));
    [...up.slice(0, 5), ...dn.slice(0, 5)].forEach((r) => {
      draw(r.pts, r.chg >= 0 ? '#16a34a' : '#dc2626', 2);
      const e = r.pts?.[r.pts.length - 1]; if (e) { g.fillStyle = r.chg >= 0 ? '#15803d' : '#b91c1c'; g.font = 'bold 10px system-ui'; g.fillText(r.s, X(e.m) + 4, Y(e.p) + 3); }
    });
    IDX.forEach((i, k) => { const s = idxLive[i.key]; if (!s?.pts?.length) return; draw(s.pts, '#2563eb', 2, [5, 4]); const e = s.pts[s.pts.length - 1]; g.fillStyle = '#2563eb'; g.font = 'bold 10px system-ui'; g.fillText(i.s, X(e.m) + 4, Y(e.p) + 3 + k * 10); });
  }, [rows, idxLive, w]); // eslint-disable-line

  const open = (s) => { setPendingLookupSymbol?.(s); setActiveTab?.('lookup'); };
  const Tile = ({ r }) => {
    const t = tileLine(r.smc);
    return (
      <div className="sm-tile" style={{ borderLeft: `4px solid ${r.chg >= 0 ? '#16a34a' : '#dc2626'}`, cursor: 'pointer' }} onClick={() => open(r.s)}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}><b>{r.s}</b><b className={r.chg >= 0 ? 'sm-up' : 'sm-dn'}>{r.chg > 0 ? '+' : ''}{r.chg.toFixed(2)}%</b></div>
        <div className="sm-mu">₹{r.ltp.toLocaleString('en-IN')}</div>
        {t ? <div className="sm-mu" style={{ fontSize: 10.5 }}>ST {t.st} · OB {t.ob} · FVG {t.fvg} · LIQ {t.liq}</div> : <div className="sm-mu" style={{ fontSize: 10.5 }}>structure builds after ~30 bars</div>}
      </div>
    );
  };

  return (
    <div className="sm-wrap">
      <div className="sm-h">
        <h2>Smart Money</h2>
        <span className="m">Every stock's move since the open · structure, zones and liquidity</span>
        <span className="sm-pill" style={{ background: liveN ? '#dcfce7' : '#f1f5f9', color: liveN ? '#15803d' : '#64748b' }}>{liveN ? `● LIVE ticks ${liveN}/${rows.length}${connected ? '' : ' (polling)'}` : marketStatus?.open ? '… waiting for ticks' : 'Market closed · last session' + (upd ? ' · quotes ' + upd : '')}</span>
      </div>
      <div className="sm-bar">
        <span className="sm-mu" style={{ fontSize: 12 }}>Most-traded F&O stocks:</span>
        {SIZES.map((n) => <button key={n} className={'sm-chip' + (size === n ? ' on' : '')} onClick={() => setSize(n)}>{n}</button>)}
        <button className="sm-chip" onClick={() => { setSess({}); setIdx({}); loadQ(); }}>↻ Reload</button>
        <span style={{ marginLeft: 'auto', fontSize: 13 }}><b className="sm-up">▲ {up.length}</b> &nbsp; <b className="sm-dn">▼ {dn.length}</b></span>
      </div>
      {prog && <div><div className="sm-prog"><i style={{ width: (prog.done / prog.total) * 100 + '%' }} /></div><div className="sm-mu" style={{ fontSize: 11 }}>Loading 5-minute candles {prog.done}/{prog.total} (kept gentle on Upstox limits)…</div></div>}
      {err && <div className="sm-err">{err}</div>}
      {stale && <div className="sm-err">Market is open but today's 5-minute candles did not load, so lines show the previous session{rows.find((r) => r.err)?.err ? ' (' + rows.find((r) => r.err).err + ')' : ''}. Tap Reload; % and tiles still use live ticks.</div>}
      <div className="sm-card" style={{ padding: 6 }} ref={box}><canvas ref={cv} /></div>
      <div className="sm-grid" style={{ marginTop: 12, gridTemplateColumns: 'repeat(auto-fit,minmax(280px,1fr))' }}>
        <div><div className="sm-mu" style={{ fontSize: 11, fontWeight: 800, margin: '4px 0' }}>STRONGEST</div><div style={{ display: 'grid', gap: 6 }}>{up.slice(0, 12).map((r) => <Tile key={r.key} r={r} />)}</div></div>
        <div><div className="sm-mu" style={{ fontSize: 11, fontWeight: 800, margin: '4px 0' }}>WEAKEST</div><div style={{ display: 'grid', gap: 6 }}>{dn.slice(0, 12).map((r) => <Tile key={r.key} r={r} />)}</div></div>
      </div>
      <div className="sm-mu" style={{ fontSize: 10.5, marginTop: 10 }}>Lines use each stock's previous close. Educational, not investment advice.</div>
    </div>
  );
}
