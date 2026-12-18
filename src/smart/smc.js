// ── Smart-money engine (BOS / CHoCH, order blocks, fair-value gaps, liquidity, VWAP) ──
// Pure functions, no React, no network. Ported from Market Lab (sm/structure.py + sm/smc.py).
// Bars are ascending: { t (epoch seconds), o, h, l, c, v }. Rules never repaint: a swing is only
// used n bars after it forms.

const IST_OFF = 19800; // seconds
export const istDay = (t) => Math.floor((t + IST_OFF) / 86400);
export const istMin = (t) => Math.floor(((t + IST_OFF) % 86400) / 60); // minutes since 00:00 IST
export const hm = (t) => {
  const m = istMin(t);
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
};

// Upstox candles are [iso, o, h, l, c, v, oi], newest first → ascending bars.
export function toBars(candles) {
  const out = [];
  for (const c of candles || []) {
    const t = Math.floor(new Date(c[0]).getTime() / 1000);
    if (!Number.isFinite(t)) continue;
    out.push({ t, o: +c[1], h: +c[2], l: +c[3], c: +c[4], v: +c[5] || 0 });
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

export function atrSeries(bars, n = 14) {
  const out = new Array(bars.length).fill(NaN);
  let prev = NaN;
  for (let i = 0; i < bars.length; i++) {
    const pc = i ? bars[i - 1].c : bars[i].c;
    const tr = Math.max(bars[i].h - bars[i].l, Math.abs(bars[i].h - pc), Math.abs(bars[i].l - pc));
    prev = Number.isNaN(prev) ? tr : prev + (tr - prev) / n;
    out[i] = prev;
  }
  return out;
}

// Fractal pivots: a high higher than the n bars each side (mirror for lows).
export function swings(bars, n = 3) {
  const out = [];
  for (let i = n; i < bars.length - n; i++) {
    let isH = true, isL = true;
    for (let j = i - n; j <= i + n; j++) {
      if (bars[j].h > bars[i].h) isH = false;
      if (bars[j].l < bars[i].l) isL = false;
    }
    if (isH) out.push({ i, kind: 'H', price: bars[i].h, t: bars[i].t, conf: i + n });
    if (isL) out.push({ i, kind: 'L', price: bars[i].l, t: bars[i].t, conf: i + n });
  }
  return out;
}

export function labelSwings(sw) {
  const last = { H: null, L: null };
  return sw.map((s) => {
    const prev = last[s.kind];
    let label = s.kind;
    if (prev != null) label = s.kind === 'H' ? (s.price > prev ? 'HH' : 'LH') : (s.price > prev ? 'HL' : 'LL');
    last[s.kind] = s.price;
    return { ...s, label };
  });
}

// A close beyond the last confirmed swing is a break: with the running trend = BOS, against it = CHoCH.
export function structureEvents(bars, sw) {
  const events = [];
  let trend = 0, hi = null, lo = null, usedHi = null, usedLo = null, j = 0;
  const sorted = [...sw].sort((a, b) => a.conf - b.conf);
  for (let i = 0; i < bars.length; i++) {
    while (j < sorted.length && sorted[j].conf <= i) {
      if (sorted[j].kind === 'H') hi = sorted[j]; else lo = sorted[j];
      j++;
    }
    const c = bars[i].c;
    if (hi && c > hi.price && usedHi !== hi.i) {
      events.push({ i, t: bars[i].t, type: trend < 0 ? 'CHoCH' : 'BOS', dir: 'bull', level: hi.price });
      trend = 1; usedHi = hi.i;
    } else if (lo && c < lo.price && usedLo !== lo.i) {
      events.push({ i, t: bars[i].t, type: trend > 0 ? 'CHoCH' : 'BOS', dir: 'bear', level: lo.price });
      trend = -1; usedLo = lo.i;
    }
  }
  return { events, trend };
}

// Three-candle gaps, tracked until price trades back into (touched) or through (filled) them.
export function fvgs(bars, lookback = 300) {
  const off = Math.max(0, bars.length - lookback);
  const d = bars.slice(off);
  const out = [];
  for (let i = 2; i < d.length; i++) {
    if (d[i].l > d[i - 2].h) out.push({ dir: 1, lo: d[i - 2].h, hi: d[i].l, i });
    else if (d[i].h < d[i - 2].l) out.push({ dir: -1, lo: d[i].h, hi: d[i - 2].l, i });
  }
  for (const g of out) {
    let touched = false, filled = false;
    for (let k = g.i + 1; k < d.length; k++) {
      if (g.dir > 0) { if (d[k].l <= g.hi) touched = true; if (d[k].l <= g.lo) filled = true; }
      else { if (d[k].h >= g.lo) touched = true; if (d[k].h >= g.hi) filled = true; }
    }
    g.touched = touched; g.filled = filled; g.t = d[g.i].t; g.bar = g.i + off;
    g.status = filled ? 'filled' : touched ? 'touched, not filled' : 'untouched';
  }
  return out;
}

// For every structure break: the last opposite-colour candle before the move that broke it.
export function orderBlocks(bars, events, lookback = 300) {
  const off = Math.max(0, bars.length - lookback);
  const d = bars.slice(off);
  const out = [];
  for (const e of events) {
    const k = e.i - off;
    if (k < 1) continue;
    const s = e.dir === 'bull' ? 1 : -1;
    let j = -1;
    for (let m = k - 1; m > Math.max(k - 15, 0); m--) {
      if (s > 0 ? d[m].c < d[m].o : d[m].c > d[m].o) { j = m; break; }
    }
    if (j < 0) continue;
    const ob = { dir: s, lo: d[j].l, hi: d[j].h, t: d[j].t, formedT: d[k].t, type: e.type, bar: j + off, formedBar: e.i };
    let tested = false, broken = false;
    for (let m = k + 1; m < d.length; m++) {
      if (s > 0 ? d[m].l <= ob.hi : d[m].h >= ob.lo) tested = true;
      if (s > 0 ? d[m].c < ob.lo : d[m].c > ob.hi) broken = true;
    }
    ob.tested = tested; ob.broken = broken;
    out.push(ob);
  }
  return out;
}

// Per-IST-day VWAP; null when there is no volume (indices).
export function vwapSeries(bars) {
  if (!bars.some((b) => b.v > 0)) return null;
  const out = new Array(bars.length).fill(NaN);
  let day = -1, pv = 0, vv = 0;
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i], dd = istDay(b.t);
    if (dd !== day) { day = dd; pv = 0; vv = 0; }
    pv += ((b.h + b.l + b.c) / 3) * b.v; vv += b.v;
    out[i] = vv ? pv / vv : NaN;
  }
  return out;
}

