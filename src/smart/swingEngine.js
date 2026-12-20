// ── Swing Lab engine: 23 daily-bar strategies × 7 exits, delivery costs, portfolio simulation ──
// Ported from Market Lab (lab/swing.py, swing_pf.py, swing_an.py). Pure JS so it runs in Node (GitHub
// Action) and is unit-tested. Rules: signal at a day's close, entry at the NEXT open, stop fixed before
// entry, exits checked day by day (a gap through the stop fills at the open), full delivery costs, longs only.

const N = NaN;
export const shift = (x, k = 1, fill = N) => { const o = new Array(x.length); for (let i = 0; i < x.length; i++) o[i] = i < k ? fill : x[i - k]; return o; };
export const sma = (x, n) => { const o = new Array(x.length).fill(N); let s = 0; for (let i = 0; i < x.length; i++) { s += x[i]; if (i >= n) s -= x[i - n]; if (i >= n - 1) o[i] = s / n; } return o; };
export const ema = (x, n) => { const a = 2 / (n + 1), o = new Array(x.length); o[0] = x[0]; for (let i = 1; i < x.length; i++) o[i] = a * x[i] + (1 - a) * o[i - 1]; return o; };
export const rma = (x, n) => { const a = 1 / n, o = new Array(x.length); o[0] = x[0]; for (let i = 1; i < x.length; i++) o[i] = a * x[i] + (1 - a) * o[i - 1]; return o; };
const roll = (x, n, fn) => { const o = new Array(x.length).fill(N); for (let i = n - 1; i < x.length; i++) { let bad = false; for (let j = i - n + 1; j <= i; j++) if (Number.isNaN(x[j])) { bad = true; break; } if (!bad) o[i] = fn(x, i - n + 1, i); } return o; };
export const rollMax = (x, n) => roll(x, n, (a, s, e) => { let m = -Infinity; for (let j = s; j <= e; j++) if (a[j] > m) m = a[j]; return m; });
export const rollMin = (x, n) => roll(x, n, (a, s, e) => { let m = Infinity; for (let j = s; j <= e; j++) if (a[j] < m) m = a[j]; return m; });
export const rollStd = (x, n) => roll(x, n, (a, s, e) => { let m = 0; for (let j = s; j <= e; j++) m += a[j]; m /= n; let v = 0; for (let j = s; j <= e; j++) v += (a[j] - m) ** 2; return Math.sqrt(v / (n - 1)); });
const fmin = (a, b) => (Number.isNaN(a) ? b : Number.isNaN(b) ? a : Math.min(a, b));

export function supertrend(h, l, c, atr, mult = 3) {
  const n = c.length, up = [], dn = [];
  for (let i = 0; i < n; i++) { const m = (h[i] + l[i]) / 2; up.push(m - mult * atr[i]); dn.push(m + mult * atr[i]); }
  const fu = up.slice(), fd = dn.slice(), d = new Array(n).fill(1);
  for (let i = 1; i < n; i++) {
    fu[i] = c[i - 1] > fu[i - 1] ? Math.max(up[i], fu[i - 1]) : up[i];
    fd[i] = c[i - 1] < fd[i - 1] ? Math.min(dn[i], fd[i - 1]) : dn[i];
    d[i] = c[i] > fd[i - 1] ? 1 : c[i] < fu[i - 1] ? -1 : d[i - 1];
  }
  return [d, d.map((v, i) => (v > 0 ? fu[i] : fd[i]))];
}

// Delivery (CNC) round trip as a fraction: STT 0.1%×2, stamp 0.015%, NSE txn, SEBI, DP charge, GST, slippage 0.05%/side.
export function costFrac(notional = 100000) {
  const brok = 0, stt = 0.002, stamp = 0.00015, txn = 2 * 0.0000297, sebi = 2 * 0.000001, dp = 15.93 / notional, slip = 0.001;
  return brok + stt + stamp + txn + sebi + dp + 0.18 * (brok + txn + sebi + dp) + slip;
}
export const COST = costFrac();

