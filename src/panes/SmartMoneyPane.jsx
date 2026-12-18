import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import { resolveAccessToken } from '../services/api';
import { loadBasePrices } from '../services/heatmapService';
import { loadSession5, lastSession, prevDayClose, pool } from '../smart/smartData';
import { readSmc, istMin, tileLine } from '../smart/smc';
import '../smart/smart.css';

const SIZES = [40, 80, 150];
const SESSION_MIN = 375;
const IDX = [{ key: 'NSE_INDEX|Nifty 50', s: 'NIFTY' }, { key: 'NSE_INDEX|Nifty Bank', s: 'BANKNIFTY' }];

export default function SmartMoneyPane() {
  const { token, stocks, onTokenExpired, lg, marketStatus, setActiveTab, setPendingLookupSymbol } = useApp();
  const accessToken = resolveAccessToken(token);
  const fo = useMemo(() => stocks.filter((s) => s.fo && s.key), [stocks]);
  const [size, setSize] = useState(40);
  const [quotes, setQuotes] = useState({});   // key -> {ltp, cp, volume}
  const [sess, setSess] = useState({});       // key -> { pts:[{m,p}], smc, last }
  const [idx, setIdx] = useState({});
  const [prog, setProg] = useState(null);
  const [err, setErr] = useState('');
  const [upd, setUpd] = useState('');
  const cancel = useRef(false);

  const loadQuotes = useCallback(async () => {
    if (!accessToken || !fo.length) return;
    try {
      const { results } = await loadBasePrices({ accessToken, allKeys: fo.map((s) => s.key), onTokenExpired, lg: lg || (() => {}), updateBadge: () => {} });
      setQuotes(results); setUpd(new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' })); setErr('');
    } catch (e) { setErr('Could not load quotes: ' + e.message); }
  }, [accessToken, fo, onTokenExpired, lg]);

  useEffect(() => { loadQuotes(); }, [loadQuotes]);
  useEffect(() => {
    if (!marketStatus?.open) return undefined;
    const id = setInterval(loadQuotes, 30000); return () => clearInterval(id);
  }, [loadQuotes, marketStatus?.open]);

  // the N most-traded F&O stocks (by turnover) get a line
  const picks = useMemo(() => fo
    .filter((s) => quotes[s.key])
    .sort((a, b) => quotes[b.key].ltp * quotes[b.key].volume - quotes[a.key].ltp * quotes[a.key].volume)
    .slice(0, size), [fo, quotes, size]);
  const pickKey = picks.map((p) => p.key).join(',');

  const build = useCallback((bars, cp) => {
    const day = lastSession(bars); if (!day.length) return null;
    const base = cp > 0 ? cp : prevDayClose(bars);
    if (!(base > 0)) return null;
    return { pts: day.map((b) => ({ m: istMin(b.t) - 555, p: (b.c / base - 1) * 100 })), smc: readSmc(day, { swing: 2 }), last: day[day.length - 1].c };
  }, []);

  useEffect(() => {
    if (!accessToken || !picks.length) return undefined;
    cancel.current = false;
    const need = [...IDX.map((i) => ({ ...i, index: true })), ...picks].filter((s) => !(s.index ? idx[s.key] : sess[s.key]));
    if (!need.length) return undefined;
    setProg({ done: 0, total: need.length });
    pool(need, async (s) => {
      const bars = await loadSession5(s.key, accessToken, onTokenExpired);
      const r = build(bars, s.index ? 0 : quotes[s.key]?.cp);
      if (!r) return;
      if (s.index) setIdx((o) => ({ ...o, [s.key]: r })); else setSess((o) => ({ ...o, [s.key]: r }));
    }, { concurrency: 3, isCancelled: () => cancel.current, onProgress: (done, total) => setProg(done >= total ? null : { done, total }) });
    return () => { cancel.current = true; };
  }, [pickKey, accessToken]); // eslint-disable-line

  // rows with the live % from quotes (falls back to the last bar)
  const rows = useMemo(() => picks.map((p) => {
    const q = quotes[p.key], s = sess[p.key];
    const ltp = q?.ltp || s?.last || 0;
    const chg = q?.cp > 0 ? (ltp / q.cp - 1) * 100 : s?.pts[s.pts.length - 1]?.p ?? 0;
    return { ...p, ltp, chg, smc: s?.smc, pts: s?.pts };
  }).sort((a, b) => b.chg - a.chg), [picks, quotes, sess]);
  const up = rows.filter((r) => r.chg > 0), dn = rows.filter((r) => r.chg < 0).reverse();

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
    IDX.forEach((i, k) => { const s = idx[i.key]; if (!s) return; draw(s.pts, '#2563eb', 2, [5, 4]); const e = s.pts[s.pts.length - 1]; g.fillStyle = '#2563eb'; g.font = 'bold 10px system-ui'; g.fillText(i.s, X(e.m) + 4, Y(e.p) + 3 + k * 10); });
  }, [rows, idx, w]); // eslint-disable-line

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
        <span className="m">Every stock's move since the open · structure, zones and liquidity{upd ? ' · quotes ' + upd : ''}{marketStatus?.open ? '' : ' · market closed (last session)'}</span>
      </div>
      <div className="sm-bar">
        <span className="sm-mu" style={{ fontSize: 12 }}>Most-traded F&O stocks:</span>
        {SIZES.map((n) => <button key={n} className={'sm-chip' + (size === n ? ' on' : '')} onClick={() => setSize(n)}>{n}</button>)}
        <button className="sm-chip" onClick={() => { setSess({}); setIdx({}); loadQuotes(); }}>↻ Reload</button>
        <span style={{ marginLeft: 'auto', fontSize: 13 }}><b className="sm-up">▲ {up.length}</b> &nbsp; <b className="sm-dn">▼ {dn.length}</b></span>
      </div>
      {prog && <div><div className="sm-prog"><i style={{ width: (prog.done / prog.total) * 100 + '%' }} /></div><div className="sm-mu" style={{ fontSize: 11 }}>Loading 5-minute candles {prog.done}/{prog.total} (kept gentle on Upstox limits)…</div></div>}
      {err && <div className="sm-err">{err}</div>}
      <div className="sm-card" style={{ padding: 6 }} ref={box}><canvas ref={cv} /></div>
      <div className="sm-grid" style={{ marginTop: 12, gridTemplateColumns: 'repeat(auto-fit,minmax(280px,1fr))' }}>
        <div><div className="sm-mu" style={{ fontSize: 11, fontWeight: 800, margin: '4px 0' }}>STRONGEST</div><div style={{ display: 'grid', gap: 6 }}>{up.slice(0, 12).map((r) => <Tile key={r.key} r={r} />)}</div></div>
        <div><div className="sm-mu" style={{ fontSize: 11, fontWeight: 800, margin: '4px 0' }}>WEAKEST</div><div style={{ display: 'grid', gap: 6 }}>{dn.slice(0, 12).map((r) => <Tile key={r.key} r={r} />)}</div></div>
      </div>
      <div className="sm-mu" style={{ fontSize: 10.5, marginTop: 10 }}>Lines use each stock's previous close. Educational, not investment advice.</div>
    </div>
  );
}
