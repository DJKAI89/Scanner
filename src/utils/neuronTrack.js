// Turns the track-record summary saved with each forecast (see scripts/neutron/run_forecast.py) into the
// numbers and plain-language lines shown on the page. Every forecast is scored 5 trading days later
// against the real daily candles, so this answers "has this actually worked on this stock?".
export const MIN_SAMPLE = 10;

export function trackView(t, names = {}) {
  if (!t) return null;
  if (!t.n) return { n: 0, pending: t.pending || 0 };
  const pct = (a, b) => (b ? Math.round((a / b) * 100) : 0);
  const rows = Object.keys(t.direction || {})
    .map((id) => ({
      id, name: names[id] || id,
      hits: t.direction[id].hits, n: t.direction[id].n, pct: pct(t.direction[id].hits, t.direction[id].n),
      mape: t.mape?.[id],
    }))
    .sort((a, b) => a.mape - b.mape);
  const best = rows[0];
  const base = pct(t.rose, t.n);
  const c = t.consensus_up || { calls: 0, rose: 0 };
  const lv = t.levels || { target: 0, stop: 0, none: 0 };
  return {
    n: t.n, pending: t.pending || 0, since: t.since, until: t.until,
    small: t.n < MIN_SAMPLE,
    rows, best, basePct: base,
    naive: t.naive_mape,
    beatsNaive: best ? best.mape < t.naive_mape : false,
    consensus: { ...c, pct: pct(c.rose, c.calls) },
    levels: { ...lv, n: t.n },
  };
}
