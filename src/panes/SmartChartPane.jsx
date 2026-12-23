import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createChart, ColorType, CrosshairMode, LineStyle } from 'lightweight-charts';
import { useApp } from '../context/AppContext';
import { resolveAccessToken } from '../services/api';
import { useMarketFeed } from '../hooks/useMarketFeed';
import { INDEX_OPTS, QUICK_STOCKS } from '../constants/config';
import { loadBars, loadSession5, loadQuotes, TFS } from '../smart/smartData';
import { readSmc, istDay } from '../smart/smc';
import { applyTick, dailyFromIntraday } from '../smart/live';
import { useSwing } from '../smart/useSwing';
import { tradeStats, swingMarkers } from '../smart/swingView';
import { STRATS, EXITS, EXIT_NAMES } from '../smart/swingEngine';
import { ZonesPrimitive } from '../smart/ZonesPrimitive';
import ResearchNote from '../smart/ResearchNote';
import '../smart/smart.css';

const IST = 19800;
const LAYERS = [['st', 'Structure'], ['ob', 'Order block'], ['fvg', 'Fair value gaps'], ['liq', 'Liquidity'], ['vwap', 'VWAP']];
const swingFor = (tf) => (tf === '1m' || tf === 'D' ? 3 : 2);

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
  const [swingOn, setSwingOn] = useState(false);
  const [strat, setStrat] = useState('VCP tightening break');
  const [exitMode, setExitMode] = useState('rr3_40');
  const [err, setErr] = useState('');
  const barsRef = useRef([]);

  useEffect(() => { if (!sel && instruments.length) setSel(instruments.find((i) => i.s === 'HDFCBANK') || instruments[0]); }, [instruments, sel]);

  // ── live ticks (the app's shared WebSocket; falls back to polling) ──
  const feedKeys = useMemo(() => (sel ? [sel.key] : []), [sel]);
  const { lastPrices, connected, wsMode } = useMarketFeed(accessToken, feedKeys, !!sel, { pollFallback: true, mode: 'ltpc' });
  const live = sel ? lastPrices[sel.key] : null;

  // When the WebSocket is not delivering (feed in polling mode, or no tick for 8s), poll just this one symbol every 4s.
  const tickAt = useRef(0);
  const [polled, setPolled] = useState(null);
  const [, setNow] = useState(0);
  useEffect(() => { if (live?.ltp) tickAt.current = Date.now(); }, [live?.ltp]);
  useEffect(() => {
    if (!sel || !accessToken || !marketStatus?.open) return undefined;
    let off = false;
    const run = async () => {
      if (wsMode !== 'poll' && Date.now() - tickAt.current < 8000) return;
      try { const q = (await loadQuotes([sel.key], accessToken, onTokenExpired))[sel.key]; if (q && !off) setPolled({ ltp: q.ltp, prev: q.prev, t: Date.now() }); } catch { /* next round */ }
    };
    run(); const id = setInterval(run, 4000);
    return () => { off = true; clearInterval(id); };
  }, [sel, accessToken, marketStatus?.open, wsMode, onTokenExpired]);
  useEffect(() => { if (!marketStatus?.open) return undefined; const id = setInterval(() => setNow((n) => n + 1), 1000); return () => clearInterval(id); }, [marketStatus?.open]);
  const polledFresh = polled && polled.t > tickAt.current && polled.ltp > 0;
  const curLtp = polledFresh ? polled.ltp : live?.ltp;
  const lastAt = polledFresh ? polled.t : tickAt.current;

  const swing = useSwing(sel, accessToken, onTokenExpired, swingOn && tf === 'D');
  const swingTrades = useMemo(() => (swing.status === 'ready' ? swing.trades.filter((t) => t.strat === strat && t.exit === exitMode) : []), [swing, strat, exitMode]);
  const swingSummary = useMemo(() => tradeStats(swingTrades), [swingTrades]);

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
      const [bars0, daily0] = await Promise.all([loadBars(sel.key, tf, accessToken, onTokenExpired, { ttl }), loadBars(sel.key, 'D', accessToken, onTokenExpired, { ttl })]);
      let bars = bars0, daily = daily0;
      // Upstox's daily history stops at yesterday: build today's candle from today's intraday bars
      const todayIst = istDay(Date.now() / 1000);
      if (daily.length && istDay(daily[daily.length - 1].t) < todayIst) {
        const s5 = await loadSession5(sel.key, accessToken, onTokenExpired, ttl).catch(() => []);
        const tb = dailyFromIntraday(s5);
        if (tb && istDay(tb.t) === todayIst) { daily = [...daily, tb]; if (tf === 'D') bars = daily; }
      }
      barsRef.current = bars;
      if (!bars.length) { setData({ bars: [], daily, smc: null }); setErr('No candles returned for this instrument/timeframe.'); }
      else {
        setData({ bars, daily, smc: readSmc(bars, { swing: swingFor(tf), daily: tf === 'D' ? null : daily }) });
        if (bars0.intraErr && tf !== 'D') setErr("Today's candles could not be loaded (" + bars0.intraErr + '). Showing history; live ticks still update the last candle.');
      }
    } catch (e) { setErr(e.message === 'TOKEN_EXPIRED' ? 'Token expired — log in again.' : 'Could not load candles: ' + e.message); }
    finally { setBusy(false); }
  }, [sel, tf, accessToken, onTokenExpired]);

  useEffect(() => { load(false); }, [load]);
  useEffect(() => {
    if (!marketStatus?.open) return undefined;
    const id = setInterval(() => load(true), 30000);
    return () => clearInterval(id);
  }, [load, marketStatus?.open]);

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
    ref.current = { chart, candle, vwap, zones, lines: [], fitKey: '' };
    const ro = new ResizeObserver(() => chart.applyOptions({ width: Math.max(el.clientWidth, 200) }));
    ro.observe(el);
    return () => { ro.disconnect(); chart.remove(); ref.current = {}; };
  }, []);

  // ── paint data + overlays ──
  useEffect(() => {
    const R = ref.current; if (!R.chart) return;
    const { bars, smc } = data;
    const isD = tf === 'D';
    R.chart.applyOptions({ timeScale: { timeVisible: !isD } });
    R.candle.setData(bars.map((b) => ({ time: b.t + IST, open: b.o, high: b.h, low: b.l, close: b.c })));
    R.lines.forEach((l) => R.candle.removePriceLine(l)); R.lines = [];
    if (!smc) { R.candle.setMarkers([]); R.zones.setZones([]); R.vwap.setData([]); return; }
    const stM = layers.st ? smc.chart.events.map((e) => ({
      time: e.t + IST, position: e.dir === 'bull' ? 'belowBar' : 'aboveBar', shape: e.dir === 'bull' ? 'arrowUp' : 'arrowDown',
      color: e.dir === 'bull' ? '#16a34a' : '#dc2626', text: e.type,
    })) : [];
    let swM = [];
    if (isD && swingOn && swingTrades.length) {
      const tByDate = new Map(bars.map((b) => [new Date((b.t + IST) * 1000).toISOString().slice(0, 10), b.t]));
      swM = swingMarkers(swingTrades, tByDate, IST);
    }
    R.candle.setMarkers([...stM, ...swM].sort((a, b) => a.time - b.time));
    const z = [];
    if (layers.ob) for (const o of smc.chart.obs) z.push({ t: o.t + IST, lo: o.lo, hi: o.hi, fill: o.dir > 0 ? 'rgba(22,163,74,.12)' : 'rgba(220,38,38,.12)', stroke: o.dir > 0 ? '#16a34a' : '#dc2626', label: `${o.dir > 0 ? 'Bull' : 'Bear'} OB ${o.lo}–${o.hi}` });
    if (layers.fvg) for (const g of smc.chart.fvgs) z.push({ t: g.t + IST, lo: g.lo, hi: g.hi, fill: 'rgba(79,70,229,.10)', stroke: '#4f46e5', label: `FVG ${g.lo}–${g.hi}` });
    R.zones.setZones(z);
    if (layers.liq) {
      const L = smc.liquidity;
      const add = (price, title, color) => { if (price != null) R.lines.push(R.candle.createPriceLine({ price, color, lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title })); };
      add(L.pdh, isD ? 'Prev high' : 'PDH', '#ea580c'); add(L.pdl, isD ? 'Prev low' : 'PDL', '#ea580c');
      if (!isD) { add(L.or_hi, 'OR hi', '#64748b'); add(L.or_lo, 'OR lo', '#64748b'); }
    }
    // today's swing setup: where the system would buy, stop and take profit
    const su = isD && swingOn && swing.status === 'ready' ? swing.setup : null;
    if (su) {
      const add2 = (price, title, color) => { if (price != null) R.lines.push(R.candle.createPriceLine({ price, color, lineWidth: 2, lineStyle: LineStyle.Solid, axisLabelVisible: true, title })); };
      add2(su.entry ?? su.trigger, su.state === 'TRIGGERED' ? 'Buy' : 'Trigger', '#2563eb'); add2(su.stop, 'Stop', '#dc2626'); add2(su.target, 'Target 3R', '#16a34a');
    }
    const vw = smc.chart.vwap;
    if (layers.vwap && vw && !isD) {
      const day0 = istDay(bars[bars.length - 1].t);
      R.vwap.setData(bars.map((b, i) => ({ time: b.t + IST, value: vw[i] })).filter((p, i) => istDay(bars[i].t) === day0 && Number.isFinite(p.value)));
    } else R.vwap.setData([]);
    const fk = (sel?.key || '') + '|' + tf;
    if (R.fitKey !== fk) { R.chart.timeScale().fitContent(); R.fitKey = fk; } // keep the user's zoom on refresh
  }, [data, layers, tf, sel, swingOn, swing, swingTrades]);

  // ── every live tick moves the last candle (no reload) ──
  useEffect(() => {
    const R = ref.current; const bars = barsRef.current;
    if (!R.candle || !curLtp || !bars.length) return;
    const r = applyTick(bars, curLtp, Date.now() / 1000, tf);
    if (!r) return;
    const b = r.bar;
    R.candle.update({ time: b.t + IST, open: b.o, high: b.h, low: b.l, close: b.c });
    if (r.isNew) barsRef.current = [...bars, b]; else barsRef.current = [...bars.slice(0, -1), b];
  }, [curLtp, tf]); // eslint-disable-line

  const S = data.smc;
  const isD = tf === 'D';
  const lastClose = data.bars[data.bars.length - 1]?.c;
  const ltp = curLtp || lastClose;
  const todayIst = istDay(Date.now() / 1000);
  const prevClose = (wsMode !== 'poll' && live?.cp > 0) ? live.cp : polled?.prev > 0 ? polled.prev : [...data.daily].reverse().find((b) => istDay(b.t) < todayIst)?.c;
  const chg = ltp && prevClose ? (ltp / prevClose - 1) * 100 : null;
  const isLive = !!curLtp && marketStatus?.open;
  const ageS = lastAt ? Math.max(0, Math.round((Date.now() - lastAt) / 1000)) : null;
  const dirCls = (d) => (d > 0 ? 'sm-up' : 'sm-dn');
  const side = (z) => (z.dist_pct === 0 ? 'price is inside' : `${Math.abs(z.dist_pct)}% ${z.dist_pct > 0 ? 'above' : 'below'}`);
  const stTime = S?.structure ? (isD ? new Date((S.structure.t + IST) * 1000).toISOString().slice(0, 10) : S.structure.time) : '';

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
        {tf === 'D' && !sel?.index && <button className={'sm-chip' + (swingOn ? ' on' : '')} onClick={() => setSwingOn((v) => !v)}>Swing trades</button>}
        <button className="sm-chip" onClick={() => load(true)}>{busy ? 'Loading…' : '↻ Refresh'}</button>
      </div>

      {err && <div className="sm-err">{err}</div>}

      <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, margin: '4px 0', flexWrap: 'wrap' }}>
        <b style={{ fontSize: 20, color: '#0f172a' }}>{sel?.s || '—'}</b>
        <span className="sm-mu" style={{ fontSize: 12 }}>{sel?.n}{sel?.sec ? ' · ' + sel.sec : ''}</span>
        {ltp != null && <b style={{ fontSize: 16 }}>₹{ltp.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</b>}
        {chg != null && <b className={chg >= 0 ? 'sm-up' : 'sm-dn'} style={{ fontSize: 13 }}>{chg >= 0 ? '+' : ''}{chg.toFixed(2)}%</b>}
        <span className="sm-pill" style={{ background: isLive ? '#dcfce7' : '#f1f5f9', color: isLive ? '#15803d' : '#64748b' }}>{isLive ? `● LIVE · ${polledFresh ? 'polling 4s' : wsMode === 'poll' ? 'polling 15s' : connected ? 'WebSocket' : 'connecting'}${ageS != null ? ` · ${ageS}s ago` : ''}` : marketStatus?.open ? '… waiting for tick' : 'Market closed · last close'}</span>
        {S && <span className="sm-pill" style={{ marginLeft: 'auto' }}>Bias: {S.bias}</span>}
      </div>

      <div className="sm-grid two">
        <div>
          <div className="sm-card" style={{ padding: 6 }}><div ref={host} style={{ width: '100%', height: 460 }} /></div>
          {S && S.events_today.length > 0 && !isD && (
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
              ? <div className="sm-row"><b className={dirCls(S.structure.dir === 'bull' ? 1 : -1)}>{S.structure.type} {S.structure.dir === 'bull' ? 'up' : 'down'}</b> · {stTime} · {S.structure.dir === 'bull' ? 'closed above' : 'closed below'} {S.structure.level}{isD ? '' : ` · ${S.breaksToday} break${S.breaksToday === 1 ? '' : 's'} today`}</div>
              : <div className="sm-row sm-mu">No structure break yet.</div>}
            <h3 style={{ marginTop: 10 }}>Zones · order blocks</h3>
            {S.orderBlocks.length ? S.orderBlocks.map((o, i) => <div key={i} className="sm-row"><b className={dirCls(o.dir)}>{o.dir > 0 ? 'Bull' : 'Bear'}</b> {o.lo}–{o.hi} · {o.tested ? 'tested' : "price hasn't come back yet"} · {side(o)}</div>) : <div className="sm-row sm-mu">None open.</div>}
            <h3 style={{ marginTop: 10 }}>Zones · fair value gaps</h3>
            {S.fvgs.length ? S.fvgs.map((g, i) => <div key={i} className="sm-row"><b className={dirCls(g.dir)}>{g.dir > 0 ? 'Bull' : 'Bear'}</b> {g.lo}–{g.hi} · {g.status} · {side(g)}</div>) : <div className="sm-row sm-mu">None open.</div>}
            <h3 style={{ marginTop: 10 }}>Liquidity</h3>
            <div className="sm-row">
              {S.liquidity.pdh != null ? `${isD ? 'Previous candle' : 'PDH'} high ${S.liquidity.pdh} · low ${S.liquidity.pdl}` : 'No previous-day levels'}
              {!isD && S.swept.length ? <div className="sm-mu">Swept: {S.swept.join(', ')}</div> : null}
              {S.liquidity.or_hi != null && !isD ? <div className="sm-mu">Opening range {S.liquidity.or_lo}–{S.liquidity.or_hi}</div> : null}
            </div>
            {S.vwap != null && !isD && (<>
              <h3 style={{ marginTop: 10 }}>Order flow</h3>
              <div className="sm-row">{S.buyersPct != null ? `Buyers ${S.buyersPct}% (volume on up candles today) · ` : ''}VWAP {S.vwap} · price {S.price >= S.vwap ? 'above' : 'below'}</div>
            </>)}
          </>)}
        </div>
      </div>

      {swingOn && tf === 'D' && (
        <div className="sm-card" style={{ marginTop: 12 }}>
          <h3>Swing system · {sel?.s}</h3>
          <div className="sm-bar" style={{ marginTop: 0 }}>
            <select className="sm-in" style={{ minWidth: 0 }} value={strat} onChange={(e) => setStrat(e.target.value)}>{STRATS.map((x) => <option key={x}>{x}</option>)}</select>
            <select className="sm-in" style={{ minWidth: 0 }} value={exitMode} onChange={(e) => setExitMode(e.target.value)}>{EXITS.map((x) => <option key={x} value={x}>{EXIT_NAMES[x]}</option>)}</select>
          </div>
          {swing.status === 'loading' && <div className="sm-row sm-mu">Testing 5 years of this stock…</div>}
          {swing.status === 'index' && <div className="sm-row sm-mu">Swing trades need a stock with volume, not an index.</div>}
          {swing.status === 'short' && <div className="sm-row sm-mu">Only {swing.bars} daily candles are available for this stock, and the test needs about 400.</div>}
          {swing.status === 'error' && <div className="sm-err">{swing.msg}</div>}
          {swing.status === 'ready' && (<>
            {swing.setup ? (
              <div className="sm-row"><b className={swing.setup.state === 'TRIGGERED' ? 'sm-up' : ''}>{swing.setup.state === 'TRIGGERED' ? 'VCP system fired at the last close: buy next open' : 'VCP system: setup forming'}</b>
                {' '}· {swing.setup.state === 'TRIGGERED' ? 'entry' : 'trigger'} {swing.setup.entry ?? swing.setup.trigger} · stop <span className="sm-dn">{swing.setup.stop}</span> · target 3R <span className="sm-up">{swing.setup.target}</span> · risk {swing.setup.riskPct}%
                <div className="sm-mu" style={{ fontSize: 11 }}>As of {swing.asOf}. Lines are drawn on the chart.</div></div>
            ) : <div className="sm-row sm-mu">The VCP system has no setup on this stock at the last close ({swing.asOf}).</div>}
            {swingSummary ? (
              <div className="sm-row" style={{ marginTop: 6 }}>On this stock, 5 years: <b>{swingSummary.n}</b> trades · win {swingSummary.win}% · avg <b className={swingSummary.avgNet >= 0 ? 'sm-up' : 'sm-dn'}>{swingSummary.avgNet > 0 ? '+' : ''}{swingSummary.avgNet}%</b> after costs ({swingSummary.avgR}R) · held {swingSummary.avgDays} days · best +{swingSummary.best}% · worst {swingSummary.worst}%</div>
            ) : <div className="sm-row sm-mu" style={{ marginTop: 6 }}>This strategy never triggered on this stock in the period.</div>}
            <div className="sm-mu" style={{ fontSize: 10.5, marginTop: 6 }}>Blue arrow = buy at the next open, dot = exit with the net %. One stock is a small sample: the Swing Lab page tests the whole universe. Educational, not advice.</div>
          </>)}
        </div>
      )}

      {sel && <ResearchNote inst={sel} daily={data.daily} token={accessToken} onExp={onTokenExpired} />}
      <div className="sm-mu" style={{ fontSize: 10.5, marginTop: 10 }}>Educational, rules-based reading of price. Not investment advice.</div>
    </div>
  );
}
