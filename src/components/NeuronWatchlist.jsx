import React, { useEffect, useState } from 'react';
import { MAX_WATCH, readWatchlist, updateWatchlist } from '../services/neuronWatchlist';

const chip = { display: 'inline-flex', alignItems: 'center', gap: 4, border: '1px solid #c7d2fe', background: '#eef2ff', color: '#4338ca', borderRadius: 6, padding: '2px 4px 2px 8px', fontSize: 11, fontWeight: 700 };
const bare = { border: 0, background: 'none', color: 'inherit', font: 'inherit', cursor: 'pointer', padding: '2px 4px' };

export default function NeuronWatchlist({ gh, userId, inst, onPick }) {
  const [list, setList] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    setList(null); setError('');
    if (userId) readWatchlist(gh, userId).then((l) => { if (live) setList(l); }).catch((e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [gh, userId]);

  async function change(fn) {
    setBusy(true); setError('');
    try { setList(await updateWatchlist(gh, userId, fn)); } catch (e) { setError(e.message); }
    setBusy(false);
  }

  const listed = inst && list?.some((x) => x.s === inst.s);
  return (
    <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 12, padding: 12, marginBottom: 10 }}>
      <div style={{ fontSize: 12.5, fontWeight: 800, color: '#0f172a' }}>Auto daily forecast {list ? `(${list.length}/${MAX_WATCH})` : ''}</div>
      <div style={{ fontSize: 10.5, color: '#64748b', margin: '4px 0 8px' }}>Runs on trading days around 4 PM IST.</div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {(list || []).map((x) => (
          <span key={x.s} style={chip}>
            <button style={{ ...bare, padding: 0 }} onClick={() => onPick(x.s)}>{x.s}</button>
            <button style={bare} disabled={busy} aria-label={`Remove ${x.s}`} onClick={() => change((l) => l.filter((y) => y.s !== x.s))}>×</button>
          </span>
        ))}
        {list?.length === 0 && <span style={{ fontSize: 11, color: '#64748b' }}>No stocks yet. Search one, then add it.</span>}
      </div>
      {inst?.key && list && !listed && (
        <button
          disabled={busy || list.length >= MAX_WATCH}
          onClick={() => change((l) => [...l.filter((y) => y.s !== inst.s), { s: inst.s, n: inst.n || '', key: inst.key }])}
          style={{ ...chip, cursor: 'pointer', marginTop: 8, padding: '6px 10px' }}
        >+ Add {inst.s}</button>
      )}
      {error && <div style={{ fontSize: 11, color: '#b91c1c', marginTop: 6 }}>{error}</div>}
    </div>
  );
}
