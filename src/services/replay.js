// 5-minute candle replay, shared by the browser monitor and scripts/monitorSignals.mjs so both
// reach the same outcome, at the same exit level, for the same signal.
import { evaluateSignalExit } from './tradeManagement.js';
import { isBullSignal } from './github.js';

const CANDLE_MS = 5 * 60000;
const IST_OFFSET_MS = 330 * 60000;
const istDate = (ms) => new Date(ms + IST_OFFSET_MS).toISOString().slice(0, 10);
const istTime = (ms) => new Date(ms + IST_OFFSET_MS).toISOString().slice(11, 19);
const entryEpoch = (s) => {
  const t = String(s.time || '09:15');
  const ms = Date.parse(`${s.date}T${t.length === 5 ? t + ':00' : t}+05:30`);
  return Number.isFinite(ms) ? ms : 0;
};

/** Candle window of a signal: entry day .. hold budget + a week, never past today. */
export function replayWindow(s, today) {
  const cap = new Date(Date.parse(s.date + 'T00:00:00Z') + ((s.holdDays || 3) + 7) * 86400000).toISOString().slice(0, 10);
  return { from: s.date < today ? s.date : today, to: cap < today ? cap : today };
}

/** [ts,o,h,l,c,...] rows in any order -> oldest first, de-duplicated. */
export function sortCandles(rows = []) {
  const seen = new Set();
  return rows.filter((c) => !seen.has(c[0]) && seen.add(c[0])).sort((a, b) => Date.parse(a[0]) - Date.parse(b[0]));
}

// Inside one candle the order is unknown, so the adverse side is applied first.
// replayedTo stops later runs from re-testing old candles against a stop that was raised afterwards.
export function replayCandles(sig, candles, nowMs = Date.now()) {
  let state = sig;
  const isBuy = isBullSignal(sig);
  let startAt = entryEpoch(sig);
  if (sig.replayedTo) startAt = Math.max(startAt, sig.replayedTo + 1);
  else if (sig.beActive || sig.partials?.length) startAt = Math.max(startAt, nowMs - 3 * CANDLE_MS);
  for (const c of candles) {
    const start = Date.parse(c[0]);
    if (!Number.isFinite(start) || start < startAt) continue;
    if (start + CANDLE_MS > nowMs) continue; // still forming: the live price covers it
    const hi = +c[2], lo = +c[3];
    if (!(hi > 0) || !(lo > 0)) continue;
    const d = istDate(start), t = istTime(start + CANDLE_MS);
    const feed = (price) => {
      const r = evaluateSignalExit(state, price, d, t, {});
      if (!r) return null;
      state = { ...state, ...r };
      return r.status ? r : null;
    };
    state = { ...state, replayedTo: start };
    const adverse = isBuy ? lo : hi;
    const effSL = state.trailSL != null ? state.trailSL : state.sl;
    const stopHit = effSL > 0 && (isBuy ? adverse <= effSL : adverse >= effSL);
    if (feed(stopHit ? effSL : adverse)) return { state, closed: true };
    const fav = isBuy ? hi : lo;
    const levels = [...new Set([state.targetT1, state.targetT2, state.targetT3, state.target].filter((v) => v > 0))]
      .sort((a, b) => (isBuy ? a - b : b - a));
    for (const lvl of levels) {
      if (isBuy ? fav >= lvl : fav <= lvl) { if (feed(lvl)) return { state, closed: true }; }
    }
  }
  return { state, closed: false };
}
