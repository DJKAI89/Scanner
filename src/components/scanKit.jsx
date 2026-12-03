// Small shared pieces for the Stocks / F&O scan pages: stale-data badge, sort bar,
// NEW / TARGET HIT / SL HIT badges, collapsible card body for phones, and the
// stop-loss / target tracker that watches live prices.
import React, { useEffect, useState } from 'react';
import { useIsDesktop } from './DataTables.jsx';

export function useNow(ms = 30000) {
  const [n, setN] = useState(Date.now());
  useEffect(() => { const id = setInterval(() => setN(Date.now()), ms); return () => clearInterval(id); }, [ms]);
  return n;
}

export function ageLabel(ts, now) {
  const m = Math.max(0, Math.floor((now - ts) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  return `${Math.floor(m / 60)}h ${m % 60}m ago`;
}

/** "Scanned 12 min ago" — turns amber once results are older than warnMin while the market is open. */
export function StaleBadge({ ts, marketOpen, warnMin = 10 }) {
  const now = useNow();
  if (!ts) return null;
  const warn = marketOpen && (now - ts) / 60000 >= warnMin;
  return (
    <div style={{
      display: 'inline-block', margin: '0 0 8px', padding: '3px 10px', borderRadius: 20, fontSize: 10, fontWeight: 700,
      background: warn ? '#fffbeb' : '#f1f5f9', color: warn ? '#92400e' : '#64748b',
      border: `1px solid ${warn ? '#fde68a' : '#e2e8f0'}`,
    }}>
      {warn ? '⚠' : '🕒'} Scanned {ageLabel(ts, now)}{warn ? ' · may be outdated — tap Scan' : !marketOpen ? ' · market closed' : ''}
    </div>
  );
}

/** Sort chips. options = [[id, label], ...] */
export function SortBar({ value, onChange, options }) {
  return (
    <div className="chip-row" style={{ alignItems: 'center', marginBottom: 10 }}>
      <span className="chip-note" style={{ marginRight: 2 }}>Sort</span>
      {options.map(([id, l]) => (
        <button key={id} className={'chip' + (value === id ? ' on' : '')} onClick={() => onChange(id)}>{l}</button>
      ))}
    </div>
  );
}

/** NEW / TARGET HIT / SL HIT strip at the top of a card. Reads pick._isNew and pick._hit. */
export function StatusBadges({ pick }) {
  const h = pick._hit;
  if (!pick._isNew && !h) return null;
  const pill = (bg, fg, bd) => ({ fontSize: 10, fontWeight: 800, padding: '2px 9px', borderRadius: 20, background: bg, color: fg, border: `1px solid ${bd}` });
  return (
    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 8 }}>
      {pick._isNew && <span style={pill('#eff6ff', '#1d4ed8', '#bfdbfe')}>🆕 NEW this scan</span>}
      {h && (h.status === 'TARGET'
        ? <span style={pill('#f0fdf4', '#15803d', '#86efac')}>🎯 TARGET HIT @ ₹{(+h.price).toFixed(2)}</span>
        : <span style={pill('#fef2f2', '#b91c1c', '#fca5a5')}>🛑 SL HIT @ ₹{(+h.price).toFixed(2)}</span>)}
    </div>
  );
}

/** Phones: show only the key info; the rest opens on tap. Desktop: always full. */
export function CompactBody({ children, label = 'Details' }) {
  const isDesktop = useIsDesktop();
  const [open, setOpen] = useState(false);
  if (isDesktop) return <>{children}</>;
  return (
    <>
      {open && children}
      <button type="button" onClick={() => setOpen((o) => !o)} style={{
        width: '100%', marginTop: 6, padding: '7px 0', borderRadius: 9, border: '1px solid #e2e8f0',
        background: '#f8fafc', color: '#475569', fontSize: 11, fontWeight: 700, cursor: 'pointer',
      }}>{open ? `▴ Hide ${label.toLowerCase()}` : `▾ ${label}`}</button>
    </>
  );
}

/**
 * Stop-loss / target tracker. items = [{ id, price, ref, sl, target }] (memoise it).
 * The first time a live price crosses SL or target, it is recorded in store.hits and stays
 * until the next scan clears it.
 */
export function useLevelHits(store, items, enabled = true) {
  useEffect(() => {
    if (!enabled || !items.length) return;
    const cur = store.get().hits || {};
    let next = null;
    for (const it of items) {
      if (cur[it.id] || !(it.price > 0) || !(it.sl > 0) || !(it.target > 0) || !(it.ref > 0)) continue;
      const long = it.target > it.ref;
      const hitT = long ? it.price >= it.target : it.price <= it.target;
      const hitS = long ? it.price <= it.sl : it.price >= it.sl;
      if (hitT || hitS) { next = next || { ...cur }; next[it.id] = { status: hitT ? 'TARGET' : 'SL', price: it.price, at: Date.now() }; }
    }
    if (next) store.set({ hits: next });
  }, [items, enabled]); // eslint-disable-line
}

/** Flag picks that were not in the previous scan. prevSeen = Set | null (null on the very first scan → no flags). */
export function markNew(picks, prevSeen, keyOf) {
  return picks.map((p) => ({ ...p, _isNew: !!prevSeen && !prevSeen.has(keyOf(p)) }));
}