// d: { date:[YYYY-MM-DD], o,h,l,c,v:[…] } ascending. nifty: Map date → { c, sma200, roc63 }.
export function features(d, nifty) {
  const { o, h, l, c, v } = d, n = c.length;
  const f = { o, h, l, c, v, n, date: d.date };
  const pc = shift(c, 1, c[0]);
  const tr = c.map((_, i) => Math.max(h[i] - l[i], Math.abs(h[i] - pc[i]), Math.abs(l[i] - pc[i])));
  f.atr = rma(tr, 14);
  for (const k of [5, 10, 20, 50, 100, 200]) f['sma' + k] = sma(c, k);
  for (const k of [10, 20, 50]) f['ema' + k] = ema(c, k);
  const dl = c.map((x, i) => (i ? x - c[i - 1] : 0));
  for (const k of [2, 14]) {
    const g = rma(dl.map((x) => Math.max(x, 0)), k), ls = rma(dl.map((x) => Math.max(-x, 0)), k);
    f['rsi' + k] = g.map((x, i) => 100 - 100 / (1 + x / Math.max(ls[i], 1e-12)));
  }
  const sd = rollStd(c, 20);
  f.bbu = f.sma20.map((m, i) => m + 2 * sd[i]); f.bbl = f.sma20.map((m, i) => m - 2 * sd[i]);
  f.bbw = sd.map((s, i) => (4 * s) / f.sma20[i]); f.bbwMin = rollMin(f.bbw, 120);
  f.hh20 = shift(rollMax(h, 20)); f.hh55 = shift(rollMax(h, 55)); f.hh252 = shift(rollMax(h, 252));
  f.ll10 = rollMin(l, 10); f.ll20 = rollMin(l, 20);
  f.vavg = shift(sma(v, 50));
  const e12 = ema(c, 12), e26 = ema(c, 26), m = e12.map((x, i) => x - e26[i]);
  f.macd = m; f.macds = ema(m, 9);
  [f.st, f.stl] = supertrend(h, l, c, rma(tr, 10), 3);
  const ph = shift(h, 1, h[0]), pl = shift(l, 1, l[0]);
  const up = h.map((x, i) => x - ph[i]), dn = l.map((x, i) => pl[i] - x);
  const pdm = up.map((u, i) => (u > dn[i] && u > 0 ? u : 0)), mdm = dn.map((q, i) => (q > up[i] && q > 0 ? q : 0));
  const a = f.atr.map((x) => Math.max(x, 1e-12)), rp = rma(pdm, 14), rm = rma(mdm, 14);
  const pdi = rp.map((x, i) => (100 * x) / a[i]), mdi = rm.map((x, i) => (100 * x) / a[i]);
  f.adx = rma(pdi.map((x, i) => (100 * Math.abs(x - mdi[i])) / Math.max(x + mdi[i], 1e-12)), 14); f.pdi = pdi; f.mdi = mdi;
  const rng = h.map((x, i) => x - l[i]), rmin7 = rollMin(rng, 7);
  f.nr7 = rng.map((x, i) => x <= rmin7[i]);
  f.inside = h.map((x, i) => i > 0 && x < h[i - 1] && l[i] > l[i - 1]);
  const roc = (k) => c.map((x, i) => (i >= k ? (x / c[i - k] - 1) * 100 : N));
  f.roc63 = roc(63); f.roc126 = roc(126);
  f.gap = o.map((x, i) => (i ? (x / c[i - 1] - 1) * 100 : N));
  f.chg = c.map((x, i) => (i ? (x / c[i - 1] - 1) * 100 : N));
  const body = c.map((x, i) => Math.abs(x - o[i]));
  f.bullEngulf = c.map((x, i) => i > 0 && x > o[i] && c[i - 1] < o[i - 1] && x >= o[i - 1] && o[i] <= c[i - 1]);
  f.hammer = c.map((x, i) => Math.min(o[i], x) - l[i] >= 2 * body[i] && h[i] - Math.max(o[i], x) <= 0.3 * Math.max(rng[i], 1e-9));
  f.mktUp = d.date.map((dt) => { const q = nifty.get(dt); return !!q && q.c > q.sma200; });
  f.mktRoc63 = d.date.map((dt) => nifty.get(dt)?.roc63 ?? N);
  f.rs63 = f.roc63.map((x, i) => x - f.mktRoc63[i]);
  f.uptrend = c.map((x, i) => x > f.sma200[i] && f.sma50[i] > f.sma200[i] && f.ema20[i] > f.sma50[i]);
  return f;
}

