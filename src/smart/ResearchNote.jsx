import React, { useEffect, useMemo, useState } from 'react';
import { fetchFundamental } from '../services/api';
import { researchScore } from './research';

const colorOf = (v) => (v >= 7 ? '#16a34a' : v >= 4 ? '#d97706' : '#dc2626');
const fmt = (n) => (n == null ? '—' : Number(n).toLocaleString('en-IN', { maximumFractionDigits: 1 }));
const pct = (n) => (n == null ? '—' : (n > 0 ? '+' : '') + n.toFixed(1) + '%');

function Ring({ value, label }) {
  const r = 34, c = 2 * Math.PI * r, v = value == null ? 0 : value;
  const col = v >= 70 ? '#16a34a' : v >= 55 ? '#65a30d' : v >= 40 ? '#d97706' : '#dc2626';
  return (
    <svg width="96" height="110" viewBox="0 0 96 110">
      <circle cx="48" cy="46" r={r} fill="none" stroke="#e2e8f0" strokeWidth="8" />
      <circle cx="48" cy="46" r={r} fill="none" stroke={col} strokeWidth="8" strokeLinecap="round"
        strokeDasharray={`${(v / 100) * c} ${c}`} transform="rotate(-90 48 46)" />
      <text x="48" y="52" textAnchor="middle" fontSize="22" fontWeight="800" fill="#0f172a">{value ?? '—'}</text>
      <text x="48" y="104" textAnchor="middle" fontSize="12" fontWeight="800" fill={col}>{label}</text>
    </svg>
  );
}

export default function ResearchNote({ inst, daily, token, onExp }) {
  const isin = inst?.key?.startsWith('NSE_EQ|') ? inst.key.split('|')[1] : null;
  const [d, setD] = useState({ loading: false });

  useEffect(() => {
    if (!isin || !token) { setD({ loading: false }); return undefined; }
    let off = false;
    setD({ loading: true });
    Promise.allSettled([
      fetchFundamental(isin, 'key-ratios', token, onExp),
      fetchFundamental(isin, 'income-statement', token, onExp, '?type=consolidated&time_period=yearly'),
    ]).then(([r, i]) => {
      if (off) return;
      setD({ loading: false, ratios: r.status === 'fulfilled' ? r.value : null, income: i.status === 'fulfilled' ? i.value : null });
    });
    return () => { off = true; };
  }, [isin, token]); // eslint-disable-line

  const R = useMemo(() => researchScore({ income: d.income, ratios: d.ratios, daily }), [d, daily]);
  if (!isin) return null;

  const lines = [];
  const rev = R.revenue[0], pro = R.profit[0];
  if (rev && pro) lines.push(`Last year it brought in ₹${fmt(rev.value)} crore and kept ₹${fmt(pro.value)} crore as profit${R.margin != null ? `, about ₹${R.margin.toFixed(1)} of profit on every ₹100 of sales` : ''}.`);
  if (R.gr != null || R.gp != null) lines.push(`Compared with the year before, income is ${pct(R.gr)} and profit is ${pct(R.gp)}.`);
  if (R.peInfo) lines.push(`At today's price you pay about ${R.peInfo.pe.toFixed(1)}× one year's profit; its sector is about ${R.peInfo.sector.toFixed(1)}×.`);
  const m = R.mom;

  return (
    <div className="sm-card" style={{ marginTop: 12 }}>
      <h3>Research note · {inst.s}</h3>
      {d.loading && <div className="sm-row sm-mu">Loading fundamentals…</div>}
      {!d.loading && (
        <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'flex-start' }}>
          <Ring value={R.total} label={R.label} />
          <div className="sm-bars" style={{ flex: '1 1 260px' }}>
            {Object.entries(R.parts).map(([k, v]) => (
              <React.Fragment key={k}>
                <span>{k}</span>
                <span className="sm-track"><span className="sm-fill" style={{ display: 'block', width: v * 10 + '%', background: colorOf(v) }} /></span>
                <b style={{ textAlign: 'right' }}>{v.toFixed(1)}</b>
              </React.Fragment>
            ))}
            {!Object.keys(R.parts).length && <span className="sm-mu" style={{ gridColumn: '1 / -1' }}>No fundamentals available for this stock.</span>}
          </div>
        </div>
      )}
      {!d.loading && (
        <div style={{ marginTop: 10 }}>
          <div className="sm-mu" style={{ fontSize: 10, fontWeight: 800, letterSpacing: '.08em' }}>IN SIMPLE WORDS</div>
          {lines.map((l, i) => <div key={i} className="sm-row">{l}</div>)}
          {m && (
            <div className="sm-row">
              52-week range ₹{fmt(m.lo)} – ₹{fmt(m.hi)}; price is {m.above50 ? 'above' : 'below'} its 50-day and {m.above200 ? 'above' : 'below'} its 200-day average
              {m.r3 != null ? `; 3-month move ${pct(m.r3)}` : ''}{m.r1y != null ? `; 1-year ${pct(m.r1y)}` : ''}.
            </div>
          )}
          {R.profit.length > 1 && (
            <div style={{ marginTop: 8 }}>
              <div className="sm-mu" style={{ fontSize: 10, fontWeight: 800, letterSpacing: '.08em' }}>NET PROFIT BY YEAR (₹ CR)</div>
              <div style={{ display: 'flex', gap: 10, alignItems: 'flex-end', height: 60, marginTop: 4 }}>
                {[...R.profit].slice(0, 6).reverse().map((p) => {
                  const mx = Math.max(...R.profit.slice(0, 6).map((x) => Math.abs(x.value))) || 1;
                  return (
                    <div key={p.period} style={{ textAlign: 'center', fontSize: 10, color: '#64748b' }}>
                      <div style={{ width: 26, height: Math.max(3, (Math.abs(p.value) / mx) * 40), background: p.value >= 0 ? '#16a34a' : '#dc2626', borderRadius: 3, margin: '0 auto' }} />
                      {p.period}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          <div className="sm-mu" style={{ fontSize: 10.5, marginTop: 8 }}>Rules-based from Upstox fundamentals and daily prices. Parts with no data are left out, not guessed. Not investment advice.</div>
        </div>
      )}
    </div>
  );
}
