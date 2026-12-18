// ── Rules-based research score (0-100) from Upstox fundamentals + daily price bars ──
// No opinions are invented: each part is a plain formula on numbers the app already fetches,
// and a part with no data is left out (shown as n/a) instead of guessed.
const num = (v) => { const n = parseFloat(String(v ?? '').replace(/[^0-9.\-]/g, '')); return Number.isFinite(n) ? n : null; };
const clamp = (x, a = 0, b = 10) => Math.max(a, Math.min(b, x));
const scale = (x, lo, hi) => clamp(((x - lo) / (hi - lo)) * 10);

export function incomeSeries(income) {
  const cats = income?.income_statement || [];
  const get = (name) => {
    const h = cats.find((c) => c.category === name)?.history || [];
    return h.map((x) => ({ period: x.period, value: num(x.value) })).filter((x) => x.value != null);
  };
  return { revenue: get('revenue'), profit: get('net_profit') };
}

export function momentumFromBars(daily) {
  if (!daily || daily.length < 60) return null;
  const c = daily.map((b) => b.c), last = c[c.length - 1];
  const sma = (n) => (c.length >= n ? c.slice(-n).reduce((a, b) => a + b, 0) / n : null);
  const s50 = sma(50), s200 = sma(200);
  const yr = daily.slice(-250);
  const hi = Math.max(...yr.map((b) => b.h)), lo = Math.min(...yr.map((b) => b.l));
  const r3 = c.length > 63 ? (last / c[c.length - 64] - 1) * 100 : null;
  const r1y = c.length > 240 ? (last / c[c.length - 241] - 1) * 100 : null;
  let s = 5; let n = 0;
  const parts = [];
  if (s50) { parts.push(last > s50 ? 10 : 0); }
  if (s200) { parts.push(last > s200 ? 10 : 0); }
  if (r3 != null) parts.push(scale(r3, -15, 20));
  if (hi > lo) parts.push(((last - lo) / (hi - lo)) * 10);
  n = parts.length; if (n) s = parts.reduce((a, b) => a + b, 0) / n;
  return { score: clamp(s), last, hi, lo, r3, r1y, above50: s50 ? last > s50 : null, above200: s200 ? last > s200 : null };
}

export function researchScore({ income, ratios, daily }) {
  const { revenue, profit } = incomeSeries(income);
  const parts = {};
  // Business: how many of the recent years made a profit
  if (profit.length) parts.Business = (profit.filter((p) => p.value > 0).length / profit.length) * 10;
  // Growth: latest year-over-year change in revenue and profit (periods arrive newest first)
  const yoy = (s) => (s.length >= 2 && s[1].value ? ((s[0].value - s[1].value) / Math.abs(s[1].value)) * 100 : null);
  const gr = yoy(revenue), gp = yoy(profit);
  const g = [gr, gp].filter((x) => x != null);
  if (g.length) parts.Growth = scale(g.reduce((a, b) => a + b, 0) / g.length, -10, 25);
  // Profitability: net margin
  const margin = revenue[0]?.value && profit[0] ? (profit[0].value / revenue[0].value) * 100 : null;
  if (margin != null) parts.Profitability = scale(margin, 0, 20);
  // Financial health: debt-to-equity versus the sector (lower is better); banks have none
  const row = (rx) => (ratios || []).find((x) => rx.test(String(x.name)));
  const de = row(/debt.*equity|d\/e/i);
  if (de && num(de.company_value) != null) {
    const c = num(de.company_value), s = num(de.sector_value);
    parts['Financial health'] = s ? scale(2 - c / s, 0, 1.5) : scale(2 - c, 0, 2);
  }
  // Valuation: P/E versus the sector (cheaper is better)
  const pe = row(/^p\/e|price.*earn/i);
  let peInfo = null;
  if (pe && num(pe.company_value) != null && num(pe.sector_value)) {
    const c = num(pe.company_value), s = num(pe.sector_value);
    peInfo = { pe: c, sector: s };
    parts.Valuation = c <= 0 ? 0 : scale(2 - c / s, 0, 1.3);
  }
  const mom = momentumFromBars(daily);
  if (mom) parts.Momentum = mom.score;
  const vals = Object.values(parts);
  const total = vals.length ? Math.round((vals.reduce((a, b) => a + b, 0) / vals.length) * 10) : null;
  const label = total == null ? 'N/A' : total >= 70 ? 'STRONG' : total >= 55 ? 'GOOD' : total >= 40 ? 'FAIR' : 'WEAK';
  return { total, label, parts: Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, Math.round(v * 10) / 10])), margin, gr, gp, peInfo, mom, revenue, profit };
}
