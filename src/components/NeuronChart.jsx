import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createChart, ColorType, CrosshairMode, LineStyle } from 'lightweight-charts';

// Interactive candlestick chart (TradingView's open-source lightweight-charts) for the Neuron page:
// history candles + volume, dashed forecast line(s) with BUY/SELL/HOLD markers, OHLC legend on hover.
// Light colours only — the app's dark theme inverts the whole page, canvas included.
const SIG = {
  BUY: { color: '#16a34a', shape: 'arrowUp', position: 'belowBar' },
  SELL: { color: '#dc2626', shape: 'arrowDown', position: 'aboveBar' },
  HOLD: { color: '#d97706', shape: 'circle', position: 'inBar' },
};
const UP = '#16a34a';
const DN = '#dc2626';

// lightweight-charts needs strictly ascending, unique times — sort and de-duplicate (keep last).
const byTime = (rows) => {
  const m = new Map();
  rows.forEach((r) => m.set(r.time, r));
  return [...m.values()].sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
};
const fmt = (n) => (n == null || isNaN(n) ? '—' : Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const vol = (v) => (v >= 1e7 ? (v / 1e7).toFixed(2) + 'Cr' : v >= 1e5 ? (v / 1e5).toFixed(2) + 'L' : v >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : String(Math.round(v)));

// lines: [{ id, name, color, rows: forecast days, markers?: bool, band?: bool }]
export function prepare(hist, lines, compact) {
  const good = (hist || []).filter((h) => h.date && h.close != null);
  const candles = byTime(good.map((h) => ({ time: h.date, open: h.open ?? h.close, high: h.high, low: h.low, close: h.close })));
  const volumes = byTime(
    good.filter((h) => Number(h.volume) > 0).map((h) => ({
      time: h.date,
      value: Number(h.volume),
      color: h.close >= (h.open ?? h.close) ? 'rgba(22,163,74,.35)' : 'rgba(220,38,38,.35)',
    }))
  );
  const last = candles[candles.length - 1];
  const out = (lines || []).map((l) => {
    const rows = l.rows || [];
    const pts = byTime(rows.map((r) => ({ time: r.date, value: r.close })));
    const markers = (l.markers ? rows : [])
      .filter((r) => r.signal?.label)
      .map((r) => {
        const c = SIG[r.signal.label] || SIG.HOLD;
        const pct = r.signal.confidence != null ? ` ${Number(r.signal.confidence).toFixed(0)}%` : '';
        return { time: r.date, position: c.position, color: c.color, shape: c.shape, text: compact ? r.signal.label : r.signal.label + pct };
      })
      .sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
    return {
      ...l,
      bridge: last && pts.length ? [{ time: last.time, value: last.close }, ...pts] : pts,
      markers,
      highs: l.band ? byTime(rows.map((r) => ({ time: r.date, value: r.high }))) : [],
      lows: l.band ? byTime(rows.map((r) => ({ time: r.date, value: r.low }))) : [],
    };
  });
  return { candles, volumes, lines: out, extra: Math.max(0, ...out.map((l) => l.bridge.length - 1)) };
}

export default function NeuronChart({ hist, lines, compact }) {
  const box = useRef(null);
  const chartRef = useRef(null);
  const [showVol, setShowVol] = useState(true);
  const [hover, setHover] = useState(null);
  const data = useMemo(() => prepare(hist, lines, compact), [hist, lines, compact]);
  const hasVol = data.volumes.length > 0;

  useEffect(() => {
    const el = box.current;
    if (!el || !data.candles.length) return undefined;
    const lastCandle = data.candles[data.candles.length - 1];
    const lastVol = data.volumes[data.volumes.length - 1];
    const base = { date: lastCandle.time, o: lastCandle.open, h: lastCandle.high, l: lastCandle.low, c: lastCandle.close, v: lastVol?.time === lastCandle.time ? lastVol.value : null, fc: [] };
    setHover(base);

    const chart = createChart(el, {
      width: el.clientWidth,
      height: compact ? 300 : 400,
      layout: { background: { type: ColorType.Solid, color: '#ffffff' }, textColor: '#475569', fontSize: 11 },
      grid: { vertLines: { color: '#f1f5f9' }, horzLines: { color: '#f1f5f9' } },
      crosshair: { mode: CrosshairMode.Normal },
      rightPriceScale: { borderColor: '#e2e8f0' },
      timeScale: { borderColor: '#e2e8f0', rightOffset: 2 },
      handleScroll: { vertTouchDrag: false }, // vertical swipes still scroll the page on phones
    });
    chartRef.current = chart;

    const candle = chart.addCandlestickSeries({ upColor: UP, downColor: DN, borderVisible: false, wickUpColor: UP, wickDownColor: DN });
    candle.setData(data.candles);

    let volSeries = null;
    if (showVol && hasVol) {
      volSeries = chart.addHistogramSeries({ priceFormat: { type: 'volume' }, priceScaleId: 'volume', lastValueVisible: false, priceLineVisible: false });
      chart.priceScale('volume').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
      chart.priceScale('right').applyOptions({ scaleMargins: { top: 0.06, bottom: 0.22 } });
      volSeries.setData(data.volumes);
    }

    const lineSeries = data.lines.map((l) => {
      const s = chart.addLineSeries({ color: l.color, lineWidth: 2, lineStyle: LineStyle.Dashed, priceLineVisible: false, lastValueVisible: !compact, title: compact ? '' : l.name });
      s.setData(l.bridge);
      if (l.markers.length) s.setMarkers(l.markers);
      if (l.highs.length) {
        const h = chart.addLineSeries({ color: 'rgba(22,163,74,.55)', lineWidth: 1, lineStyle: LineStyle.Dotted, priceLineVisible: false, lastValueVisible: false });
        h.setData(l.highs);
        const lo = chart.addLineSeries({ color: 'rgba(220,38,38,.55)', lineWidth: 1, lineStyle: LineStyle.Dotted, priceLineVisible: false, lastValueVisible: false });
        lo.setData(l.lows);
      }
      return s;
    });

    chart.subscribeCrosshairMove((p) => {
      if (!p.time) { setHover(base); return; }
      const bar = p.seriesData.get(candle);
      const v = volSeries ? p.seriesData.get(volSeries) : null;
      const fc = data.lines
        .map((l, i) => ({ name: l.name, color: l.color, value: p.seriesData.get(lineSeries[i])?.value }))
        .filter((f) => f.value != null);
      if (bar) setHover({ date: String(p.time), o: bar.open, h: bar.high, l: bar.low, c: bar.close, v: v?.value ?? null, fc });
      else if (fc.length) setHover({ date: String(p.time), fc });
      else setHover(base);
    });

    const total = data.candles.length + data.extra;
    chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, total - (compact ? 50 : 90)), to: total + 1 });

    const ro = new ResizeObserver(() => chart.applyOptions({ width: el.clientWidth }));
    ro.observe(el);
    return () => { ro.disconnect(); chart.remove(); chartRef.current = null; };
  }, [data, compact, showVol, hasVol]);

  if (!data.candles.length) return <div style={{ color: '#94a3b8', fontSize: 12 }}>No price history in this forecast.</div>;

  const chip = (on) => ({ border: `1px solid ${on ? '#4f46e5' : '#cbd5e1'}`, background: on ? '#eef2ff' : '#fff', color: on ? '#3730a3' : '#475569', borderRadius: 999, padding: '3px 10px', fontSize: 11, fontWeight: 700, cursor: 'pointer' });
  const mono = { fontFamily: 'ui-monospace,Consolas,monospace' };
  return (
    <div>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center', marginBottom: 8 }}>
        <button style={chip(false)} onClick={() => chartRef.current?.timeScale().fitContent()}>Fit all</button>
        {hasVol && <button style={chip(showVol)} onClick={() => setShowVol((v) => !v)}>Volume</button>}
        {data.lines.length > 1 && data.lines.map((l) => (
          <span key={l.id} style={{ fontSize: 10.5, fontWeight: 700, color: '#475569', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <i style={{ width: 14, height: 0, borderTop: `2px dashed ${l.color}`, display: 'inline-block' }} />{l.name}
          </span>
        ))}
      </div>
      <div style={{ position: 'relative' }}>
        <div ref={box} style={{ width: '100%' }} />
        {hover && (
          <div style={{ position: 'absolute', top: 6, left: 8, zIndex: 5, pointerEvents: 'none', fontSize: 10.5, color: '#334155', background: 'rgba(255,255,255,.88)', borderRadius: 6, padding: '3px 6px', ...mono, maxWidth: '92%' }}>
            <span style={{ color: '#64748b' }}>{hover.date}</span>
            {hover.o != null && (
              <> O <b>{fmt(hover.o)}</b> H <b style={{ color: UP }}>{fmt(hover.h)}</b> L <b style={{ color: DN }}>{fmt(hover.l)}</b> C <b>{fmt(hover.c)}</b>{hover.v != null && <> V <b>{vol(hover.v)}</b></>}</>
            )}
            {(hover.fc || []).map((f) => (
              <span key={f.name} style={{ marginLeft: 6, color: f.color }}>{f.name} <b>{fmt(f.value)}</b></span>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