// ── strategies: (f) → { sig:boolean[], stop:number[] } ──
const mk = (f, sigFn, stopFn) => { const sig = new Array(f.n), stop = new Array(f.n); for (let i = 0; i < f.n; i++) { sig[i] = !!sigFn(i); stop[i] = stopFn(i); } return { sig, stop }; };
const S = {
  '20-day breakout': (f) => mk(f, (i) => f.c[i] > f.hh20[i] && f.uptrend[i], (i) => f.c[i] - 2 * f.atr[i]),
  '55-day breakout (Turtle)': (f) => mk(f, (i) => f.c[i] > f.hh55[i] && f.uptrend[i], (i) => f.c[i] - 2.5 * f.atr[i]),
  '52-week high + volume': (f) => mk(f, (i) => f.c[i] > f.hh252[i] && f.v[i] > 1.5 * f.vavg[i], (i) => f.c[i] - 2.5 * f.atr[i]),
  'Pullback to 20 EMA': (f) => mk(f, (i) => f.l[i] <= f.ema20[i] && f.c[i] > f.ema20[i] && f.c[i] > f.o[i] && f.uptrend[i], (i) => fmin(f.l[i], i ? f.l[i - 1] : N) - 0.5 * f.atr[i]),
  'Pullback to 50 SMA': (f) => mk(f, (i) => f.l[i] <= f.sma50[i] * 1.01 && f.c[i] > f.sma50[i] && f.c[i] > f.o[i] && f.c[i] > f.sma200[i] && f.sma50[i] > f.sma200[i], (i) => f.l[i] - 0.5 * f.atr[i]),
  'RSI(2) dip': (f) => mk(f, (i) => f.rsi2[i] < 10 && f.c[i] > f.sma200[i], (i) => f.c[i] - 2.5 * f.atr[i]),
  '3 down days in uptrend': (f) => mk(f, (i) => i >= 3 && f.c[i] < f.c[i - 1] && f.c[i - 1] < f.c[i - 2] && f.c[i - 2] < f.c[i - 3] && f.uptrend[i], (i) => f.c[i] - 2.5 * f.atr[i]),
  'Close under lower Bollinger': (f) => mk(f, (i) => f.c[i] < f.bbl[i] && f.c[i] > f.sma200[i], (i) => f.c[i] - 2.5 * f.atr[i]),
  'Volatility squeeze break': (f) => mk(f, (i) => i > 0 && f.bbw[i - 1] <= f.bbwMin[i - 1] * 1.1 && f.c[i] > f.bbu[i] && f.c[i] > f.sma200[i], (i) => f.sma20[i] - 0.5 * f.atr[i]),
  'NR7 breakout': (f) => mk(f, (i) => i > 1 && f.nr7[i - 1] && f.c[i] > f.h[i - 1] && f.uptrend[i], (i) => (i ? f.l[i - 1] : N) - 0.3 * f.atr[i]),
  'Inside-day breakout': (f) => mk(f, (i) => i > 1 && f.inside[i - 1] && f.c[i] > f.h[i - 2] && f.uptrend[i], (i) => (i ? f.l[i - 1] : N) - 0.3 * f.atr[i]),
  'Bull flag': (f) => {
    const fh = shift(rollMax(f.h, 5)), fl = shift(rollMin(f.l, 5));
    return mk(f, (i) => i >= 15 && (f.c[i - 5] / f.c[i - 15] - 1) * 100 > 12 && fh[i] - fl[i] < 2 * f.atr[i] && f.c[i] > fh[i] && f.c[i] > f.sma50[i], (i) => fl[i] - 0.3 * f.atr[i]);
  },
  'EMA20/SMA50 cross': (f) => mk(f, (i) => i > 0 && f.ema20[i] > f.sma50[i] && f.ema20[i - 1] <= f.sma50[i - 1] && f.c[i] > f.sma200[i], (i) => f.c[i] - 2.5 * f.atr[i]),
  'Golden cross': (f) => mk(f, (i) => i > 0 && f.sma50[i] > f.sma200[i] && f.sma50[i - 1] <= f.sma200[i - 1], (i) => f.c[i] - 3 * f.atr[i]),
  'MACD cross > 0': (f) => mk(f, (i) => i > 0 && f.macd[i] > f.macds[i] && f.macd[i - 1] <= f.macds[i - 1] && f.macd[i] > 0 && f.uptrend[i], (i) => f.c[i] - 2.5 * f.atr[i]),
  'Supertrend flip': (f) => mk(f, (i) => i > 0 && f.st[i] > 0 && f.st[i - 1] < 0 && f.c[i] > f.sma200[i], (i) => f.stl[i]),
  'ADX trend dip-buy': (f) => mk(f, (i) => i > 0 && f.adx[i] > 25 && f.pdi[i] > f.mdi[i] && f.c[i] > f.ema10[i] && f.c[i - 1] <= f.ema10[i - 1] && f.uptrend[i], (i) => f.ll10[i] - 0.3 * f.atr[i]),
  'Bullish engulfing @EMA': (f) => mk(f, (i) => f.bullEngulf[i] && f.l[i] <= f.ema20[i] * 1.01 && f.uptrend[i], (i) => fmin(f.l[i], i ? f.l[i - 1] : N) - 0.3 * f.atr[i]),
  'Hammer @MA': (f) => mk(f, (i) => f.hammer[i] && (f.l[i] <= f.sma50[i] * 1.01 || f.l[i] <= f.ema20[i]) && f.uptrend[i], (i) => f.l[i] - 0.3 * f.atr[i]),
  'Pocket pivot': (f) => {
    const dv = f.c.map((x, i) => (i && x < f.c[i - 1] ? f.v[i] : 0)), mx = shift(rollMax(dv, 10));
    return mk(f, (i) => i > 0 && f.c[i] > f.c[i - 1] && f.v[i] > mx[i] && f.c[i] > f.ema10[i] && f.uptrend[i] && f.l[i] <= f.sma50[i] * 1.05, (i) => f.c[i] - 2 * f.atr[i]);
  },
  'Earnings-style gap & go': (f) => mk(f, (i) => f.gap[i] > 3 && f.v[i] > 2.5 * f.vavg[i] && f.c[i] > f.o[i] && f.c[i] > f.sma50[i], (i) => f.l[i] - 0.3 * f.atr[i]),
  'VCP tightening break': (f) => {
    const hh10 = shift(rollMax(f.h, 10)), ll10p = shift(rollMin(f.l, 10));
    return mk(f, (i) => hh10[i] - ll10p[i] < 1.8 * f.atr[i] * 2 && f.c[i] >= 0.92 * f.hh252[i] && f.c[i] > hh10[i] && f.uptrend[i] && f.v[i] > 1.3 * f.vavg[i], (i) => ll10p[i] - 0.3 * f.atr[i]);
  },
  'RS leader dip-buy': (f) => mk(f, (i) => i > 0 && f.c[i] > f.ema10[i] && f.c[i - 1] <= f.ema10[i - 1] && f.rs63[i] > 15 && f.uptrend[i], (i) => f.ll10[i] - 0.3 * f.atr[i]),
};
const KIND = { 'RSI(2) dip': 'mr', '3 down days in uptrend': 'mr', 'Close under lower Bollinger': 'mr' };
export const STRATS = Object.keys(S);
export const kindOf = (name) => KIND[name] || 'trend';
export const EXITS = ['trail3', 'ema20', 'rr2_20', 'rr3_40', 'time5', 'time10', 'mr5'];
export const EXIT_NAMES = { trail3: '3-ATR trailing stop', ema20: 'close under 20 EMA', rr2_20: '2R or 20 days', rr3_40: '3R or 40 days', time5: '5 days', time10: '10 days', mr5: 'close above 5 SMA' };
const MAXD = { rr2_20: 20, rr3_40: 40, time5: 5, time10: 10, mr5: 10, trail3: 120, ema20: 120 };
export const strategy = (name, f) => S[name](f);

