import test from 'node:test';
import assert from 'node:assert/strict';
import { toBars, swings, structureEvents, labelSwings, fvgs, orderBlocks, readSmc, atrSeries } from '../src/smart/smc.js';

// deterministic zig-zag with an up-trend then a break down
function make(n = 260) {
  const bars = []; let p = 100; const t0 = Date.UTC(2026, 11, 14, 3, 45) / 1000;
  for (let i = 0; i < n; i++) {
    const wave = Math.sin(i / 6) * 2 + (i < 170 ? i * 0.05 : (170 * 0.05) - (i - 170) * 0.12);
    const o = p, c = 100 + wave;
    bars.push({ t: t0 + i * 300, o, c, h: Math.max(o, c) + 0.3, l: Math.min(o, c) - 0.3, v: 1000 + (i % 7) * 100 });
    p = c;
  }
  return bars;
}

test('toBars sorts ascending and parses Upstox rows', () => {
  const b = toBars([['2026-12-14T09:20:00+05:30', 2, 3, 1, 2.5, 10, 0], ['2026-12-14T09:15:00+05:30', 1, 2, 0.5, 1.5, 5, 0]]);
  assert.equal(b.length, 2); assert.ok(b[0].t < b[1].t); assert.equal(b[1].c, 2.5);
});
test('swings are confirmed n bars later (no repaint)', () => {
  const sw = swings(make(), 3);
  assert.ok(sw.length > 5); for (const s of sw) assert.equal(s.conf, s.i + 3);
});
test('structure events alternate sensibly and use only confirmed swings', () => {
  const bars = make(); const { events } = structureEvents(bars, labelSwings(swings(bars, 2)));
  assert.ok(events.length > 3);
  for (const e of events) { const hi = e.dir === 'bull'; assert.ok(hi ? bars[e.i].c > e.level : bars[e.i].c < e.level); }
  assert.ok(events.some((e) => e.type === 'CHoCH')); assert.ok(events.some((e) => e.type === 'BOS'));
});
test('fvg detection and status', () => {
  const b = [{ o: 1, h: 2, l: 1, c: 2, v: 1 }, { o: 2, h: 4, l: 2, c: 4, v: 1 }, { o: 4, h: 6, l: 3, c: 6, v: 1 }, { o: 6, h: 7, l: 5, c: 6, v: 1 }]
    .map((x, i) => ({ ...x, t: i * 300 }));
  const g = fvgs(b); assert.equal(g.length, 2); assert.equal(g[0].lo, 2); assert.equal(g[0].hi, 3); assert.equal(g[0].status, 'untouched');
});
test('order blocks sit before the break and are flagged tested/broken', () => {
  const bars = make(); const { events } = structureEvents(bars, labelSwings(swings(bars, 2)));
  const obs = orderBlocks(bars, events); assert.ok(obs.length > 0);
  for (const o of obs) assert.ok(o.bar < o.formedBar && o.lo <= o.hi);
});
test('readSmc returns panel data', () => {
  const r = readSmc(make(), { swing: 2 });
  assert.ok(r && ['bullish', 'bearish', 'neutral'].includes(r.bias));
  assert.ok(Array.isArray(r.events_today)); assert.ok(r.chart.vwap.length === 260); assert.ok(r.atr > 0);
  assert.equal(readSmc(make(10)), null);
});
test('atr is positive', () => { assert.ok(atrSeries(make()).every((x) => x > 0)); });

import { researchScore, incomeSeries } from '../src/smart/research.js';
test('research score uses only available parts and stays 0-100', () => {
  const income = { income_statement: [
    { category: 'revenue', history: [{ period: 'FY25', value: 1200 }, { period: 'FY24', value: 1000 }] },
    { category: 'net_profit', history: [{ period: 'FY25', value: 180 }, { period: 'FY24', value: 120 }] }] };
  const ratios = [{ name: 'P/E', company_value: '15', sector_value: '20' }];
  const r = researchScore({ income, ratios, daily: null });
  assert.ok(r.total > 0 && r.total <= 100); assert.equal(r.parts.Momentum, undefined);
  assert.ok(r.parts.Growth > 5 && r.parts.Valuation > 5); assert.equal(r.label === 'N/A', false);
  assert.equal(researchScore({}).total, null);
  assert.equal(incomeSeries(income).profit.length, 2);
});

import { prevFromQuote, liveChg, bucketStart, applyTick, dailyFromIntraday, retWithLive } from '../src/smart/live.js';
test('prev close comes from net_change, not ohlc.close (which equals LTP intraday)', () => {
  assert.equal(prevFromQuote({ last_price: 1244, net_change: 4, ohlc: { close: 1244 } }), 1240);
  assert.equal(prevFromQuote({ last_price: 100, ohlc: { close: 98 } }), 98);
  assert.equal(prevFromQuote({ last_price: 100, ohlc: { close: 100 } }), 0);
});
test('liveChg prefers the tick cp and returns null (not 0) when unknown', () => {
  assert.equal(liveChg({ ltp: 100, prev: 0 }, null).chg, null);
  assert.ok(Math.abs(liveChg({ ltp: 100, prev: 99 }, { ltp: 110, cp: 100 }).chg - 10) < 1e-9);
});
test('bucketStart aligns to 09:15 IST sessions and IST days', () => {
  const t = Date.UTC(2026, 11, 18, 7, 41, 30) / 1000;            // 13:11:30 IST
  assert.equal(new Date(bucketStart(t, '5m') * 1000).toISOString(), '2026-12-18T07:40:00.000Z');
  assert.equal(new Date(bucketStart(t, '1H') * 1000).toISOString(), '2026-12-18T06:45:00.000Z');   // 12:15 IST = 09:15 + 3h
  assert.equal(new Date(bucketStart(t, 'D') * 1000).toISOString(), '2026-12-17T18:30:00.000Z');    // 00:00 IST
});
test('applyTick updates the open candle and opens a new one', () => {
  const t0 = Date.UTC(2026, 11, 18, 7, 40, 0) / 1000;
  const bars = [{ t: t0, o: 10, h: 11, l: 9, c: 10, v: 5 }];
  const a = applyTick(bars, 12, t0 + 30, '5m'); assert.equal(a.isNew, false); assert.equal(a.bar.h, 12); assert.equal(a.bar.o, 10);
  const b = applyTick(bars, 8, t0 + 330, '5m'); assert.equal(b.isNew, true); assert.equal(b.bar.o, 8);
});
test('dailyFromIntraday and retWithLive', () => {
  const t0 = Date.UTC(2026, 11, 18, 3, 45, 0) / 1000;
  const d = dailyFromIntraday([{ t: t0, o: 1, h: 3, l: 1, c: 2, v: 1 }, { t: t0 + 300, o: 2, h: 4, l: 2, c: 3, v: 2 }]);
  assert.deepEqual([d.o, d.h, d.l, d.c, d.v], [1, 4, 1, 3, 3]);
  const bars = Array.from({ length: 10 }, (_, i) => ({ t: t0 - (10 - i) * 86400, c: 100 + i, o: 0, h: 0, l: 0, v: 0 }));
  assert.ok(Math.abs(retWithLive(bars, 5, 120, t0) - ((120 / 105 - 1) * 100)) < 1e-9);
});
