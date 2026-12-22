import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import { hasGh, readSwingResults, startSwingRun, latestSwingRun, codeRepoInfo } from '../smart/swingLabService';
import { syncUpstoxTokenToGithub } from '../services/githubSecretSync';
import { resolveAccessToken } from '../services/api';
import { EXIT_NAMES } from '../smart/swingEngine';
import '../smart/smart.css';

const fmt = (x, d = 1) => (x == null || !Number.isFinite(x) ? '—' : Number(x).toFixed(d));
const sgn = (x, d = 1) => (x == null || !Number.isFinite(x) ? '—' : (x > 0 ? '+' : '') + Number(x).toFixed(d));
const cls = (x) => (x > 0 ? 'sm-up' : x < 0 ? 'sm-dn' : 'sm-mu');

function Curve({ eq, showOff }) {
  const W = 800, H = 260, P = 34;
  const lines = [['nifty', '#ea580c', 'Nifty 50'], ['universe', '#94a3b8', 'Equal-weight universe'], ...(showOff ? [['noFilter', '#7dd3fc', 'System, no Nifty filter']] : []), ['system', '#2563eb', 'Swing system']];
  const all = lines.flatMap(([k]) => eq[k]).filter(Number.isFinite);
  const lo = Math.min(...all), hi = Math.max(...all), n = eq.dates.length;
  const X = (i) => P + (i * (W - P - 8)) / Math.max(1, n - 1), Y = (v) => H - 20 - ((v - lo) / (hi - lo || 1)) * (H - 36);
  const yrs = []; eq.dates.forEach((d, i) => { if (i === 0 || d.slice(0, 4) !== eq.dates[i - 1].slice(0, 4)) yrs.push([d.slice(0, 4), i]); });
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block' }}>
        {[0, 0.25, 0.5, 0.75, 1].map((f) => { const v = lo + f * (hi - lo); return <g key={f}><line x1={P} x2={W - 8} y1={Y(v)} y2={Y(v)} stroke="#e2e8f0" /><text x="2" y={Y(v) + 3} fontSize="9" fill="#94a3b8">{Math.round(v / 1000)}k</text></g>; })}
        {yrs.map(([y, i]) => <text key={y} x={X(i)} y={H - 4} fontSize="9" fill="#94a3b8">{y}</text>)}
        {lines.map(([k, c]) => <polyline key={k} fill="none" stroke={c} strokeWidth={k === 'system' ? 2.4 : 1.5} strokeDasharray={k === 'noFilter' ? '4 3' : ''} points={eq[k].map((v, i) => (Number.isFinite(v) ? `${X(i)},${Y(v)}` : '')).filter(Boolean).join(' ')} />)}
      </svg>
      <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 11, color: '#475569' }}>
        {lines.map(([k, c, l]) => <span key={k}><b style={{ color: c }}>━</b> {l}</span>)}
      </div>
    </div>
  );
}