// Long from day ie's open → [exit day, exit price]
export function follow(f, ie, stop, mode) {
  const { o, h, l, c, atr } = f, e = o[ie], r = e - stop;
  const tgt = mode === 'rr2_20' ? e + 2 * r : mode === 'rr3_40' ? e + 3 * r : null;
  const maxd = MAXD[mode];
  let st = stop, peak = e;
  for (let j = ie; j < Math.min(f.n, ie + maxd); j++) {
    if (j > ie && o[j] <= st) return [j, o[j]];
    if (l[j] <= st) return [j, st];
    if (tgt != null && h[j] >= tgt) return [j, j > ie ? Math.max(tgt, o[j]) : tgt];
    if (mode === 'mr5' && c[j] > f.sma5[j]) return [j, c[j]];
    if (mode === 'ema20' && c[j] < f.ema20[j] && j > ie) return [j, c[j]];
    if (mode === 'trail3') { peak = Math.max(peak, c[j]); if (peak >= e + r) st = Math.max(st, e); st = Math.max(st, peak - 3 * atr[j]); }
  }
  const j = Math.min(f.n - 1, ie + maxd - 1);
  return [j, c[j]];
}

// Clean a raw daily frame the way the tests do: volume > 0 (stocks only; an index has no volume), unique ascending dates.
export function cleanFrame(rows, needVolume = true) {
  const m = new Map();
  for (const r of rows) if (!needVolume || r.v > 0) m.set(r.date, r);
  const a = [...m.values()].sort((x, y) => (x.date < y.date ? -1 : 1));
  return { date: a.map((r) => r.date), o: a.map((r) => r.o), h: a.map((r) => r.h), l: a.map((r) => r.l), c: a.map((r) => r.c), v: a.map((r) => r.v) };
}

