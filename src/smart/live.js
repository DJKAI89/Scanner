// ── Pure helpers for live prices (no network, unit-tested) ──
import { istDay } from './smc.js';
const IST = 19800;

const num = (x) => (typeof x === 'number' ? x : parseFloat(x));

// Previous close from a REST quote. Upstox's ohlc.close equals the LAST PRICE during market hours,
// so it can't be trusted; net_change (price - previous close) can.
export function prevFromQuote(v) {
  if (!v) return 0;
  const ltp = num(v.last_price);
  const nc = num(v.net_change);
  if (ltp > 0 && Number.isFinite(nc)) {
    const p = ltp - nc;
    if (p > 0) return p;
  }
  const c = num(v.ohlc?.close);
  return c > 0 && c !== ltp ? c : 0;
}

// % change from the live tick (its cp is the exact previous close), falling back to the REST quote.
// trustLiveCp=false in the feed's polling mode: there its cp is just ohlc.close, which equals the LTP intraday.
export function liveChg(quote, live, trustLiveCp = true) {
  const ltp = live?.ltp > 0 ? live.ltp : quote?.ltp || 0;
  const prev = trustLiveCp && live?.cp > 0 ? live.cp : quote?.prev || 0;
  return { ltp, prev, chg: ltp > 0 && prev > 0 ? (ltp / prev - 1) * 100 : null };
}

// Start (real epoch seconds) of the candle a timestamp belongs to. Sessions start 09:15 IST.
export function bucketStart(t, tf) {
  const ist = t + IST, dayStart = ist - (ist % 86400);
  if (tf === 'D') return dayStart - IST;
  const step = { '1m': 60, '5m': 300, '15m': 900, '1H': 3600 }[tf] || 300;
  const since = ist - dayStart - 555 * 60;
  if (since < 0) return dayStart - IST + 555 * 60;
  return dayStart - IST + 555 * 60 + Math.floor(since / step) * step;
}

// Fold a live price into the last candle (or open a new one). Returns the bar to draw.
export function applyTick(bars, ltp, t, tf) {
  const b0 = bucketStart(t, tf);
  const last = bars[bars.length - 1];
  if (last && last.t === b0) return { bar: { ...last, h: Math.max(last.h, ltp), l: Math.min(last.l, ltp), c: ltp }, isNew: false };
  if (last && last.t > b0) return null; // tick older than our last bar
  return { bar: { t: b0, o: ltp, h: ltp, l: ltp, c: ltp, v: 0 }, isNew: true };
}

// One daily candle from the intraday bars of the latest day.
export function dailyFromIntraday(bars) {
  if (!bars.length) return null;
  const d = istDay(bars[bars.length - 1].t);
  const day = bars.filter((b) => istDay(b.t) === d);
  if (!day.length) return null;
  const ist = day[0].t + IST;
  return { t: ist - (ist % 86400) - IST, o: day[0].o, h: Math.max(...day.map((b) => b.h)), l: Math.min(...day.map((b) => b.l)), c: day[day.length - 1].c, v: day.reduce((s, b) => s + b.v, 0) };
}

// Return over n trading days including today's live price.
export function retWithLive(bars, n, ltp, nowT) {
  if (!bars || !bars.length) return null;
  const c = bars.map((b) => b.c);
  const today = istDay(nowT);
  if (ltp > 0) { if (istDay(bars[bars.length - 1].t) === today) c[c.length - 1] = ltp; else c.push(ltp); }
  return c.length > n ? (c[c.length - 1] / c[c.length - 1 - n] - 1) * 100 : null;
}

// ── IST clock that does not depend on the locale's string format ──
// (The app's localIsOpen() splits toLocaleString() on ", ", but engines that print "Mon 10:12" have no comma,
//  so it reads 00:00 and reports "closed" all day, which silently skips today's intraday candles.)
export function istNowParts(d = new Date()) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', weekday: 'short', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  return { day: p.weekday, h: +p.hour % 24, m: +p.minute };
}
// Is it a weekday and past 09:15 IST? Today's candles exist from then until midnight (also after the close).
export function sessionStarted(d = new Date()) {
  const { day, h, m } = istNowParts(d);
  return day !== 'Sat' && day !== 'Sun' && h * 60 + m >= 555;
}