export default function SwingLabPane() {
  const { gh, token, lg, showToast, setActiveTab, setPendingLookupSymbol } = useApp();
  const [data, setData] = useState(null);
  const [state, setState] = useState('loading'); // loading | none | ready | error
  const [err, setErr] = useState('');
  const [run, setRun] = useState(null);
  const [lastRun, setLastRun] = useState(null);
  const [busy, setBusy] = useState(false);
  const [onlyWorking, setOnlyWorking] = useState(true);
  const [showOff, setShowOff] = useState(false);
  const [open, setOpen] = useState(null);
  const [sort, setSort] = useState('net');
  const poll = useRef(null);

  const load = useCallback(async () => {
    if (!hasGh(gh)) { setState('error'); setErr('GitHub is not configured — add your GitHub token, user and repo in Settings.'); return; }
    try { const d = await readSwingResults(gh); setData(d); setState(d ? 'ready' : 'none'); setErr(''); }
    catch (e) { setState('error'); setErr(e.message); }
  }, [gh]);

  useEffect(() => { load(); if (hasGh(gh)) latestSwingRun(gh).then((r) => { if (r) { setLastRun(r); if (r.status !== 'completed') setRun(r); } }).catch(() => {}); return () => clearInterval(poll.current); }, [load]); // eslint-disable-line

  const follow = useCallback((since) => {
    clearInterval(poll.current);
    poll.current = setInterval(async () => {
      const r = await latestSwingRun(gh).catch(() => null);
      if (!r || r.createdAt < since - 60000) return;
      setRun(r); setLastRun(r);
      if (r.status === 'completed') { clearInterval(poll.current); if (r.conclusion === 'success') load(); }
    }, 15000);
  }, [gh, load]);

  const start = async () => {
    setBusy(true); setErr('');
    try {
      // The workflow runs in the CODE repo and reads its own UPSTOX_ACCESS_TOKEN secret: copy today's token there first
      // (same sync the app does at login, but pointed at the code repo instead of the data repo).
      const cr = codeRepoInfo();
      const synced = await syncUpstoxTokenToGithub({ token: gh.token, user: cr.user, repo: cr.repo }, resolveAccessToken(token), lg, showToast);
      if (!synced) setErr(`Could not copy today's Upstox token to ${cr.user}/${cr.repo} (your GitHub token probably lacks "Secrets: Read and write" on that repo). Starting the run anyway — it will fail unless that repo's UPSTOX_ACCESS_TOKEN secret is already current.`);
      const t = await startSwingRun(gh, 'top500'); setRun({ status: 'queued' }); follow(t);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  const rows = useMemo(() => {
    if (!data) return [];
    const a = data.stats.filter((r) => (onlyWorking ? r.working : true));
    return [...a].sort((x, y) => (y[sort] ?? -1e9) - (x[sort] ?? -1e9)).slice(0, 60);
  }, [data, onlyWorking, sort]);

  const running = run && run.status !== 'completed';
  const S = data?.system, M = S?.metrics;
  const years = useMemo(() => (M ? [...new Set(Object.values(M).flatMap((m) => Object.keys(m?.years || {})))].sort() : []), [M]);
  const open_ = (s) => { setPendingLookupSymbol?.(s); setActiveTab?.('lookup'); };

  return (
    <div className="sm-wrap">
      <div className="sm-h">
        <h2>Swing Lab</h2>
        <span className="m">Holds of 2–40 days in delivery, tested on years of NSE daily candles after every cost.</span>
      </div>

      <div className="sm-bar">
        <button className="sm-chip on" disabled={busy || running} onClick={start}>{running ? 'Running…' : busy ? 'Starting…' : '▶ Run now'}</button>
        <button className="sm-chip" onClick={load}>↻ Reload results</button>
        {data && <span className="sm-mu" style={{ fontSize: 11 }}>Newest candle: {data.to} · generated {new Date(data.generated).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })} IST</span>}
        {run?.url && <a className="sm-mu" style={{ fontSize: 11 }} href={run.url} target="_blank" rel="noreferrer">view run ↗</a>}
      </div>
      <div className="sm-mu" style={{ fontSize: 11 }}>Run now first copies today's Upstox token to the Scanner repo's secret, so there is no manual step. The automatic after-close run uses the token from the last time you tapped it (or logged in) that day.</div>
      {data && <div className="sm-mu" style={{ fontSize: 11 }}>A day's candle is final only after the close, so a run before then (or on a weekend) ends on the previous trading day: results stay the same until the next close. {lastRun ? `Last run: ${lastRun.status === 'completed' ? lastRun.conclusion : lastRun.status}, started ${new Date(lastRun.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false })} IST.` : ''}</div>}
      {running && <div className="sm-row sm-mu">The Action is downloading candles and testing 23 strategies (about 10–25 minutes). This page reloads when it finishes.</div>}
      {run?.status === 'completed' && run.conclusion !== 'success' && <div className="sm-err">The last run ended with "{run.conclusion}". Open the run link for the log (an expired UPSTOX_ACCESS_TOKEN secret is the usual cause).</div>}
      {err && <div className="sm-err">{err}</div>}
      {state === 'loading' && <div className="sm-row sm-mu">Loading…</div>}
      {state === 'none' && <div className="sm-card"><div className="sm-row">No results yet. Tap <b>Run now</b> to start the first run (it saves <code>swing-lab/results.json</code> in your data repo). It also runs by itself every weekday after the close.</div></div>}

      {data && (<>
        <div className="sm-bar">
          {[['Stocks', data.stocks], ['Trades simulated', data.trades.toLocaleString('en-IN')], ['Strategies tested', data.strategies], ['Working', data.working], ['Cost / round trip', data.costPct + '%']].map(([l, v]) => <span key={l} className="sm-pill">{l} <b>{v}</b></span>)}
        </div>

        <div className="sm-card" style={{ background: '#f0fdf4', borderColor: '#bbf7d0' }}>
          <div className="sm-row"><b>Your backtest on your own data:</b> {S.label} made <b>{fmt(M.system.cagr)}% a year</b> with a worst drawdown of <b>{fmt(M.system.maxDD)}%</b>, against {fmt(M.universe.cagr)}% for the equal-weight universe and {fmt(M.nifty.cagr)}% for Nifty, after delivery costs. Without the Nifty filter: {fmt(M.noFilter.cagr)}% a year, drawdown {fmt(M.noFilter.maxDD)}%.</div>
          <div className="sm-row"><b>Read this before you trade it:</b> the stock list is today's ({data.universe}), so stocks that later fell out of the index are missing. That survivorship bias flatters every long test, and live results will differ. Use the radar as a paper watchlist, not proof of an edge. Educational, not investment advice.</div>
        </div>

        <div className="sm-grid two" style={{ marginTop: 12 }}>
          <div className="sm-card">
            <h3>The system · after delivery costs ({data.costPct}% a round trip)</h3>
            <div style={{ fontWeight: 800, fontSize: 13, marginBottom: 6 }}>{S.label}</div>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ borderCollapse: 'collapse', fontSize: 12, minWidth: 420 }}>
                <thead><tr className="sm-mu" style={{ textAlign: 'right' }}><th style={{ textAlign: 'left' }} /> <th>CAGR</th><th>Max DD</th><th>Sharpe</th>{years.map((y) => <th key={y}>{y}</th>)}</tr></thead>
                <tbody>
                  {[['Swing system', M.system], ['No Nifty filter', M.noFilter], ['Equal-weight universe', M.universe], ['Nifty 50', M.nifty]].map(([n, m]) => (
                    <tr key={n} style={{ textAlign: 'right', borderTop: '1px solid #e2e8f0' }}>
                      <td style={{ textAlign: 'left', fontWeight: 700, padding: '4px 8px 4px 0' }}>{n}</td>
                      <td className={cls(m.cagr)}>{fmt(m.cagr)}%</td><td className="sm-dn">{fmt(m.maxDD)}%</td><td>{fmt(m.sharpe, 2)}</td>
                      {years.map((y) => <td key={y} className={cls(m.years[y])}>{sgn(m.years[y])}%</td>)}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div style={{ margin: '8px 0 4px' }}><button className={'sm-chip' + (showOff ? ' on' : '')} onClick={() => setShowOff((v) => !v)}>Compare no-filter line</button></div>
            <Curve eq={S.equity} showOff={showOff} />
            <div className="sm-mu" style={{ fontSize: 11, marginTop: 6 }}>
              Why the line goes flat: those are cash periods, not missing data. When Nifty closes under its 200-day average the system stops buying and lets open trades finish, so it sat in cash on {S.cashDays} of {S.totalDays} days.
              {S.skipped.n ? ` The ${S.skipped.n} breakouts it skipped in those periods averaged ${sgn(S.skipped.avgNet, 2)}% each after costs.` : ''}
            </div>
          </div>

          <div className="sm-card">
            <h3>Today</h3>
            <div className="sm-row"><b className={data.today.marketOn ? 'sm-up' : 'sm-dn'}>Market filter {data.today.marketOn ? 'ON: new buys allowed' : 'OFF: no new buys'}</b><br />Nifty {data.today.niftyClose} vs 200-DMA {data.today.niftySma200} ({sgn((data.today.niftyClose / data.today.niftySma200 - 1) * 100)}%) · as of {data.today.date}</div>
            <h3 style={{ marginTop: 12 }}>The rules</h3>
            <ol style={{ margin: 0, paddingLeft: 18 }}>{S.rules.map((r, i) => <li key={i} className="sm-row">{r}</li>)}</ol>
          </div>
        </div>

        <div className="sm-card" style={{ marginTop: 12 }}>
          <h3>Radar · setups on the latest close ({data.today.date})</h3>
          {!data.setups.length && <div className="sm-row sm-mu">No stock is triggered or forming right now.</div>}
          <div style={{ overflowX: 'auto' }}>
            {data.setups.length > 0 && (
              <table style={{ borderCollapse: 'collapse', fontSize: 12, minWidth: 520, width: '100%' }}>
                <thead><tr className="sm-mu" style={{ textAlign: 'right' }}><th style={{ textAlign: 'left' }}>Stock</th><th style={{ textAlign: 'left' }}>State</th><th>Close</th><th>Buy / trigger</th><th>Stop</th><th>Target</th><th>Risk%</th><th>RS63</th></tr></thead>
                <tbody>
                  {data.setups.map((s) => (
                    <tr key={s.sym} style={{ textAlign: 'right', borderTop: '1px solid #e2e8f0', cursor: 'pointer' }} onClick={() => open_(s.sym)}>
                      <td style={{ textAlign: 'left', fontWeight: 700, padding: '4px 8px 4px 0' }}>{s.sym}</td>
                      <td style={{ textAlign: 'left' }}><span className="sm-pill" style={{ background: s.state === 'TRIGGERED' ? '#dcfce7' : '#fef9c3' }}>{s.state === 'TRIGGERED' ? 'BUY next open' : 'Forming'}</span></td>
                      <td>{s.close}</td><td>{s.entry ?? s.trigger}</td><td className="sm-dn">{s.stop}</td><td className="sm-up">{s.target}</td><td>{fmt(s.riskPct, 2)}</td><td>{sgn(s.rs63)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
          <div className="sm-mu" style={{ fontSize: 10.5, marginTop: 6 }}>FORMING = tight near its 52-week high and above the trigger price waiting to break; TRIGGERED = the rules fired at this close. A paper watchlist, not a recommendation.</div>
        </div>

        <div className="sm-card" style={{ marginTop: 12 }}>
          <h3>All strategies × exits · {data.cut} splits in-sample / out-of-sample</h3>
          <div className="sm-bar" style={{ marginTop: 0 }}>
            <button className={'sm-chip' + (onlyWorking ? ' on' : '')} onClick={() => setOnlyWorking(true)}>Working ({data.working})</button>
            <button className={'sm-chip' + (!onlyWorking ? ' on' : '')} onClick={() => setOnlyWorking(false)}>All ({data.stats.length})</button>
            {[['net', 'Net %'], ['oosNet', 'Out-of-sample'], ['excess', 'Excess']].map(([k, l]) => <button key={k} className={'sm-chip' + (sort === k ? ' on' : '')} onClick={() => setSort(k)}>Sort: {l}</button>)}
          </div>
          <div className="sm-mu" style={{ fontSize: 11, marginBottom: 6 }}>"Working" = at least 100 trades, positive after costs overall and out-of-sample, ahead of the equal-weight universe, and positive in at least half of the years.</div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ borderCollapse: 'collapse', fontSize: 12, minWidth: 620, width: '100%' }}>
              <thead><tr className="sm-mu" style={{ textAlign: 'right' }}><th style={{ textAlign: 'left' }}>Strategy · exit</th><th>Trades</th><th>Win%</th><th>Net%</th><th>R</th><th>Days</th><th>Excess</th><th>In-sample</th><th>Out-of-sample</th><th>Yrs +</th></tr></thead>
              <tbody>
                {rows.map((r) => {
                  const k = r.strat + r.exit;
                  return (
                    <React.Fragment key={k}>
                      <tr style={{ textAlign: 'right', borderTop: '1px solid #e2e8f0', cursor: 'pointer' }} onClick={() => setOpen(open === k ? null : k)}>
                        <td style={{ textAlign: 'left', padding: '4px 8px 4px 0' }}><b>{r.strat}</b> <span className="sm-mu">· {EXIT_NAMES[r.exit]}</span></td>
                        <td>{r.n}</td><td>{fmt(r.win)}</td><td className={cls(r.net)}>{sgn(r.net, 2)}</td><td>{fmt(r.R, 2)}</td><td>{fmt(r.days)}</td><td className={cls(r.excess)}>{sgn(r.excess, 2)}</td><td className={cls(r.isNet)}>{sgn(r.isNet, 2)}</td><td className={cls(r.oosNet)}>{sgn(r.oosNet, 2)}</td><td>{r.yearsPos}</td>
                      </tr>
                      {open === k && <tr><td colSpan="10" className="sm-mu" style={{ fontSize: 11, padding: '2px 0 6px' }}>Average net % per entry year: {Object.entries(r.years).map(([y, v]) => `${y}: ${sgn(v, 2)}`).join(' · ')}</td></tr>}
                    </React.Fragment>
                  );
                })}
                {!rows.length && <tr><td colSpan="10" className="sm-mu" style={{ padding: 10 }}>No strategy passes the "working" test in this run.</td></tr>}
              </tbody>
            </table>
          </div>
        </div>

        <div className="sm-card" style={{ marginTop: 12 }}>
          <h3>Latest closed trades of the system</h3>
          {S.recent.map((t, i) => (
            <div key={i} className="sm-row" style={{ display: 'flex', gap: 10, justifyContent: 'space-between', cursor: 'pointer' }} onClick={() => open_(t.sym)}>
              <span><b>{t.sym}</b> <span className="sm-mu">{t.dIn} → {t.dOut} · {t.days}d</span></span>
              <span className={cls(t.net)}><b>{sgn(t.net, 2)}%</b> <span className="sm-mu">{sgn(t.R, 2)}R</span></span>
            </div>
          ))}
        </div>
      </>)}
      <div className="sm-mu" style={{ fontSize: 10.5, marginTop: 10 }}>Rules are fixed before each test and applied with no look-ahead: a signal at the close, entry at the next open, a stop set before entry. Educational software, not investment advice.</div>
    </div>
  );
}
