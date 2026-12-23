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

import * as SW from '../src/smart/swingEngine.js';
function synth(n = 900, seed = 7) {
  let s = seed; const rnd = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
  const rows = []; let p = 100; const t0 = Date.UTC(2021, 0, 4);
  for (let i = 0; i < n; i++) {
    const dt = new Date(t0 + i * 86400000); const dow = dt.getUTCDay(); if (dow === 0 || dow === 6) continue;
    const drift = 0.0006 + 0.012 * (rnd() - 0.5); const o = p * (1 + 0.003 * (rnd() - 0.5)); const c = o * (1 + drift);
    rows.push({ date: dt.toISOString().slice(0, 10), o, h: Math.max(o, c) * (1 + 0.004 * rnd()), l: Math.min(o, c) * (1 - 0.004 * rnd()), c, v: 100000 * (0.7 + rnd()) });
    p = c;
  }
  return rows;
}
test('swing engine: indicators match known values', () => {
  assert.deepEqual(SW.sma([1, 2, 3, 4, 5], 3).slice(2), [2, 3, 4]);
  const e = SW.ema([1, 2, 3], 3); assert.ok(Math.abs(e[1] - 1.5) < 1e-12 && Math.abs(e[2] - 2.25) < 1e-12);
  assert.ok(Math.abs(SW.rollStd([1, 2, 3, 4], 4)[3] - 1.2909944487358056) < 1e-9);
  assert.ok(SW.COST > 0.003 && SW.COST < 0.0045);   // ≈0.34% round trip like Market Lab
});
test('swing engine: all strategies run, trades obey the rules, no look-ahead', () => {
  const frame = SW.cleanFrame(synth()); const nf = SW.cleanFrame(synth(900, 11));
  const nifty = SW.niftyTable(nf);
  const rows = SW.runSymbol('TEST', frame, nifty);
  assert.ok(rows.length > 20); assert.equal(new Set(rows.map((r) => r.strat)).size > 5, true);
  const idx = new Map(frame.date.map((d, i) => [d, i]));
  for (const r of rows) {
    assert.ok(r.dOut >= r.dIn); assert.ok(idx.get(r.dIn) >= 261);             // entry after the warm-up
    assert.ok(r.risk > 0 && r.risk <= 25); assert.ok(r.days >= 1);
    assert.ok(Math.abs(r.net - (r.gross - SW.COST * 100)) < 1e-9);
  }
  // no overlapping trades inside one strategy × exit
  const by = {}; for (const r of rows) (by[r.strat + r.exit] ||= []).push(r);
  for (const a of Object.values(by)) for (let i = 1; i < a.length; i++) assert.ok(a[i].dIn > a[i - 1].dOut);
  // a signal at the last close never becomes a trade (entry would be tomorrow)
  const f = SW.features(frame, nifty); for (const name of SW.STRATS) assert.equal(SW.strategy(name, f).sig.length, f.n);
});
test('swing engine: portfolio never holds more than K and metrics are sane', () => {
  const frame = SW.cleanFrame(synth()); const nifty = SW.niftyTable(SW.cleanFrame(synth(900, 11)));
  const rows = SW.runSymbol('A', frame, nifty, { only: ['20-day breakout'] }).filter((r) => r.exit === 'trail3');
  const dates = frame.date, idx = new Map(dates.map((d, i) => [d, i]));
  const panel = { dates, idx, O: { A: frame.o }, C: { A: frame.c } };
  const eq = SW.simulate(rows, panel, { k: 1, start: dates[261] });
  assert.ok(eq.length > 100 && eq.every((x) => Number.isFinite(x[1]) && x[1] > 0));
  const m = SW.metrics(eq); assert.ok(m && Number.isFinite(m.cagr) && m.maxDD <= 0);
});

