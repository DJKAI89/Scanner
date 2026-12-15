// Indicative LONG-trade levels from a Neuron forecast (NSE-Neuron itself has no target/stop-loss logic).
//   Entry     = last close the forecast was built on
//   Target    = highest forecast High over the next 5 days (selected model, or the best-RMSE model)
//   Stop-loss = entry − 1.5 × ATR(14), ATR computed from the saved daily history
//   Setup is "valid" only if every check passes; otherwise the answer is "No trade".
export const RULES = { minMovePct: 2, minRR: 2, atrPeriod: 14, atrMult: 1.5 };

// Wilder's Average True Range over daily bars [{high, low, close}] (oldest first)
export function atr(hist, period = RULES.atrPeriod) {
  if (!hist || hist.length < period + 1) return null;
  const tr = [];
  for (let i = 1; i < hist.length; i++) {
    const h = Number(hist[i].high), l = Number(hist[i].low), pc = Number(hist[i - 1].close);
    if (![h, l, pc].every(Number.isFinite)) continue;
    tr.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
  }
  if (tr.length < period) return null;
  let a = tr.slice(0, period).reduce((x, y) => x + y, 0) / period;
  for (let i = period; i < tr.length; i++) a = (a * (period - 1) + tr[i]) / period;
  return a;
}

export function computeLevels(data, algoId) {
  if (!data || !data.algos || !data.consensus) return null;
  const id = algoId && algoId !== 'all' && data.algos[algoId] ? algoId : data.best_algo;
  const alg = data.algos[id];
  if (!alg || !alg.forecast || !alg.forecast.length) return null;
  const entry = Number(data.last_close);
  const a = atr(data.historical);
  const highs = alg.forecast.map((f) => Number(f.high)).filter(Number.isFinite);
  if (!(entry > 0) || !a || !highs.length) return null;

  const target = Math.max(...highs);
  const stop = entry - RULES.atrMult * a;
  if (!(stop > 0)) return null;
  const risk = entry - stop;
  const reward = target - entry;
  const rr = risk > 0 ? reward / risk : 0;
  const movePct = Number(alg.exp_change_pct);
  const regime = data.regime?.regime || 'UNKNOWN';
  const bearish = (data.patterns || []).filter((p) => /bear/i.test(p.direction || ''));
  const sgn = (n) => (n >= 0 ? '+' : '') + n.toFixed(2) + '%';

  const checks = [
    { id: 'consensus', label: 'At least 3 of 4 models expect a higher close', pass: data.consensus.up >= 3, detail: `${data.consensus.up} of ${data.consensus.total}` },
    { id: 'move', label: `Expected 5-day move is ${RULES.minMovePct}% or more`, pass: movePct >= RULES.minMovePct, detail: sgn(movePct) },
    { id: 'regime', label: 'Market regime is BULL', pass: regime === 'BULL', detail: regime },
    { id: 'pattern', label: 'No bearish candlestick pattern (last 10 sessions)', pass: bearish.length === 0, detail: bearish.length ? bearish.map((p) => p.name).join(', ') : 'none' },
    { id: 'rr', label: `Reward-to-risk is 1:${RULES.minRR} or better`, pass: rr >= RULES.minRR, detail: `1:${rr.toFixed(1)}` },
  ];
  return {
    algoId: id, algoName: alg.name, entry, target, stop, risk, reward, rr, atr: a,
    riskPct: (risk / entry) * 100, rewardPct: (reward / entry) * 100, movePct,
    checks, valid: target > entry && checks.every((c) => c.pass),
  };
}
