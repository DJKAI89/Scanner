import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateSignalExit, setMarketHolidays } from '../src/services/tradeManagement.js';
import { isWin } from '../src/services/outcome.js';
import { replayCandles } from '../src/services/replay.js';
import { localIsOpen } from '../src/utils/marketTime.js';
import { prevClose } from '../src/utils/quotes.js';

setMarketHolidays([]);
const base = { status: 'OPEN', date: '2026-03-02', time: '09:20', entry: 100, holdDays: 3 };
const long = { sl: 98, targetT1: 102, targetT2: 104, targetT3: 106, signal: 'BUY' };
const short = { sl: 102, targetT1: 98, targetT2: 96, targetT3: 94, signal: 'SELL' };

for (const type of ['STOCK', 'OPTION']) {
  for (const side of [long, short]) {
    const s = { ...base, ...side, type };
    const run = (price, date = base.date, sig = s) => evaluateSignalExit(sig, price, date, '10:00');
    test(`${type} ${side.signal}: stop, targets, trail, time stop`, () => {
      assert.equal(run(s.sl).status, 'SL_HIT');
      const t1 = run(s.targetT1);
      assert.equal(t1.remainingPct, 50);
      assert.equal(run(s.targetT2).remainingPct, 20);
      assert.equal(run(s.targetT3).status, 'TARGET_HIT');
      const trail = run(s.entry, base.date, { ...s, ...t1 });
      assert.equal(trail.status, 'TARGET_HIT');
      assert.equal(trail.exitReason, 'TRAIL_STOP');
      const flat = run(s.entry, '2026-03-12');
      assert.equal(flat.status, 'TIME_STOP');
      assert.equal(isWin({ ...s, ...flat }), false, 'flat exit is not a win after costs');
    });
  }
}

test('expired option with no quote has unknown P&L', () => {
  const r = evaluateSignalExit({ ...base, ...long, type: 'OPTION', expiry: '2026-03-03' }, 100, '2026-03-04', '10:00', { noQuote: true });
  assert.equal(r.status, 'EXPIRED');
  assert.equal(r.pnlPct, null);
});

test('WATCH is never traded', () => {
  assert.equal(evaluateSignalExit({ ...base, ...long, signal: 'WATCH', type: 'STOCK' }, 90, base.date, '10:00'), null);
});

test('old candles are not re-tested against a raised stop', () => {
  const c = (t, l, h) => [`2026-03-02T${t}:00+05:30`, 100, h, l, 100];
  const rows = [c('09:25', 99, 101), c('09:30', 100.5, 102.5)];
  const at = Date.parse('2026-03-02T09:36:00+05:30');
  const first = replayCandles({ ...base, ...long, type: 'STOCK' }, rows, at);
  assert.equal(first.state.beActive, true);
  assert.equal(replayCandles(first.state, rows, at + 300000).closed, false);
});

test('market clock and previous close', () => {
  assert.equal(localIsOpen(new Date('2026-03-02T10:12:00+05:30')), true);
  assert.equal(localIsOpen(new Date('2026-03-01T10:12:00+05:30')), false);
  assert.equal(prevClose({ last_price: 105, net_change: 5, ohlc: { close: 105 } }), 100);
});