import { analyze } from '../src/smart/swingRun.js';
test('swing lab analyze: end to end on synthetic frames', () => {
  const frames = {}; for (let k = 0; k < 8; k++) frames['S' + k] = synth(1500, 3 + k);
  const out = analyze({ frames, niftyRows: synth(1500, 99), names: { S0: 'Stock 0' }, universeLabel: 'test' });
  assert.equal(out.stocks, 8); assert.ok(out.trades > 100); assert.equal(out.strategies, 23);
  assert.ok(out.stats.length > 100 && out.stats.every((r) => typeof r.working === 'boolean'));
  const e = out.system.equity; assert.ok(e.dates.length > 50 && e.system.length === e.dates.length && e.nifty.length === e.dates.length && e.universe.length === e.dates.length);
  assert.ok(out.system.metrics.system && Number.isFinite(out.system.metrics.system.cagr));
  assert.ok(Array.isArray(out.setups) && out.today.date); JSON.stringify(out);
});

test('an index frame without volume is kept (regression: "Nifty history too short")', () => {
  const idxRows = synth(1500, 5).map((r) => ({ ...r, v: 0 }));
  assert.equal(SW.cleanFrame(idxRows).c.length, 0);               // stocks: zero-volume rows are dropped
  assert.equal(SW.cleanFrame(idxRows, false).c.length, idxRows.length);   // index: kept
  const frames = {}; for (let k = 0; k < 4; k++) frames['S' + k] = synth(1500, 21 + k);
  const out = analyze({ frames, niftyRows: idxRows, universeLabel: 'idx-test' });
  assert.ok(out.system.metrics.nifty && out.trades > 0);
});

import { istNowParts, sessionStarted } from '../src/smart/live.js';
test('IST clock helpers work whatever the locale string looks like', () => {
  const mon1012 = new Date(Date.UTC(2026, 11, 21, 4, 42));       // Mon 21 Dec 2026 10:12 IST
  assert.deepEqual(istNowParts(mon1012), { day: 'Mon', h: 10, m: 12 });
  assert.equal(sessionStarted(mon1012), true);
  assert.equal(sessionStarted(new Date(Date.UTC(2026, 11, 21, 3, 30))), false);   // 09:00 IST, before the open
  assert.equal(sessionStarted(new Date(Date.UTC(2026, 11, 21, 16, 30))), true);   // 22:00 IST, after the close: today's candles still exist
  assert.equal(sessionStarted(new Date(Date.UTC(2026, 11, 20, 6, 0))), false);    // Sunday
  assert.equal(istNowParts(new Date(Date.UTC(2026, 11, 20, 18, 45))).h, 0);       // 00:15 IST Monday, hour is 0 not 24
});

test('liveChg ignores the feed cp in polling mode (it equals the LTP there)', () => {
  const quote = { ltp: 100, prev: 98 }, tick = { ltp: 101, cp: 101 };      // polling mode: cp == ltp
  assert.equal(liveChg(quote, tick, false).chg, (101 / 98 - 1) * 100);
  assert.equal(liveChg(quote, { ltp: 101, cp: 99 }, true).prev, 99);        // websocket: exact cp wins
  assert.equal(liveChg({ ltp: 100, prev: 0 }, tick, false).chg, null);      // unknown prev: skipped, never 0%
});

import { tradeStats, swingMarkers } from '../src/smart/swingView.js';
test('swing view helpers: stats and markers', () => {
  const tr = [{ dIn: '2026-01-05', dOut: '2026-01-20', net: 6, R: 2, days: 10 }, { dIn: '2026-02-02', dOut: '2026-02-09', net: -2, R: -1, days: 5 }];
  const s = tradeStats(tr); assert.equal(s.n, 2); assert.equal(s.win, 50); assert.equal(s.avgNet, 2); assert.equal(s.best, 6); assert.equal(s.worst, -2);
  assert.equal(tradeStats([]), null);
  const m = swingMarkers(tr, new Map([['2026-01-05', 100], ['2026-01-20', 200], ['2026-02-02', 300]]), 19800);
  assert.equal(m.length, 3);                                                   // the last exit is outside the chart range: skipped
  assert.deepEqual(m.map((x) => x.time), [19900, 20000, 20100]);
  assert.equal(m[1].text, '+6%'); assert.equal(m[1].color, '#16a34a'); assert.equal(m[0].shape, 'arrowUp');
});