export function niftyTable(frame) {
  const sm = sma(frame.c, 200), t = new Map();
  frame.date.forEach((dt, i) => t.set(dt, { c: frame.c[i], sma200: sm[i], roc63: i >= 63 ? (frame.c[i] / frame.c[i - 63] - 1) * 100 : N }));
  return t;
}

// Every trade of every strategy × exit on one stock. Row fields are named (see ROW).
export function runSymbol(sym, frame, nifty, { start = 260, only = null } = {}) {
  if (!frame || frame.c.length < 400) return [];
  const f = features(frame, nifty);
  const bad = f.chg.map((x) => Math.abs(Number.isNaN(x) ? 0 : x) > 35);
  const badAt = (a, b) => { for (let i = Math.max(0, a); i <= b; i++) if (bad[i]) return true; return false; };
  const rows = [];
  for (const name of STRATS) {
    if (only && !only.includes(name)) continue;
    const { sig, stop } = strategy(name, f);
    for (let i = 0; i < Math.min(start, f.n); i++) sig[i] = false;
    for (const mode of EXITS) {
      if (kindOf(name) === 'trend' && mode === 'mr5') continue;
      let busy = -1;
      for (let i = 0; i < f.n; i++) {
        if (!sig[i]) continue;
        const ie = i + 1;
        if (ie >= f.n - 1 || ie <= busy || !Number.isFinite(stop[i])) continue;
        const e = f.o[ie], r = e - stop[i];
        if (r <= 0 || r / e > 0.25 || badAt(i - 5, ie)) continue;
        const [j, px] = follow(f, ie, stop[i], mode);
        if (badAt(ie, j)) continue;
        busy = j;
        const g = (px - e) / e;
        rows.push({ sym, strat: name, exit: mode, dIn: f.date[ie], dOut: f.date[j], days: j - ie + 1, gross: g * 100, net: (g - COST) * 100, R: ((g - COST) * e) / r, risk: (r / e) * 100, mktUp: f.mktUp[i], rs63: Number.isFinite(f.rs63[i]) ? f.rs63[i] : null });
      }
    }
  }
  return rows;
}

