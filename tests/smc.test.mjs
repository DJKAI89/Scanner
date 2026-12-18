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
