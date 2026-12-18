import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createChart, ColorType, CrosshairMode, LineStyle } from 'lightweight-charts';
import { useApp } from '../context/AppContext';
import { resolveAccessToken } from '../services/api';
import { INDEX_OPTS, QUICK_STOCKS } from '../constants/config';
import { loadBars, TFS } from '../smart/smartData';
import { readSmc } from '../smart/smc';
import { ZonesPrimitive } from '../smart/ZonesPrimitive';
import ResearchNote from '../smart/ResearchNote';
import '../smart/smart.css';

const IST = 19800;
const LAYERS = [['st', 'Structure'], ['ob', 'Order block'], ['fvg', 'Fair value gaps'], ['liq', 'Liquidity'], ['vwap', 'VWAP']];

export default function SmartChartPane() {
  const { token, stocks, marketStatus, onTokenExpired } = useApp();
  const accessToken = resolveAccessToken(token);
  const instruments = useMemo(() => [
    ...INDEX_OPTS.map((i) => ({ key: i.key, s: i.name, n: i.name, index: true })),
    ...stocks.map((s) => ({ key: s.key, s: s.s, n: s.n, sec: s.sec })),
  ], [stocks]);

  const [sel, setSel] = useState(null);
  const [q, setQ] = useState('');
  const [tf, setTf] = useState('D');
  const [layers, setLayers] = useState({ st: true, ob: true, fvg: true, liq: true, vwap: true });
  const [data, setData] = useState({ bars: [], daily: [], smc: null });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => { if (!sel && instruments.length) setSel(instruments.find((i) => i.s === 'HDFCBANK') || instruments[0]); }, [instruments, sel]);

  const matches = useMemo(() => {
    const t = q.trim().toUpperCase();
    if (!t) return [];
    return instruments.filter((i) => i.s.toUpperCase().startsWith(t) || (i.n || '').toUpperCase().includes(t)).slice(0, 8);
  }, [q, instruments]);

  // ── load + analyse ──
  const load = useCallback(async (force) => {
    if (!sel || !accessToken) return;
    setBusy(true); setErr('');
    try {
      const ttl = force ? 0 : undefined;
      const [bars, daily] = await Promise.all([loadBars(sel.key, tf, accessToken, onTokenExpired, { ttl }), loadBars(sel.key, 'D', accessToken, onTokenExpired, { ttl })]);
      if (!bars.length) { setData({ bars: [], daily, smc: null }); setErr('No candles returned for this instrument/timeframe.'); }
      else setData({ bars, daily, smc: readSmc(bars, { swing: tf === '1m' ? 3 : tf === 'D' ? 3 : 2, daily: tf === 'D' ? null : daily }) });
    } catch (e) { setErr(e.message === 'TOKEN_EXPIRED' ? 'Token expired — log in again.' : 'Could not load candles: ' + e.message); }
    finally { setBusy(false); }
  }, [sel, tf, accessToken, onTokenExpired]);

  useEffect(() => { load(false); }, [load]);
  useEffect(() => {
    if (!marketStatus?.open || tf === 'D') return undefined;
    const id = setInterval(() => load(true), 30000);
    return () => clearInterval(id);
  }, [load, marketStatus?.open, tf]);

  // ── chart (created once) ──
  const host = useRef(null), ref = useRef({});
  useEffect(() => {
    const el = host.current; if (!el) return undefined;
    const chart = createChart(el, {
      width: Math.max(el.clientWidth, 200), height: 460,
      layout: { background: { type: ColorType.Solid, color: '#ffffff' }, textColor: '#475569', fontSize: 11, attributionLogo: false },
      grid: { vertLines: { color: '#f1f5f9' }, horzLines: { color: '#f1f5f9' } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: '#e2e8f0', scaleMargins: { top: 0.06, bottom: 0.12 } },
      timeScale: { borderColor: '#e2e8f0', rightOffset: 4, timeVisible: true, secondsVisible: false },
      handleScroll: { vertTouchDrag: false },
    });
    const zones = new ZonesPrimitive();
    const candle = chart.addCandlestickSeries({ upColor: '#16a34a', downColor: '#ef4444', borderVisible: false, wickUpColor: '#16a34a', wickDownColor: '#ef4444' });
    candle.attachPrimitive(zones);
    const vwap = chart.addLineSeries({ color: '#7c3aed', lineWidth: 2, priceLineVisible: false, lastValueVisible: false, crosshairMarkerVisible: false });
    ref.current = { chart, candle, vwap, zones, lines: [] };
    const ro = new ResizeObserver(() => chart.applyOptions({ width: Math.max(el.clientWidth, 200) }));
    ro.observe(el);
    return () => { ro.disconnect(); chart.remove(); ref.current = {}; };
  }, []);

  // ── paint data + overlays ──
  useEffect(() => {
    const R = ref.current; if (!R.chart) return;
    const { bars, smc } = data;
    R.chart.applyOptions({ timeScale: { timeVisible: tf !== 'D' } });
    R.candle.setData(bars.map((b) => ({ time: b.t + IST, open: b.o, high: b.h, low: b.l, close: b.c })));
    R.lines.forEach((l) => R.candle.removePriceLine(l)); R.lines = [];
    if (!smc) { R.candle.setMarkers([]); R.zones.setZones([]); R.vwap.setData([]); return; }
    // structure markers
    R.candle.setMarkers(layers.st ? smc.chart.events.map((e) => ({
      time: e.t + IST, position: e.dir === 'bull' ? 'belowBar' : 'aboveBar', shape: e.dir === 'bull' ? 'arrowUp' : 'arrowDown',
      color: e.dir === 'bull' ? '#16a34a' : '#dc2626', text: e.type,
    })) : []);
    // zones
    const z = [];
    if (layers.ob) for (const o of smc.chart.obs) z.push({ t: o.t + IST, lo: o.lo, hi: o.hi, fill: o.dir > 0 ? 'rgba(22,163,74,.12)' : 'rgba(220,38,38,.12)', stroke: o.dir > 0 ? '#16a34a' : '#dc2626', label: `${o.dir > 0 ? 'Bull' : 'Bear'} OB ${o.lo}–${o.hi}` });
    if (layers.fvg) for (const g of smc.chart.fvgs) z.push({ t: g.t + IST, lo: g.lo, hi: g.hi, fill: 'rgba(79,70,229,.10)', stroke: '#4f46e5', label: `FVG ${g.lo}–${g.hi}` });
    R.zones.setZones(z);
    // liquidity lines
    if (layers.liq) {
      const L = smc.liquidity;
      const add = (price, title, color) => { if (price != null) R.lines.push(R.candle.createPriceLine({ price, color, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title })); };
      add(L.pdh, 'PDH', '#ea580c'); add(L.pdl, 'PDL', '#ea580c'); add(L.or_hi, 'OR hi', '#64748b'); add(L.or_lo, 'OR lo', '#64748b');
    }
    // vwap (today's session only)
    const vw = smc.chart.vwap;
    if (layers.vwap && vw && tf !== 'D') {
      const day0 = Math.floor((bars[bars.length - 1].t + IST) / 86400);
      R.vwap.setData(bars.map((b, i) => ({ time: b.t + IST, value: vw[i] })).filter((p, i) => Math.floor((bars[i].t + IST) / 86400) === day0 && Number.isFinite(p.value)));
    } else R.vwap.setData([]);
    R.chart.timeScale().fitContent();
  }, [data, layers, tf]);

  const S = data.smc;
  const last = data.bars[data.bars.length - 1], prev = data.bars[data.bars.length - 2];
  const chg = last && prev ? ((last.c / prev.c - 1) * 100) : null;
  const dirCls = (d) => (d > 0 ? 'sm-up' : 'sm-dn');
  const side = (z) => (z.dist_pct === 0 ? 'price is inside' : `${Math.abs(z.dist_pct)}% ${z.dist_pct > 0 ? 'above' : 'below'}`);

  return (
    <div className="sm-wrap">
      <div className="sm-h">
        <h2>Smart Chart</h2>
        <span className="m">Order blocks, fair-value gaps, structure and liquidity on any stock. Rules are fixed and never repaint.</span>
      </div>

      <div className="sm-bar" style={{ position: 'relative' }}>
        <input className="sm-in" placeholder="Search symbol…" value={q} onChange={(e) => setQ(e.target.value)} />
        {matches.length > 0 && (
          <div className="sm-card" style={{ position: 'absolute', top: 42, left: 0, zIndex: 20, padding: 4, minWidth: 220 }}>
            {matches.map((m) => (
              <div key={m.key} className="sm-row" style={{ padding: '5px 8px', cursor: 'pointer' }} onClick={() => { setSel(m); setQ(''); }}>
                <b>{m.s}</b> <span className="sm-mu">{m.n}</span>
              </div>
            ))}
          </div>
        )}
        {QUICK_STOCKS.slice(0, 6).map((s) => {
          const m = instruments.find((i) => i.s === s);
          return m ? <button key={s} className={'sm-chip' + (sel?.s === s ? ' on' : '')} onClick={() => setSel(m)}>{s}</button> : null;
        })}
      </div>

      <div className="sm-bar">
        {Object.keys(TFS).map((k) => <button key={k} className={'sm-chip' + (tf === k ? ' on' : '')} onClick={() => setTf(k)}>{TFS[k].label}</button>)}
        <span style={{ width: 8 }} />
        {LAYERS.map(([k, l]) => <button key={k} className={'sm-chip' + (layers[k] ? ' on' : '')} onClick={() => setLayers((p) => ({ ...p, [k]: !p[k] }))}>{l}</button>)}
        <button className="sm-chip" onClick={() => load(true)}>{busy ? 'Loading…' : '↻ Refresh'}</button>
      </div>

      {err && <div className="sm-err">{err}</div>}

      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, margin: '4px 0' }}>
        <b style={{ fontSize: 20, color: '#0f172a' }}>{sel?.s || '—'}</b>
        <span className="sm-mu" style={{ fontSize: 12 }}>{sel?.n}{sel?.sec ? ' · ' + sel.sec : ''}</span>
        {last && <b style={{ fontSize: 16 }}>₹{last.c.toLocaleString('en-IN')}</b>}
        {chg != null && <b className={chg >= 0 ? 'sm-up' : 'sm-dn'} style={{ fontSize: 13 }}>{chg >= 0 ? '+' : ''}{chg.toFixed(2)}%</b>}
        {S && <span className={'sm-pill'} style={{ marginLeft: 'auto' }}>Bias: {S.bias}</span>}
      </div>

      <div className="sm-grid two">
        <div>
          <div className="sm-card" style={{ padding: 6 }}><div ref={host} style={{ width: '100%', height: 460 }} /></div>
          {S && S.events_today.length > 0 && tf !== 'D' && (
            <div style={{ marginTop: 8 }}>
              <span className="sm-mu" style={{ fontSize: 10, fontWeight: 800, letterSpacing: '.08em' }}>TODAY </span>
              {S.events_today.map((e, i) => <span key={i} className="sm-pill">{e.time} {e.text}</span>)}
            </div>
          )}
        </div>

        <div className="sm-card">
          {!S && <div className="sm-row sm-mu">{busy ? 'Loading…' : 'Not enough candles for a read (needs 30+).'}</div>}
          {S && (<>
            <h3>Structure</h3>
            {S.structure
              ? <div className="sm-row"><b className={dirCls(S.structure.dir === 'bull' ? 1 : -1)}>{S.structure.type} {S.structure.dir === 'bull' ? 'up' : 'down'}</b> · {S.structure.time} · {S.structure.dir === 'bull' ? 'closed above' : 'closed below'} {S.structure.level} · {S.breaksToday} break{S.breaksToday === 1 ? '' : 's'} {tf === 'D' ? 'on the last day' : 'today'}</div>
              : <div className="sm-row sm-mu">No structure break yet.</div>}
            <h3 style={{ marginTop: 10 }}>Zones · order blocks</h3>
            {S.orderBlocks.length ? S.orderBlocks.map((o, i) => <div key={i} className="sm-row"><b className={dirCls(o.dir)}>{o.dir > 0 ? 'Bull' : 'Bear'}</b> {o.lo}–{o.hi} · {o.tested ? 'tested' : "price hasn't come back yet"} · {side(o)}</div>) : <div className="sm-row sm-mu">None open.</div>}
            <h3 style={{ marginTop: 10 }}>Zones · fair value gaps</h3>
            {S.fvgs.length ? S.fvgs.map((g, i) => <div key={i} className="sm-row"><b className={dirCls(g.dir)}>{g.dir > 0 ? 'Bull' : 'Bear'}</b> {g.lo}–{g.hi} · {g.status} · {side(g)}</div>) : <div className="sm-row sm-mu">None open.</div>}
            <h3 style={{ marginTop: 10 }}>Liquidity</h3>
            <div className="sm-row">
              {S.liquidity.pdh != null ? `PDH ${S.liquidity.pdh} · PDL ${S.liquidity.pdl}` : 'No previous-day levels'}
              {S.swept.length ? <div className="sm-mu">Swept: {S.swept.join(', ')}</div> : null}
              {S.liquidity.or_hi != null && tf !== 'D' ? <div className="sm-mu">Opening range {S.liquidity.or_lo}–{S.liquidity.or_hi}</div> : null}
            </div>
            {S.vwap != null && (<>
              <h3 style={{ marginTop: 10 }}>Order flow</h3>
              <div className="sm-row">{S.buyersPct != null ? `Buyers ${S.buyersPct}% (volume on up candles today) · ` : ''}VWAP {S.vwap} · price {S.price >= S.vwap ? 'above' : 'below'}</div>
            </>)}
          </>)}
        </div>
      </div>

      {sel && <ResearchNote inst={sel} daily={data.daily} token={accessToken} onExp={onTokenExpired} />}
      <div className="sm-mu" style={{ fontSize: 10.5, marginTop: 10 }}>Educational, rules-based reading of price. Not investment advice.</div>
    </div>
  );
}