// Where the latest close stands for the VCP system: TRIGGERED (fired at this close), FORMING, or null.
export function vcpState(f) {
  const i = f.n - 1; if (i < 260) return null;
  const hh10 = Math.max(...f.h.slice(i - 9, i + 1)), ll10 = Math.min(...f.l.slice(i - 9, i + 1));
  const tight = hh10 - ll10 < 3.6 * f.atr[i];
  const near = Number.isFinite(f.hh252[i]) && f.c[i] >= 0.92 * f.hh252[i];
  const trend = f.uptrend[i];
  const { sig, stop } = strategy('VCP tightening break', f);
  const base = { close: round(f.c[i], 2), atrPct: round((f.atr[i] / f.c[i]) * 100, 2), rs63: Number.isFinite(f.rs63[i]) ? round(f.rs63[i], 1) : null, fromHigh: Number.isFinite(f.hh252[i]) ? round((f.c[i] / f.hh252[i] - 1) * 100, 1) : null };
  if (sig[i] && Number.isFinite(stop[i]) && f.c[i] - stop[i] > 0) { const r = f.c[i] - stop[i]; return { ...base, state: 'TRIGGERED', entry: round(f.c[i], 2), stop: round(stop[i], 2), target: round(f.c[i] + 3 * r, 2), riskPct: round((r / f.c[i]) * 100, 2) }; }
  if (trend && near && tight) {
    const trig = hh10 + 0.05, stp = ll10 - 0.3 * f.atr[i], r = trig - stp;
    return { ...base, state: 'FORMING', trigger: round(trig, 2), stop: round(stp, 2), target: round(trig + 3 * r, 2), riskPct: round((r / trig) * 100, 2), distPct: round((trig / f.c[i] - 1) * 100, 2), volNeed: Number.isFinite(f.vavg[i]) ? Math.round(1.3 * f.vavg[i]) : null };
  }
  return null;
}
const round = (x, d) => { const m = 10 ** d; return Math.round(x * m) / m; };

// ── per strategy × exit statistics, in/out-of-sample, vs an equal-weight benchmark ──
export function statsTable(trades, ewAt, cut = '2024-07-01') {
  const dayBefore = (d) => { const t = new Date(d + 'T00:00:00Z'); t.setUTCDate(t.getUTCDate() - 1); return t.toISOString().slice(0, 10); };
  const g = new Map();
  for (const t of trades) { const k = t.strat + '|' + t.exit; if (!g.has(k)) g.set(k, []); g.get(k).push(t); }
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const out = [];
  for (const [k, a] of g) {
    const [strat, exit] = k.split('|');
    const ex = a.map((t) => { const b = ewAt(t.dOut) / ewAt(dayBefore(t.dIn)) - 1; return Number.isFinite(b) ? t.gross - b * 100 : null; });
    const oosIdx = a.map((t) => t.dIn >= cut);
    const sel = (arr, flag) => arr.filter((_, i) => oosIdx[i] === flag && arr[i] != null);
    const net = a.map((t) => t.net), exs = ex.map((x) => x);
    const yrs = {};
    for (const t of a) { const y = t.dIn.slice(0, 4); (yrs[y] ||= []).push(t.net); }
    const yrMean = Object.fromEntries(Object.entries(yrs).map(([y, v]) => [y, round(mean(v), 2)]));
    out.push({
      strat, exit, n: a.length, win: round((net.filter((x) => x > 0).length / a.length) * 100, 1), net: round(mean(net), 2), R: round(mean(a.map((t) => t.R)), 3), days: round(mean(a.map((t) => t.days)), 1),
      excess: round(mean(exs.filter((x) => x != null)), 2), isNet: round(mean(sel(net, false)), 2), oosNet: round(mean(sel(net, true)), 2), oosExcess: round(mean(sel(exs, true)), 2),
      yearsPos: Object.values(yrMean).filter((v) => v > 0).length, years: yrMean,
    });
  }
  return out;
}