const r2 = (x) => Math.round(x * 100) / 100;

// Everything the side panel and chart overlays need for one frame. `daily` (ascending daily bars)
// is optional and gives a more exact PDH/PDL than the intraday frame alone.
export function readSmc(bars, { swing = 2, daily = null } = {}) {
  if (!bars || bars.length < 30) return null;
  const atr = atrSeries(bars);
  const sw = labelSwings(swings(bars, swing));
  const { events, trend } = structureEvents(bars, sw);
  const last = bars[bars.length - 1].c;
  const lastDay = istDay(bars[bars.length - 1].t);
  const todayIdx = bars.findIndex((b) => istDay(b.t) === lastDay);
  const today = bars.slice(todayIdx);
  const tev = events.filter((e) => e.i >= todayIdx);
  const le = events[events.length - 1] || null;

  const obsAll = orderBlocks(bars, events);
  const obs = obsAll.filter((x) => !x.broken);
  const fvAll = fvgs(bars);
  const fv = fvAll.filter((x) => !x.filled);
  const near = (zs) => [...zs].sort((a, b) => Math.abs((a.lo + a.hi) / 2 - last) - Math.abs((b.lo + b.hi) / 2 - last)).slice(0, 3);
  const dist = (z) => r2(((last > z.hi ? z.hi : last < z.lo ? z.lo : last) / last - 1) * 100);
  const fmt = (z) => ({ ...z, lo: r2(z.lo), hi: r2(z.hi), dist_pct: dist(z) });

  // liquidity
  const liq = {};
  const dd = daily && daily.length >= 2 ? daily.filter((b) => istDay(b.t) < lastDay) : [];
  if (dd.length) { const p = dd[dd.length - 1]; liq.pdh = p.h; liq.pdl = p.l; liq.pdc = p.c; }
  else {
    const prevDays = [...new Set(bars.map((b) => istDay(b.t)))].filter((x) => x < lastDay);
    if (prevDays.length) {
      const pd = bars.filter((b) => istDay(b.t) === prevDays[prevDays.length - 1]);
      liq.pdh = Math.max(...pd.map((b) => b.h)); liq.pdl = Math.min(...pd.map((b) => b.l)); liq.pdc = pd[pd.length - 1].c;
    }
  }
  const orng = today.filter((b) => istMin(b.t) - 555 < 15);
  if (orng.length) { liq.or_hi = Math.max(...orng.map((b) => b.h)); liq.or_lo = Math.min(...orng.map((b) => b.l)); }
  const swept = [];
  for (const [k, side] of [['pdh', 1], ['pdl', -1]]) {
    if (liq[k] == null) continue;
    const hit = today.find((b) => (side > 0 ? b.h > liq[k] : b.l < liq[k]));
    if (hit) swept.push({ k: k.toUpperCase(), t: hit.t });
  }

  const vw = vwapSeries(bars);
  const out = {
    price: last, atr: r2(atr[atr.length - 1]),
    bias: trend > 0 ? 'bullish' : trend < 0 ? 'bearish' : 'neutral',
    structure: le ? { type: le.type, dir: le.dir, level: r2(le.level), time: hm(le.t), t: le.t, today: le.i >= todayIdx } : null,
    breaksToday: tev.length,
    orderBlocks: near(obs).map(fmt), fvgs: near(fv).map(fmt),
    liquidity: Object.fromEntries(Object.entries(liq).map(([k, v]) => [k, r2(v)])),
    swept: swept.map((s) => `${s.k} ${hm(s.t)}`),
    swings: sw, events,
    chart: { events: events.slice(-40), obs: obs.slice(-6).map(fmt), fvgs: fv.slice(-8).map(fmt), vwap: vw },
  };
  if (vw) {
    out.vwap = r2(vw[vw.length - 1]);
    const up = today.filter((b) => b.c >= b.o).reduce((s, b) => s + b.v, 0);
    const tot = today.reduce((s, b) => s + b.v, 0);
    out.buyersPct = tot ? Math.round((up / tot) * 100) : null;
  }

  // the day's events, in order
  const evs = [];
  if (liq.pdc != null && today.length) {
    const gap = (today[0].o / liq.pdc - 1) * 100;
    if (Math.abs(gap) >= 0.2) {
      evs.push({ t: today[0].t, text: `Gap ${gap > 0 ? 'up' : 'down'} ${gap > 0 ? '+' : ''}${gap.toFixed(1)}%` });
      const fill = today.find((b) => (gap > 0 ? b.l <= liq.pdc : b.h >= liq.pdc));
      if (fill) evs.push({ t: fill.t, text: 'Gap filled' });
    }
  }
  for (const e of tev) evs.push({ t: e.t, text: `${e.type} ${e.dir === 'bull' ? 'up' : 'down'}` });
  for (const z of fvAll) if (z.bar >= todayIdx) evs.push({ t: z.t, text: `FVG formed (${z.dir > 0 ? 'bull' : 'bear'})` });
  for (const z of obsAll) if (z.formedBar >= todayIdx) evs.push({ t: z.formedT, text: `Order block formed (${z.dir > 0 ? 'bull' : 'bear'})` });
  for (const s of swept) evs.push({ t: s.t, text: `${s.k} swept` });
  evs.sort((a, b) => a.t - b.t);
  const gaps = evs.filter((x) => x.text.startsWith('Gap'));
  const rest = evs.filter((x) => !x.text.startsWith('Gap'));
  out.events_today = [...gaps, ...rest.slice(-(16 - gaps.length))].map((x) => ({ time: hm(x.t), text: x.text }));
  return out;
}

// Short plain-words line for a stock tile: "ST BOS ↑ 13:00 · OB 0.8% below · FVG 0% above".
export function tileLine(s) {
  if (!s) return '';
  const st = s.structure ? `${s.structure.type} ${s.structure.dir === 'bull' ? '↑' : '↓'} ${s.structure.time}` : '—';
  const ob = s.orderBlocks[0], fv = s.fvgs[0];
  const side = (z) => (z.dist_pct === 0 ? 'inside' : `${Math.abs(z.dist_pct)}% ${z.dist_pct > 0 ? 'above' : 'below'}`);
  return { st, ob: ob ? side(ob) : '—', fvg: fv ? side(fv) : '—', liq: s.swept.length ? s.swept.join(' + ') : 'not swept' };
}
