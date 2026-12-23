// Pure helpers for showing one stock's swing trades on the chart (no React, no network; unit-tested).
const r1 = (x) => Math.round(x * 10) / 10;
const r2 = (x) => Math.round(x * 100) / 100;

// Trades of one strategy × exit on one stock → summary numbers.
export function tradeStats(trades) {
  if (!trades.length) return null;
  const net = trades.map((t) => t.net), mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
  return {
    n: trades.length, win: r1((net.filter((x) => x > 0).length / trades.length) * 100), avgNet: r2(mean(net)),
    avgR: r2(mean(trades.map((t) => t.R))), avgDays: r1(mean(trades.map((t) => t.days))),
    best: r1(Math.max(...net)), worst: r1(Math.min(...net)),
  };
}

// Chart markers: a blue arrow where the buy happens (next open) and a coloured dot where it exits, with the net %.
// tByDate: 'YYYY-MM-DD' → the chart bar's time. Trades outside the loaded chart range are skipped.
export function swingMarkers(trades, tByDate, shift = 0) {
  const out = [];
  for (const t of trades) {
    const a = tByDate.get(t.dIn), b = tByDate.get(t.dOut);
    if (a != null) out.push({ time: a + shift, position: 'belowBar', shape: 'arrowUp', color: '#2563eb', text: 'Buy' });
    if (b != null) out.push({ time: b + shift, position: 'aboveBar', shape: 'circle', color: t.net >= 0 ? '#16a34a' : '#dc2626', text: (t.net >= 0 ? '+' : '') + r1(t.net) + '%' });
  }
  return out;
}