// "Working" = enough trades, positive after costs overall AND out-of-sample, positive in most years.
export const isWorking = (r) => r.n >= 100 && r.net > 0 && r.oosNet != null && r.oosNet > 0 && r.excess > 0 && r.yearsPos >= Math.ceil(Object.keys(r.years).length / 2);

// ── portfolio: K equal slots, strongest relative strength first, marked to market daily ──
export function simulate(trades, panel, { k = 10, capital = 1e6, start = null } = {}) {
  const t = trades.filter((x) => (start == null || x.dIn >= start)).sort((a, b) => (a.dIn < b.dIn ? -1 : a.dIn > b.dIn ? 1 : (b.rs63 ?? -1e9) - (a.rs63 ?? -1e9)));
  const byDay = new Map();
  for (const x of t) { if (!byDay.has(x.dIn)) byDay.set(x.dIn, []); byDay.get(x.dIn).push(x); }
  const dates = panel.dates.filter((d) => start == null || d >= start);
  let cash = capital; const pos = new Map(); const eq = [];
  const px = (arr, di) => arr?.[di];
  for (const d of dates) {
    const di = panel.idx.get(d);
    for (const [sym, p] of [...pos]) if (p.dOut <= d) {
      pos.delete(sym);
      const exitPx = p.entry * (1 + p.gross / 100);
      cash += p.sh * exitPx - p.sh * p.entry * COST;
    }
    if (byDay.has(d)) {
      let value = cash;
      for (const [sym, p] of pos) { const c = px(panel.C[sym], di); value += p.sh * (Number.isFinite(c) ? c : p.entry); }
      for (const r of byDay.get(d)) {
        if (pos.size >= k || pos.has(r.sym)) continue;
        const e = px(panel.O[r.sym], di);
        if (!Number.isFinite(e) || e <= 0) continue;
        const sh = Math.floor(Math.min(value / k, cash) / e);
        if (sh <= 0) continue;
        cash -= sh * e; pos.set(r.sym, { sh, entry: e, dOut: r.dOut, gross: r.gross });
      }
    }
    let mtm = cash;
    for (const [sym, p] of pos) { const c = px(panel.C[sym], di); mtm += p.sh * (Number.isFinite(c) ? c : p.entry); }
    eq.push([d, mtm]);
  }
  return eq;
}

export function metrics(eq) {
  const v = eq.map((x) => x[1]); if (v.length < 3) return null;
  const yrs = (new Date(eq[eq.length - 1][0]) - new Date(eq[0][0])) / 86400000 / 365.25;
  const r = v.slice(1).map((x, i) => x / v[i] - 1);
  const m = r.reduce((a, b) => a + b, 0) / r.length, sd = Math.sqrt(r.reduce((a, b) => a + (b - m) ** 2, 0) / (r.length - 1));
  let pk = -Infinity, dd = 0; for (const x of v) { pk = Math.max(pk, x); dd = Math.min(dd, x / pk - 1); }
  const by = {}; for (const [d, x] of eq) { const y = d.slice(0, 4); (by[y] ||= [x, x])[1] = x; }
  return { cagr: round((Math.pow(v[v.length - 1] / v[0], 1 / yrs) - 1) * 100, 1), maxDD: round(dd * 100, 1), sharpe: sd ? round((m / sd) * Math.sqrt(252), 2) : 0, years: Object.fromEntries(Object.entries(by).map(([y, [a, b]]) => [y, round((b / a - 1) * 100, 1)])) };
}
