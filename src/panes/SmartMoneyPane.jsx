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
  const { lastPrices, connected, wsMode } = useMarketFeed(accessToken, feedKeys, feedKeys.length > 2, { pollFallback: true, mode: 'ltpc' });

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
    const lc = liveChg(quotes[key], lastPrices[key], wsMode !== 'poll');
    const chg = lc.chg ?? (s?.pts?.length ? s.pts[s.pts.length - 1].p : null);
    let pts = s?.pts;
    if (pts && marketStatus?.open && s.day === todayIst && lc.chg != null) pts = [...pts, { m: nowM, p: lc.chg }];
    return { ltp: lc.ltp || s?.last || 0, chg, pts };
  };
  const rows = useMemo(() => picks.map((p) => {
    const s = sess[p.key]; const l = withLive(p.key, s);
    return { ...p, ...l, smc: s?.smc, day: s?.day, err: s?.err };
  }).filter((r) => r.chg != null).sort((a, b) => b.chg - a.chg), [picks, quotes, sess, lastPrices, wsMode, marketStatus?.open]); // eslint-disable-line
  const idxLive = useMemo(() => Object.fromEntries(IDX.map((i) => [i.key, withLive(i.key, idx[i.key])])), [idx, quotes, lastPrices, wsMode, marketStatus?.open]); // eslint-disable-line
  const stale = marketStatus?.open && rows.length > 0 && rows.filter((r) => r.day != null && r.day < todayIst).length > rows.length / 2;
  const up = rows.filter((r) => r.chg > 0), dn = rows.filter((r) => r.chg < 0).reverse();
  const liveN = rows.filter((r) => lastPrices[r.key]?.ltp > 0).length;

  // ── layout helpers ──
  const open = (sym) => { setPendingLookupSymbol?.(sym); setActiveTab?.('lookup'); };
  const LIST = 20;
  const cv = useRef(null), box = useRef(null), hit = useRef([]);
  const [w, setW] = useState(360);
  useEffect(() => { const el = box.current; if (!el) return undefined; const ro = new ResizeObserver(() => setW(el.clientWidth)); ro.observe(el); setW(el.clientWidth); return () => ro.disconnect(); }, []);
  const narrow = w < 560;
  const H = narrow ? 560 : 640;

  // every stock's move since the open → curves, waterfall of end values, ribbons into the ranked list
  useEffect(() => {
    const c = cv.current; if (!c) return;
    const dpr = window.devicePixelRatio || 1;
    c.width = w * dpr; c.height = H * dpr; c.style.width = w + 'px'; c.style.height = H + 'px';
    const g = c.getContext('2d'); g.scale(dpr, dpr); g.clearRect(0, 0, w, H);
    hit.current = [];
    const listW = narrow ? 94 : 140, wfW = narrow ? 34 : 64, gap = narrow ? 30 : 60, L = 34, T = 8, B = 18;
    const listX = w - listW - 2, wfX = listX - gap - wfW, plotR = wfX - 8;
    const midY = (T + H - B) / 2;
    const all = rows.flatMap((r) => (r.pts || []).map((p) => Math.abs(p.p))).sort((a, b) => a - b);
    const ymax = Math.min(8, Math.max(2, Math.ceil(all[Math.floor(all.length * 0.97)] || 2)));
    const X = (m) => L + (Math.min(m, SESSION_MIN) / SESSION_MIN) * (plotR - L);
    const Y = (v) => T + (H - T - B) * (1 - (Math.max(-ymax, Math.min(ymax, v)) + ymax) / (2 * ymax));
    // grid
    g.font = '10px system-ui'; g.lineWidth = 1;
    for (let v = -ymax; v <= ymax + 1e-9; v += ymax / 2) { g.strokeStyle = v === 0 ? '#93c5fd' : '#e2e8f0'; g.beginPath(); g.moveTo(L, Y(v)); g.lineTo(plotR, Y(v)); g.stroke(); g.fillStyle = '#94a3b8'; g.fillText((v > 0 ? '+' : '') + v.toFixed(1), 2, Y(v) + 3); }
    [['09:15', 0], ['11:15', 120], ['13:15', 240], ['15:15', 360]].forEach(([t, m]) => { g.fillStyle = '#94a3b8'; g.fillText(t, Math.min(X(m) - 12, plotR - 28), H - 4); });
    // smooth curves
    const curve = (pts, color, width, dash) => {
      if (!pts?.length) return;
      g.beginPath(); g.moveTo(X(pts[0].m), Y(pts[0].p));
      for (let i = 1; i < pts.length; i++) { const mx = (X(pts[i - 1].m) + X(pts[i].m)) / 2, my = (Y(pts[i - 1].p) + Y(pts[i].p)) / 2; g.quadraticCurveTo(X(pts[i - 1].m), Y(pts[i - 1].p), mx, my); }
      const e = pts[pts.length - 1]; g.lineTo(X(e.m), Y(e.p));
      g.strokeStyle = color; g.lineWidth = width; g.setLineDash(dash || []); g.stroke(); g.setLineDash([]);
    };
    rows.forEach((r) => curve(r.pts, r.chg >= 0 ? 'rgba(22,163,74,.30)' : 'rgba(220,38,38,.30)', 1.1));
    [...up.slice(0, 4), ...dn.slice(0, 4)].forEach((r) => curve(r.pts, r.chg >= 0 ? '#16a34a' : '#dc2626', 2));
    IDX.forEach((i, k) => { const s = idxLive[i.key]; if (!s?.pts?.length) return; curve(s.pts, '#2563eb', 2, [5, 4]); const e = s.pts[s.pts.length - 1]; g.fillStyle = '#2563eb'; g.font = 'bold 9px system-ui'; g.fillText(i.s, Math.max(L, X(e.m) - 52), Y(e.p) + (k ? 11 : -4)); });
    // waterfall + ribbons + ranked list, upper = gainers (rank 1 at the top), lower = losers (rank 1 at the bottom)
    const side = (arr, dirUp) => {
      if (!arr.length) return;
      const z0 = dirUp ? T : midY + 4, z1 = dirUp ? midY - 4 : H - B, zh = z1 - z0;
      const bh = zh / Math.max(arr.length, LIST), rowH = zh / LIST;
      const mx = Math.max(...arr.map((r) => Math.abs(r.chg))) || 1;
      const col = dirUp ? [22, 163, 74] : [220, 38, 38];
      arr.forEach((r, i) => {
        const yB = dirUp ? z0 + i * bh : z1 - (i + 1) * bh;
        const bw = Math.max(2, (Math.abs(r.chg) / mx) * wfW);
        g.fillStyle = `rgba(${col},.75)`; g.fillRect(wfX, yB, bw, Math.max(1, bh - 1));
        if (i < LIST) {
          const yR = dirUp ? z0 + i * rowH : z1 - (i + 1) * rowH;
          g.beginPath(); g.moveTo(wfX + wfW, yB); g.bezierCurveTo(wfX + wfW + gap / 2, yB, listX - gap / 2, yR, listX, yR);
          g.lineTo(listX, yR + rowH - 1); g.bezierCurveTo(listX - gap / 2, yR + rowH - 1, wfX + wfW + gap / 2, yB + bh, wfX + wfW, yB + bh); g.closePath();
          g.fillStyle = `rgba(${col},.16)`; g.fill();
          g.fillStyle = `rgba(${col},.10)`; g.fillRect(listX, yR, listW, rowH - 1);
          g.fillStyle = `rgb(${col})`; g.fillRect(listX, yR, 2, rowH - 1);
          g.fillStyle = '#0f172a'; g.font = `bold ${narrow ? 9 : 10}px system-ui`; g.fillText(r.s.length > 11 ? r.s.slice(0, 10) + '…' : r.s, listX + 5, yR + rowH / 2 + 3);
          g.fillStyle = `rgb(${dirUp ? '21,128,61' : '185,28,28'})`; g.textAlign = 'right'; g.fillText((r.chg > 0 ? '+' : '') + r.chg.toFixed(2) + '%', listX + listW - 3, yR + rowH / 2 + 3); g.textAlign = 'left';
          hit.current.push({ y0: yR, y1: yR + rowH, x0: listX, sym: r.s });
        }
      });
    };
    side(up, true); side(dn, false);
  }, [rows, idxLive, w, H]); // eslint-disable-line

  const onCanvasClick = (e) => {
    const rect = cv.current.getBoundingClientRect(); const x = e.clientX - rect.left, y = e.clientY - rect.top;
    const h = hit.current.find((q) => x >= q.x0 && y >= q.y0 && y <= q.y1); if (h) open(h.sym);
  };

  // breadth: one dot per stock on a −4…+4% axis, leading / lagging sector
  const sectorMoves = useMemo(() => {
    const by = {};
    for (const r of rows) if (r.sec) (by[r.sec] ||= []).push(r.chg);
    return Object.entries(by).filter(([, a]) => a.length >= 3).map(([name, a]) => [name, a.reduce((x, y) => x + y, 0) / a.length]).sort((a, b) => b[1] - a[1]);
  }, [rows]);
  const lead = sectorMoves[0], lag = sectorMoves[sectorMoves.length - 1];
  const Dots = () => {
    const bins = {}; const dots = [];
    rows.forEach((r) => { const v = Math.max(-4, Math.min(4, r.chg)); const b = Math.round(v / 0.25); bins[b] = (bins[b] || 0) + 1; dots.push({ x: ((v + 4) / 8) * 100, y: bins[b], up: r.chg >= 0 }); });
    return (
      <svg viewBox="0 0 100 24" preserveAspectRatio="none" style={{ width: '100%', height: 46, display: 'block' }}>
        <line x1="50" x2="50" y1="0" y2="24" stroke="#93c5fd" strokeWidth="0.3" />
        {dots.map((d, i) => <ellipse key={i} cx={d.x} cy={d.up ? 12 - d.y * 1.5 : 12 + d.y * 1.5} rx="0.9" ry="0.7" fill={d.up ? '#16a34a' : '#dc2626'} opacity=".85" />)}
      </svg>
    );
  };

  const tagOf = (smc) => {
    const s = smc?.structure; if (!s) return null;
    const bull = s.dir === 'bull', ch = s.type === 'CHoCH';
    return { text: `${s.type} ${bull ? '↑' : '↓'}`, color: ch ? '#b45309' : bull ? '#15803d' : '#b91c1c', bg: ch ? '#fef3c7' : bull ? '#dcfce7' : '#fee2e2' };
  };
  const Spark = ({ pts, wd = 70, ht = 22, color }) => {
    if (!pts || pts.length < 2) return <svg width={wd} height={ht} />;
    const step = Math.max(1, Math.floor(pts.length / 40)), a = pts.filter((_, i) => i % step === 0 || i === pts.length - 1);
    const ys = a.map((p) => p.p), lo = Math.min(...ys, 0), hi = Math.max(...ys, 0), rg = hi - lo || 1;
    const X = (i) => (i / (a.length - 1)) * wd, Y = (v) => ht - 2 - ((v - lo) / rg) * (ht - 4);
    const line = a.map((p, i) => `${X(i).toFixed(1)},${Y(p.p).toFixed(1)}`).join(' ');
    return (
      <svg width={wd} height={ht} style={{ display: 'block' }}>
        <line x1="0" x2={wd} y1={Y(0)} y2={Y(0)} stroke="#cbd5e1" strokeWidth="0.6" strokeDasharray="2 2" />
        <polygon points={`0,${Y(0)} ${line} ${wd},${Y(0)}`} fill={color} opacity=".15" />
        <polyline points={line} fill="none" stroke={color} strokeWidth="1.4" />
      </svg>
    );
  };
  const Big = ({ r, rank }) => {
    const t = tileLine(r.smc), tg = tagOf(r.smc), col = r.chg >= 0 ? '#16a34a' : '#dc2626';
    return (
      <div className="sm-tile" style={{ borderTop: `3px solid ${col}`, cursor: 'pointer', padding: 8 }} onClick={() => open(r.s)}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}><b style={{ fontSize: 15 }}>{r.s}</b><span className="sm-mu" style={{ fontSize: 10 }}>#{rank}</span></div>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}><b style={{ color: col, fontSize: 14 }}>{r.chg > 0 ? '+' : ''}{r.chg.toFixed(2)}%</b><span style={{ fontSize: 12, fontWeight: 700 }}>₹{r.ltp.toLocaleString('en-IN')}</span></div>
        <Spark pts={r.pts} wd={130} ht={34} color={col} />
        <div style={{ margin: '4px 0 2px' }}>{tg ? <span className="sm-pill" style={{ background: tg.bg, color: tg.color, margin: 0 }}>{tg.text}</span> : <span className="sm-mu" style={{ fontSize: 10 }}>structure after ~30 bars</span>}</div>
        {t && <div className="sm-mu" style={{ fontSize: 10, lineHeight: 1.35 }}>ST {t.st}<br />OB {t.ob} · FVG {t.fvg}<br />LIQ {t.liq}</div>}
      </div>
    );
  };
  const Small = ({ r, rank }) => {
    const tg = tagOf(r.smc), col = r.chg >= 0 ? '#16a34a' : '#dc2626';
    return (
      <div className="sm-tile" style={{ borderLeft: `3px solid ${col}`, cursor: 'pointer', padding: '4px 6px', position: 'relative' }} onClick={() => open(r.s)}>
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 4 }}><b style={{ fontSize: 11.5 }}>{r.s}</b><span className="sm-mu" style={{ fontSize: 9.5 }}>{rank}</span></div>
        <b style={{ color: col, fontSize: 11 }}>{r.chg > 0 ? '+' : ''}{r.chg.toFixed(2)}%</b>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 4 }}>
          {tg ? <span className="sm-pill" style={{ background: tg.bg, color: tg.color, margin: 0, fontSize: 9.5, padding: '1px 5px' }}>{tg.text}</span> : <span />}
          <Spark pts={r.pts} wd={46} ht={16} color={col} />
        </div>
      </div>
    );
  };
  const Side = ({ title, arr, color }) => (
    <div>
      <div style={{ fontSize: 11, fontWeight: 800, letterSpacing: '.08em', color, margin: '10px 0 6px' }}>{title}</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2,1fr)', gap: 6 }}>{arr.slice(0, 4).map((r, i) => <Big key={r.key} r={r} rank={i + 1} />)}</div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(112px,1fr))', gap: 5, marginTop: 6 }}>{arr.slice(4, 20).map((r, i) => <Small key={r.key} r={r} rank={i + 5} />)}</div>
    </div>
  );

  return (
    <div className="sm-wrap">
      <div className="sm-h">
        <h2>Smart Money</h2>
        <span className="m">Every F&O stock's move since the open · structure, zones and liquidity</span>
        <span className="sm-pill" style={{ background: liveN ? '#dcfce7' : '#f1f5f9', color: liveN ? '#15803d' : '#64748b' }}>{liveN ? `● LIVE ${liveN}/${rows.length} · ${wsMode === 'poll' ? 'polling every 15s' : connected ? 'WebSocket' : 'connecting'}` : marketStatus?.open ? '… waiting for ticks' : 'Market closed · last session' + (upd ? ' · quotes ' + upd : '')}</span>
      </div>
      <div className="sm-bar">
        <span className="sm-mu" style={{ fontSize: 12 }}>Most-traded F&O stocks:</span>
        {SIZES.map((n) => <button key={n} className={'sm-chip' + (size === n ? ' on' : '')} onClick={() => setSize(n)}>{n}</button>)}
        <button className="sm-chip" onClick={() => { setSess({}); setIdx({}); loadQ(); }}>↻ Reload</button>
      </div>
      {prog && <div><div className="sm-prog"><i style={{ width: (prog.done / prog.total) * 100 + '%' }} /></div><div className="sm-mu" style={{ fontSize: 11 }}>Loading 5-minute candles {prog.done}/{prog.total} (kept gentle on Upstox limits)…</div></div>}
      {err && <div className="sm-err">{err}</div>}
      {stale && <div className="sm-err">Market is open but today's 5-minute candles did not load, so curves show the previous session{rows.find((r) => r.err)?.err ? ' (' + rows.find((r) => r.err).err + ')' : ''}. Tap Reload; % and tiles still use live ticks.</div>}

      <div className="sm-card" style={{ padding: '8px 8px 4px' }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 8 }}>
          <div style={{ fontSize: 10, color: '#64748b', lineHeight: 1.5, letterSpacing: '.04em' }}>
            {lag && <div>LAGGING SECTOR <b style={{ color: '#0f172a' }}>{lag[0]}</b> <b className="sm-dn">{lag[1].toFixed(2)}%</b></div>}
            {lead && <div>LEADING SECTOR <b style={{ color: '#0f172a' }}>{lead[0]}</b> <b className="sm-up">+{lead[1].toFixed(2)}%</b></div>}
          </div>
          <div style={{ textAlign: 'right', lineHeight: 1 }}>
            <div className="sm-up" style={{ fontSize: 26, fontWeight: 800 }}>▲ {up.length}</div>
            <div className="sm-dn" style={{ fontSize: 26, fontWeight: 800 }}>▼ {dn.length}</div>
          </div>
        </div>
        <Dots />
      </div>

      <div className="sm-card" style={{ padding: 4, marginTop: 8 }} ref={box}><canvas ref={cv} onClick={onCanvasClick} style={{ cursor: 'pointer', display: 'block' }} /></div>

      <Side title="STRONGEST" arr={up} color="#16a34a" />
      <Side title="WEAKEST" arr={dn} color="#dc2626" />
      <div className="sm-mu" style={{ fontSize: 10.5, marginTop: 10 }}>Curves are each stock's % move from its previous close; the bars on the right rank today's end values and fan into the top and bottom 20. Tap a name to open it. ST = last structure break (BOS = trend continues, CHoCH = trend flips) · OB / FVG = nearest order block / fair value gap · LIQ = previous-day high/low sweep. Educational, not investment advice.</div>
    </div>
  );
}
