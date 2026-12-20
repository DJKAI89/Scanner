// ── Swing Lab: turn raw daily candles into the page's results JSON (pure, no network) ──
import * as SW from './swingEngine.js';

export const SYSTEM = {
  strat: 'VCP tightening break', exit: 'rr3_40', k: 10,
  label: 'VCP tightening break · Nifty above 200-DMA · 3R / 40 days',
  rules: [
    'Universe: the stocks in this run, delivery (CNC), longs only',
    'Market filter: buy only while Nifty closes above its 200-day average',
    'Stock trend: close > 200 SMA, 50 SMA > 200 SMA, 20 EMA > 50 SMA',
    "Setup: within 8% of the 52-week high, the last 10 days' range under 3.6 × ATR (tightening)",
    'Trigger: close above the 10-day high on volume ≥ 1.3 × the 50-day average; buy next day\'s open',
    'Stop: under the 10-day low (−0.3 ATR); target 3 × risk; exit after 40 trading days at the latest',
    'Up to 10 positions of 10% each; when several trigger, take the strongest vs Nifty (63-day relative strength) first',
  ],
};

const r1 = (x) => Math.round(x * 10) / 10;
const bisectLE = (arr, x) => { let lo = 0, hi = arr.length - 1, ans = -1; while (lo <= hi) { const m = (lo + hi) >> 1; if (arr[m] <= x) { ans = m; lo = m + 1; } else hi = m - 1; } return ans; };

export function analyze({ frames, niftyRows, names = {}, cut = '2024-07-01', capital = 1e6, generated = new Date().toISOString(), universeLabel = '' }) {
  const nf = SW.cleanFrame(niftyRows, false);   // the index has no volume
  if (nf.c.length < 500) throw new Error('Nifty history too short');
  const nifty = SW.niftyTable(nf);
  const clean = {};
  for (const [s, rows] of Object.entries(frames)) { const fr = SW.cleanFrame(rows); if (fr.c.length >= 400) clean[s] = fr; }
  const syms = Object.keys(clean);
  if (!syms.length) throw new Error('No stock had enough history');

  // price panel on the union of dates
  const dset = new Set(); for (const s of syms) for (const d of clean[s].date) dset.add(d);
  const dates = [...dset].sort(); const idx = new Map(dates.map((d, i) => [d, i]));
  const O = {}, C = {};
  for (const s of syms) {
    const o = new Float64Array(dates.length).fill(NaN), c = new Float64Array(dates.length).fill(NaN), fr = clean[s];
    fr.date.forEach((d, i) => { const di = idx.get(d); o[di] = fr.o[i]; c[di] = fr.c[i]; });
    O[s] = o; C[s] = c;
  }
  const panel = { dates, idx, O, C };

  // trades + today's setups
  const trades = [], setups = [];
  for (const s of syms) {
    for (const r of SW.runSymbol(s, clean[s], nifty)) trades.push(r);
    const st = SW.vcpState(SW.features(clean[s], nifty));
    if (st) setups.push({ sym: s, name: names[s] || '', ...st });
  }

  // equal-weight universe (same survivorship bias as the tests; bad prints dropped)
  const ew = new Float64Array(dates.length); ew[0] = 1;
  for (let di = 1; di < dates.length; di++) {
    let sum = 0, n = 0;
    for (const s of syms) { const a = C[s][di - 1], b = C[s][di]; if (Number.isFinite(a) && Number.isFinite(b)) { const r = b / a - 1; if (Math.abs(r) < 0.35) { sum += r; n++; } } }
    ew[di] = ew[di - 1] * (1 + (n ? sum / n : 0));
  }
  const ewAt = (d) => { const i = bisectLE(dates, d); return i < 0 ? NaN : ew[i]; };

  const stats = SW.statsTable(trades, ewAt, cut).map((r) => ({ ...r, working: SW.isWorking(r) }));

  // the system, with and without the Nifty filter
  const sysAll = trades.filter((t) => t.strat === SYSTEM.strat && t.exit === SYSTEM.exit);
  const sysOn = sysAll.filter((t) => t.mktUp);
  const start = nf.date[261];
  const eqOn = SW.simulate(sysOn, panel, { k: SYSTEM.k, capital, start });
  const eqOff = SW.simulate(sysAll, panel, { k: SYSTEM.k, capital, start });
  const at = (series, d) => { const i = bisectLE(series[0], d); return i < 0 ? null : series[1][i]; };
  const nD = nf.date, nV = nf.c;
  const nBase = nV[nD.indexOf(eqOn[0][0])] || nV[261];
  const ewBase = ewAt(eqOn[0][0]);
  const pick = eqOn.filter((_, i) => i % 5 === 0 || i === eqOn.length - 1);
  const offMap = new Map(eqOff);
  const nSeries = [nD, nV];
  const equity = {
    dates: pick.map((x) => x[0]), system: pick.map((x) => Math.round(x[1])),
    noFilter: pick.map((x) => Math.round(offMap.get(x[0]) ?? NaN)),
    universe: pick.map((x) => Math.round((ewAt(x[0]) / ewBase) * capital)),
    nifty: pick.map((x) => Math.round(((at(nSeries, x[0]) ?? nBase) / nBase) * capital)),
  };
  const daysIn = eqOn.map((x) => x[0]);
  const cashDays = daysIn.filter((d) => !(nifty.get(d)?.c > nifty.get(d)?.sma200)).length;
  const skipped = sysAll.filter((t) => !t.mktUp);
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  const m = (eq) => SW.metrics(eq);
  const niftyEq = eqOn.map((x) => [x[0], ((at(nSeries, x[0]) ?? nBase) / nBase) * capital]);
  const ewEq = eqOn.map((x) => [x[0], (ewAt(x[0]) / ewBase) * capital]);

  const last = nf.date.length - 1;
  const today = {
    date: nf.date[last], niftyClose: r1(nf.c[last]), niftySma200: r1(nifty.get(nf.date[last]).sma200),
    marketOn: nf.c[last] > nifty.get(nf.date[last]).sma200,
  };
  setups.sort((a, b) => (a.state === b.state ? (b.rs63 ?? -1e9) - (a.rs63 ?? -1e9) : a.state === 'TRIGGERED' ? -1 : 1));

  return {
    generated, universe: universeLabel, stocks: syms.length, trades: trades.length, strategies: SW.STRATS.length,
    working: stats.filter((r) => r.working).length, costPct: Math.round(SW.COST * 100000) / 1000, cut, from: dates[0], to: dates[dates.length - 1],
    system: {
      ...SYSTEM, start: eqOn[0][0], metrics: { system: m(eqOn), noFilter: m(eqOff), universe: m(ewEq), nifty: m(niftyEq) },
      equity, trades: sysOn.length, cashDays, totalDays: daysIn.length,
      skipped: { n: skipped.length, avgNet: skipped.length ? Math.round(mean(skipped.map((t) => t.net)) * 100) / 100 : null },
      recent: [...sysOn].sort((a, b) => (a.dOut < b.dOut ? 1 : -1)).slice(0, 40).map((t) => ({ sym: t.sym, dIn: t.dIn, dOut: t.dOut, days: t.days, net: Math.round(t.net * 100) / 100, R: Math.round(t.R * 100) / 100 })),
    },
    today, setups: setups.slice(0, 60), stats,
  };
}
