import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import { resolveAccessToken } from '../services/api';
import { useMarketFeed } from '../hooks/useMarketFeed';
import { loadBars, loadQuotes, pool } from '../smart/smartData';
import { liveChg, retWithLive } from '../smart/live';
import '../smart/smart.css';

const HZ = [['today', 'Today', 0], ['1w', '1 week', 5], ['1m', '1 month', 21], ['3m', '3 months', 63]];
const NIFTY = 'NSE_INDEX|Nifty 50';
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);

export default function SectorMapPane() {
  const { token, stocks, onTokenExpired, setActiveTab, setPendingLookupSymbol, marketStatus } = useApp();
  const accessToken = resolveAccessToken(token);
  const [hz, setHz] = useState('today');
  const [sel, setSel] = useState(null);
  const [quotes, setQuotes] = useState({}); // key -> { ltp, prev } from REST (base values; live ticks override)
  const [hist, setHist] = useState({});   // key -> daily bars (loaded progressively)
  const [prog, setProg] = useState(null);
  const [err, setErr] = useState('');
  const [upd, setUpd] = useState('');
  const cancel = useRef(false);

  const universe = useMemo(() => stocks.filter((s) => s.key && s.sec), [stocks]);
  const fo = useMemo(() => universe.filter((s) => s.fo), [universe]);

  // live ticks for every stock + Nifty (the app's shared WebSocket; falls back to polling)
  const feedKeys = useMemo(() => [NIFTY, ...universe.map((s) => s.key)], [universe]);
  const { lastPrices, connected, wsMode } = useMarketFeed(accessToken, feedKeys, feedKeys.length > 1, { pollFallback: true, mode: 'ltpc' });

  // base values: batched REST quotes (previous close from net_change), refreshed every 2 minutes as a fallback
  const loadToday = useCallback(async () => {
    if (!accessToken || !universe.length) return;
    try {
      const q = await loadQuotes([NIFTY, ...universe.map((s) => s.key)], accessToken, onTokenExpired);
      setQuotes(q);
      setUpd(new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata' }));
      setErr('');
    } catch (e) { setErr('Could not load quotes: ' + e.message); }
  }, [accessToken, universe, onTokenExpired]);

  useEffect(() => { loadToday(); const id = setInterval(loadToday, 120000); return () => clearInterval(id); }, [loadToday]);

  // longer horizons: daily bars for F&O stocks + Nifty, progressive
  useEffect(() => {
    if (hz === 'today' || !accessToken || !fo.length) return undefined;
    cancel.current = false;
    const need = [{ key: NIFTY }, ...fo].filter((s) => !hist[s.key]);
    if (!need.length) return undefined;
    setProg({ done: 0, total: need.length });
    pool(need, async (s) => {
      const bars = await loadBars(s.key, 'D', accessToken, onTokenExpired);
      setHist((h) => ({ ...h, [s.key]: bars }));
    }, { concurrency: 3, isCancelled: () => cancel.current, onProgress: (done, total) => setProg(done >= total ? null : { done, total }) });
    return () => { cancel.current = true; };
  }, [hz, accessToken, fo]); // eslint-disable-line

  const n = HZ.find((h) => h[0] === hz)[2];
  const chgOf = useCallback((s) => {
    const lc = liveChg(quotes[s.key], lastPrices[s.key], wsMode !== 'poll');
    if (hz === 'today') return lc.chg;
    return retWithLive(hist[s.key], n, lc.ltp, Date.now() / 1000);
  }, [hz, quotes, lastPrices, wsMode, hist, n]);
  const niftyChg = chgOf({ key: NIFTY });
  const liveCount = useMemo(() => universe.filter((s) => lastPrices[s.key]?.ltp > 0).length, [universe, lastPrices]);

  const sectors = useMemo(() => {
    const by = {};
    for (const s of (hz === 'today' ? universe : fo)) {
      const c = chgOf(s); if (c == null) continue;
      (by[s.sec] ||= []).push({ ...s, chg: c });
    }
    return Object.entries(by).filter(([, a]) => a.length >= 2).map(([name, a]) => ({
      name, count: a.length, chg: mean(a.map((x) => x.chg)), up: a.filter((x) => x.chg > 0).length, stocks: a.sort((x, y) => y.chg - x.chg),
    })).sort((a, b) => b.chg - a.chg);
  }, [universe, fo, chgOf, hz]);

  const selSec = sectors.find((s) => s.name === sel) || null;
  const ext = Math.max(1, Math.ceil(Math.max(0, ...sectors.map((s) => Math.abs(s.chg)), Math.abs(niftyChg || 0)) * 1.25));
  const hostRef = useRef(null);
  const [cw, setCw] = useState(360);
  useEffect(() => { const el = hostRef.current; if (!el) return undefined; const ro = new ResizeObserver(() => setCw(el.clientWidth)); ro.observe(el); setCw(el.clientWidth); return () => ro.disconnect(); }, []);
  const narrow = cw < 560;
  const W = Math.max(280, cw - 8), H = narrow ? 340 : 400, PAD = 36;
  const order = useMemo(() => [...sectors].sort((a, b) => a.name.localeCompare(b.name)), [sectors]);
  const X = (i) => PAD + 14 + (i * (W - PAD * 2 - 28)) / Math.max(1, order.length - 1);
  const Y = (v) => H / 2 - (v / ext) * (H / 2 - 24);
  const R = (c) => (narrow ? 6 + Math.sqrt(c) * 1.7 : 10 + Math.sqrt(c) * 3.2);
  const col = (v, a = 1) => (v >= 0 ? `rgba(22,163,74,${a})` : `rgba(220,38,38,${a})`);

  return (
    <div className="sm-wrap">
      <div className="sm-h">
        <h2>Sector Map</h2>
        <span className="m">Which sectors are beating Nifty, and the stocks inside them</span>
        <span className="sm-pill" style={{ background: liveCount ? '#dcfce7' : '#f1f5f9', color: liveCount ? '#15803d' : '#64748b' }}>{liveCount ? `● LIVE ${liveCount}/${universe.length} · ${wsMode === 'poll' ? 'polling every 15s' : connected ? 'WebSocket' : 'connecting'}` : marketStatus?.open ? '… waiting for ticks' : 'Market closed' + (upd ? ' · quotes ' + upd : '')}</span>
      </div>
      <div className="sm-bar">
        {HZ.map(([id, l]) => <button key={id} className={'sm-chip' + (hz === id ? ' on' : '')} onClick={() => { setHz(id); setSel(null); }}>{l}</button>)}
        <button className="sm-chip" onClick={loadToday}>↻ Refresh</button>
      </div>
      {hz !== 'today' && <div className="sm-mu" style={{ fontSize: 11 }}>{hz === 'today' ? '' : 'Longer horizons use daily candles of F&O stocks (equal-weight average per sector).'}</div>}
      {prog && <div><div className="sm-prog"><i style={{ width: (prog.done / prog.total) * 100 + '%' }} /></div><div className="sm-mu" style={{ fontSize: 11 }}>Loading history {prog.done}/{prog.total}…</div></div>}
      {err && <div className="sm-err">{err}</div>}

      <div className="sm-grid two">
        <div className="sm-card" style={{ padding: 6 }} ref={hostRef}>
          {!sectors.length ? <div className="sm-row sm-mu" style={{ padding: 20 }}>Loading sectors…</div> : (
            <svg viewBox={`0 0 ${W} ${H + 30}`} width={W} height={H + 30} style={{ width: '100%', height: 'auto', display: 'block' }}>
              <rect x="0" y="0" width={W} height={Y(niftyChg || 0)} fill="rgba(22,163,74,.05)" />
              <rect x="0" y={Y(niftyChg || 0)} width={W} height={H - Y(niftyChg || 0)} fill="rgba(220,38,38,.05)" />
              {[-1, -0.5, 0, 0.5, 1].map((f) => { const v = f * ext; return (<g key={f}><line x1={PAD} x2={W - 10} y1={Y(v)} y2={Y(v)} stroke="#e2e8f0" strokeWidth="1" /><text x="4" y={Y(v) + 4} fontSize="10" fill="#94a3b8">{v > 0 ? '+' : ''}{v.toFixed(1)}%</text></g>); })}
              {niftyChg != null && (<g><line x1={PAD} x2={W - 10} y1={Y(niftyChg)} y2={Y(niftyChg)} stroke="#2563eb" strokeWidth="2" /><text x={W - 12} y={Y(niftyChg) - 5} textAnchor="end" fontSize="11" fontWeight="800" fill="#2563eb">NIFTY 50 {niftyChg > 0 ? '+' : ''}{niftyChg.toFixed(2)}%</text></g>)}
              {order.map((s, i) => {
                const run = niftyChg != null && s.chg - niftyChg >= 1;
                return (
                  <g key={s.name} style={{ cursor: 'pointer' }} onClick={() => setSel(s.name === sel ? null : s.name)}>
                    <circle cx={X(i)} cy={Y(s.chg)} r={R(s.count)} fill={col(s.chg, 0.22)} stroke={col(s.chg)} strokeWidth={sel === s.name ? 3 : run ? 2.5 : 1.2} />
                    {(() => {
                      const lvl = narrow ? i % 3 : 0, r = R(s.count), nm = s.name.length > (narrow ? 9 : 13) ? s.name.slice(0, narrow ? 8 : 12) + '…' : s.name;
                      const ly = lvl === 2 ? Y(s.chg) + r + 11 : Y(s.chg) - r - 4 - (lvl === 1 ? 11 : 0);
                      const rk = sectors.indexOf(s), showLbl = rk < 4 || rk >= sectors.length - 4 || run || sel === s.name;
                      return narrow ? (<>
                        {showLbl && <text x={X(i)} y={ly} textAnchor="middle" fontSize="9" fontWeight="800" fill="#0f172a">{nm}</text>}
                        {r >= 12 && <text x={X(i)} y={Y(s.chg) + 3} textAnchor="middle" fontSize="8" fontWeight="700" fill={s.chg >= 0 ? '#15803d' : '#b91c1c'}>{s.chg > 0 ? '+' : ''}{s.chg.toFixed(1)}</text>}
                      </>) : (<>
                        <text x={X(i)} y={Y(s.chg) - 1} textAnchor="middle" fontSize="10" fontWeight="800" fill="#0f172a">{nm}</text>
                        <text x={X(i)} y={Y(s.chg) + 11} textAnchor="middle" fontSize="10" fontWeight="700" fill={s.chg >= 0 ? '#15803d' : '#b91c1c'}>{s.chg > 0 ? '+' : ''}{s.chg.toFixed(2)}%</text>
                      </>);
                    })()}
                    {run && !narrow && <text x={X(i)} y={Y(s.chg) - R(s.count) - 4} textAnchor="middle" fontSize="8" fontWeight="800" fill="#15803d">RUNNING</text>}
                  </g>
                );
              })}
            </svg>
          )}
          <div className="sm-mu" style={{ fontSize: 10.5, padding: '0 6px 6px' }}>Higher = stronger · above the blue Nifty line = beating the market · bigger bubble = more stocks · tap a sector to open it · RUNNING = 1%+ ahead of Nifty (thick outline){narrow ? ' · on a phone only the strongest and weakest are named; the list below has all' : ''}</div>
        </div>

        <div className="sm-card">
          <h3>{selSec ? selSec.name + ' · stocks' : 'All sectors · ' + (HZ.find((h) => h[0] === hz)[1])}</h3>
          {!selSec && sectors.map((s, i) => (
            <div key={s.name} className="sm-bars" style={{ gridTemplateColumns: '18px 1fr 70px 52px', margin: '3px 0', cursor: 'pointer' }} onClick={() => setSel(s.name)}>
              <span className="sm-mu">{i + 1}</span><span>{s.name} <span className="sm-mu">{s.up}/{s.count}</span></span>
              <span className="sm-track"><span className="sm-fill" style={{ display: 'block', width: Math.min(100, (Math.abs(s.chg) / ext) * 100) + '%', background: s.chg >= 0 ? '#16a34a' : '#dc2626' }} /></span>
              <b className={s.chg >= 0 ? 'sm-up' : 'sm-dn'} style={{ textAlign: 'right' }}>{s.chg > 0 ? '+' : ''}{s.chg.toFixed(2)}%</b>
            </div>
          ))}
          {selSec && (<>
            <button className="sm-chip" onClick={() => setSel(null)}>← All sectors</button>
            <div className="sm-row sm-mu" style={{ margin: '6px 0' }}>{selSec.up} of {selSec.count} up · {niftyChg != null ? (selSec.chg - niftyChg >= 0 ? 'beating' : 'trailing') + ' Nifty by ' + Math.abs(selSec.chg - niftyChg).toFixed(2) + '%' : ''}</div>
            {selSec.stocks.map((s) => (
              <div key={s.key} className="sm-bars" style={{ gridTemplateColumns: '1fr 60px', margin: '3px 0', cursor: 'pointer' }}
                onClick={() => { setPendingLookupSymbol?.(s.s); setActiveTab?.('lookup'); }}>
                <span><b>{s.s}</b> <span className="sm-mu">{s.n}</span></span>
                <b className={s.chg >= 0 ? 'sm-up' : 'sm-dn'} style={{ textAlign: 'right' }}>{s.chg > 0 ? '+' : ''}{s.chg.toFixed(2)}%</b>
              </div>
            ))}
          </>)}
        </div>
      </div>
      <div className="sm-mu" style={{ fontSize: 10.5, marginTop: 10 }}>Sector = the sector tag on each stock in your instrument list; average of stocks, equal weight. Educational, not investment advice.</div>
    </div>
  );
}
