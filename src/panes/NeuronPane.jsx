import React, { useEffect, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import {
  hasGh, readForecast, dispatchForecast, latestRun, activeRuns, checkHolding,
} from '../services/neuronService';

// Light colours only — the app's dark theme inverts the page, so nothing here sets a dark background.
const ALGOS = [
  { id: 'lstm', name: 'LSTM', sub: 'Long Short-Term Memory' },
  { id: 'bilstm', name: 'BiLSTM', sub: 'Bidirectional LSTM' },
  { id: 'gru', name: 'GRU', sub: 'Gated Recurrent Unit' },
  { id: 'cnn_lstm', name: 'CNN-LSTM', sub: 'Convolutional + LSTM' },
  { id: 'all', name: 'All & Compare', sub: 'Compare all 4 algorithms' },
];
const SIG = {
  BUY: { bg: '#dcfce7', fg: '#15803d' },
  SELL: { bg: '#fee2e2', fg: '#b91c1c' },
  HOLD: { bg: '#fef3c7', fg: '#b45309' },
};
const REGIME = { BULL: '#16a34a', BEAR: '#dc2626', SIDEWAYS: '#d97706' };
const UP = '#16a34a';
const DN = '#dc2626';
const RECENT_KEY = 'neuron_recent';

const inr = (n) => (n == null || isNaN(n) ? '—' : '₹' + Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 }));
const num2 = (n) => (n == null || isNaN(n) ? '—' : Number(n).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));
const sgn = (n) => (n >= 0 ? '+' : '') + Number(n).toFixed(2) + '%';
function ago(iso) {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (m < 60) return m + ' min ago';
  if (m < 1440) return Math.round(m / 60) + ' h ago';
  return Math.round(m / 1440) + ' d ago';
}

function useIsMobile() {
  const q = '(max-width: 700px)';
  const [m, setM] = useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setM(mq.matches);
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return m;
}
const shortDate = (d) => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: '2-digit', month: 'short' });

function Card({ title, right, children, accent = '#4f46e5' }) {
  return (
    <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 14, overflow: 'hidden', marginBottom: 12, boxShadow: '0 1px 4px rgba(0,0,0,.04)' }}>
      {title && (
        <div style={{ padding: '10px 14px', borderBottom: '1px solid #e2e8f0', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
            <div style={{ width: 3, height: 14, borderRadius: 2, background: accent, flexShrink: 0 }} />
            <span style={{ fontSize: 11, fontWeight: 800, color: '#0f172a', letterSpacing: 0.2 }}>{title}</span>
          </div>
          {right}
        </div>
      )}
      <div style={{ padding: '12px 14px' }}>{children}</div>
    </div>
  );
}

function SigPill({ s }) {
  if (!s?.label) return <span style={{ color: '#94a3b8' }}>—</span>;
  const c = SIG[s.label] || SIG.HOLD;
  return (
    <span style={{ background: c.bg, color: c.fg, borderRadius: 999, padding: '2px 9px', fontSize: 10.5, fontWeight: 800, whiteSpace: 'nowrap' }}>
      {s.label}{s.confidence != null ? ` ${Number(s.confidence).toFixed(1)}%` : ''}
    </span>
  );
}

const th = { textAlign: 'right', padding: '8px 10px', fontSize: 10, fontWeight: 700, color: '#64748b', letterSpacing: 0.5, whiteSpace: 'nowrap', borderBottom: '1px solid #e2e8f0' };
const td = { textAlign: 'right', padding: '9px 10px', fontSize: 12, fontFamily: 'ui-monospace,Consolas,monospace', whiteSpace: 'nowrap', borderBottom: '1px solid #f1f5f9' };

// ── SVG candlestick chart with optional forecast overlay ──
function CandleChart({ hist, forecast, lastClose, compact }) {
  const bars = (hist || []).slice(compact ? -40 : -60);
  if (!bars.length) return <div style={{ color: '#94a3b8', fontSize: 12 }}>No price history in this forecast.</div>;
  const fc = forecast || [];
  const W = compact ? 420 : 720, H = 300, L = 8, R = 52, T = 12, B = 22;
  const n = bars.length + fc.length;
  const step = (W - L - R) / n;
  const x = (i) => L + (i + 0.5) * step;
  const prices = bars.flatMap((b) => [b.high, b.low]).concat(fc.flatMap((f) => [f.high, f.low, f.close]));
  const lo = Math.min(...prices), hi = Math.max(...prices), span = hi - lo || 1;
  const y = (p) => T + ((hi - p) / span) * (H - T - B);
  const ticks = [0, 1, 2, 3, 4].map((k) => lo + (span * k) / 4);
  const bw = Math.max(2, step * 0.6);
  const line = [[x(bars.length - 1), y(lastClose ?? bars[bars.length - 1].close)]].concat(fc.map((f, i) => [x(bars.length + i), y(f.close)]));
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', height: 'auto', display: 'block' }} role="img" aria-label="Candlestick chart with forecast">
      {ticks.map((t, i) => (
        <g key={i}>
          <line x1={L} x2={W - R} y1={y(t)} y2={y(t)} stroke="#eef2f7" />
          <text x={W - R + 6} y={y(t) + 3} fontSize="10" fill="#64748b">{t.toFixed(t > 1000 ? 0 : 1)}</text>
        </g>
      ))}
      {bars.map((b, i) => {
        const o = b.open ?? b.close;
        const up = b.close >= o;
        const c = up ? UP : DN;
        return (
          <g key={b.date}>
            <line x1={x(i)} x2={x(i)} y1={y(b.high)} y2={y(b.low)} stroke={c} />
            <rect x={x(i) - bw / 2} y={y(Math.max(o, b.close))} width={bw} height={Math.max(1, Math.abs(y(o) - y(b.close)))} fill={c} />
          </g>
        );
      })}
      {fc.length > 0 && (
        <g>
          <line x1={x(bars.length - 0.5)} x2={x(bars.length - 0.5)} y1={T} y2={H - B} stroke="#cbd5e1" strokeDasharray="3 3" />
          {fc.map((f, i) => (
            <line key={'r' + i} x1={x(bars.length + i)} x2={x(bars.length + i)} y1={y(f.high)} y2={y(f.low)} stroke="#a5b4fc" strokeWidth="3" strokeLinecap="round" />
          ))}
          <polyline points={line.map((p) => p.join(',')).join(' ')} fill="none" stroke="#4f46e5" strokeWidth="1.6" strokeDasharray="5 4" />
          {fc.map((f, i) => {
            const c = SIG[f.signal?.label]?.fg || '#4f46e5';
            return (
              <g key={'m' + i}>
                <circle cx={x(bars.length + i)} cy={y(f.close)} r="4" fill={c} />
                {f.signal?.label && <text x={x(bars.length + i)} y={y(f.high) - 6} fontSize="9" fontWeight="700" textAnchor="middle" fill={c}>{f.signal.label}</text>}
              </g>
            );
          })}
        </g>
      )}
      <text x={L} y={H - 6} fontSize="10" fill="#64748b">{bars[0].date}</text>
      <text x={W - R} y={H - 6} fontSize="10" fill="#64748b" textAnchor="end">{fc.length ? fc[fc.length - 1].date : bars[bars.length - 1].date}</text>
    </svg>
  );
}

function ForecastTable({ algo, compact }) {
  const f = algo.forecast || [];
  const cp = compact ? { padding: '8px 4px', fontSize: 11 } : {};
  const cph = compact ? { padding: '6px 4px', fontSize: 9 } : {};
  const mn = (k) => Math.min(...f.map((d) => d[k]));
  const mx = (k) => Math.max(...f.map((d) => d[k]));
  return (
    <Card title={`${algo.name} — 5-Day Forecast`} right={<span style={{ fontSize: 10.5, color: '#4f46e5', fontWeight: 700, fontFamily: 'ui-monospace,Consolas,monospace' }}>RMSE {algo.rmse}</span>}>
      <div style={{ overflowX: 'auto', margin: '-4px -6px' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: compact ? 0 : 520 }}>
          <thead>
            <tr>
              {(compact ? ['DATE', 'HIGH', 'LOW', 'CLOSE', 'SIGNAL'] : ['DATE', 'HIGH', 'LOW', 'CLOSE', 'PREV CLOSE', 'SIGNAL']).map((h, i) => <th key={h} style={{ ...th, ...cph, textAlign: i === 0 ? 'left' : 'right' }}>{h}</th>)}
            </tr>
          </thead>
          <tbody>
            {f.map((d) => (
              <tr key={d.date}>
                <td style={{ ...td, ...cp, textAlign: 'left' }}>{compact ? shortDate(d.date) : d.date}</td>
                <td style={{ ...td, ...cp, color: UP }}>{num2(d.high)}</td>
                <td style={{ ...td, ...cp, color: DN }}>{num2(d.low)}</td>
                <td style={{ ...td, ...cp, fontWeight: 800 }}>{num2(d.close)}</td>
                {!compact && <td style={{ ...td, color: '#64748b' }}>{num2(d.prev_close)}</td>}
                <td style={{ ...td, ...cp }}><SigPill s={d.signal} /></td>
              </tr>
            ))}
            {f.length > 0 && ['Min', 'Max'].map((lab) => {
              const fn = lab === 'Min' ? mn : mx;
              return (
                <tr key={lab} style={{ background: '#f8fafc' }}>
                  <td style={{ ...td, ...cp, textAlign: 'left', color: '#64748b' }}>{lab}</td>
                  <td style={{ ...td, ...cp, color: UP }}>{num2(fn('high'))}</td>
                  <td style={{ ...td, ...cp, color: DN }}>{num2(fn('low'))}</td>
                  <td style={{ ...td, ...cp, fontWeight: 700 }}>{num2(fn('close'))}</td>
                  {!compact && <td style={td} />}<td style={td} />
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function CompareCard({ data, compact }) {
  const cp = compact ? { padding: '8px 4px', fontSize: 11 } : {};
  const cph = compact ? { padding: '6px 4px', fontSize: 9 } : {};
  const c = data.consensus;
  const col = c.label === 'UP' ? UP : c.label === 'DOWN' ? DN : '#d97706';
  return (
    <>
      <Card title="Model consensus" accent={col}>
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 22, fontWeight: 900, color: col }}>{c.label}</span>
          <span style={{ fontSize: 12, color: '#475569' }}>{c.up} of {c.total} models expect a higher close in 5 days</span>
        </div>
        <div style={{ fontSize: 11, color: '#64748b', marginTop: 6 }}>
          Day-1 signals: {Object.entries(c.signal_votes || {}).map(([k, v]) => `${k} ×${v}`).join(' · ') || '—'}
        </div>
      </Card>
      <Card title="Algorithm comparison (ranked by RMSE — lower is better)">
        <div style={{ overflowX: 'auto', margin: '-4px -6px' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: compact ? 0 : 460 }}>
            <thead>
              <tr>{(compact ? ['MODEL', 'RMSE', 'CHANGE', 'DAY-1'] : ['MODEL', 'RMSE', 'DAY-5 CLOSE', 'CHANGE', 'DAY-1 SIGNAL']).map((h, i) => <th key={h} style={{ ...th, ...cph, textAlign: i === 0 ? 'left' : 'right' }}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {Object.entries(data.algos).sort((a, b) => a[1].rmse - b[1].rmse).map(([id, a]) => (
                <tr key={id} style={id === data.best_algo ? { background: '#eef2ff' } : undefined}>
                  <td style={{ ...td, ...cp, textAlign: 'left', fontFamily: 'inherit', fontWeight: 700 }}>{a.name}{id === data.best_algo ? ' ★' : ''}</td>
                  <td style={{ ...td, ...cp }}>{compact ? Number(a.rmse).toFixed(4) : a.rmse}</td>
                  {!compact && <td style={td}>{num2(a.forecast?.[a.forecast.length - 1]?.close)}</td>}
                  <td style={{ ...td, ...cp, color: a.exp_change_pct >= 0 ? UP : DN, fontWeight: 700 }}>{sgn(a.exp_change_pct)}</td>
                  <td style={{ ...td, ...cp }}><SigPill s={a.forecast?.[0]?.signal} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {Object.keys(data.errors || {}).length > 0 && (
          <div style={{ fontSize: 11, color: '#b45309', marginTop: 8 }}>Skipped: {Object.keys(data.errors).join(', ')} (training failed)</div>
        )}
      </Card>
    </>
  );
}

function HoldingBanner({ state, symbol }) {
  if (state.loading) return <div style={{ fontSize: 11, color: '#64748b', marginBottom: 10 }}>Checking your holdings…</div>;
  if (state.error) return <div style={{ fontSize: 11, color: '#b45309', marginBottom: 10 }}>Could not check holdings: {state.error}</div>;
  const h = state.holding, p = state.position;
  if (!h && !p) {
    return <div style={{ background: '#f1f5f9', border: '1px solid #e2e8f0', borderRadius: 10, padding: '8px 12px', fontSize: 12, color: '#475569', marginBottom: 10 }}>{symbol} is not in your current holdings.</div>;
  }
  const r = h || p;
  const c = r.pnl >= 0 ? UP : DN;
  return (
    <div style={{ background: '#f0fdf4', border: '1px solid #bbf7d0', borderRadius: 10, padding: '8px 12px', fontSize: 12, color: '#0f172a', marginBottom: 10, display: 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'center' }}>
      <b style={{ color: '#15803d' }}>{h ? '✔ In your holdings' : '✔ Open position today'}</b>
      <span>Qty <b>{r.qty}</b></span>
      <span>Avg <b>{inr(r.avg)}</b></span>
      <span>LTP <b>{inr(r.ltp)}</b></span>
      <span style={{ color: c, fontWeight: 800 }}>P&amp;L {inr(r.pnl)} ({sgn(r.pnlPct)})</span>
      {h && p && <span style={{ color: '#64748b' }}>+ open position today</span>}
    </div>
  );
}

export default function NeuronPane() {
  const { gh, token, onTokenExpired, stocks, lg, userId } = useApp();
  const [sym, setSym] = useState('');
  const [active, setActive] = useState('');
  const [dd, setDd] = useState([]);
  const [data, setData] = useState(null);
  const [algo, setAlgo] = useState('best');
  const [tab, setTab] = useState('forecast');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [run, setRun] = useState(null); // { startedAt, status, url }
  const [info, setInfo] = useState('');
  const [hold, setHold] = useState({ loading: false, holding: null, position: null, error: '' });
  const [recent, setRecent] = useState(() => { try { return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]'); } catch { return []; } });
  const skipDd = useRef(false);

  const inst = (stocks || []).find((s) => s.s === active);
  const cur = data ? (algo === 'best' ? data.best_algo : algo) : null;

  useEffect(() => {
    if (!sym) { setDd([]); return; }
    if (skipDd.current) { skipDd.current = false; setDd([]); return; }
    const q = sym.toUpperCase();
    setDd((stocks || []).filter((s) => s.s.startsWith(q) || s.n?.toUpperCase().includes(q)).slice(0, 10));
  }, [sym, stocks]);

  async function pick(symbol) {
    const s = (symbol || sym).trim().toUpperCase();
    if (!s) return;
    skipDd.current = true;
    setSym(s); setActive(s); setDd([]); setData(null); setError(''); setInfo(''); setRun(null); setAlgo('best'); setTab('forecast');
    const next = [s, ...recent.filter((r) => r !== s)].slice(0, 5);
    setRecent(next);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* storage unavailable */ }
    setHold({ loading: true, holding: null, position: null, error: '' });
    checkHolding(token, onTokenExpired, s).then((h) => setHold({ loading: false, ...h }));
    if (!hasGh(gh)) { setError('GitHub is not configured — add your GitHub token, user and repo in Settings.'); return; }
    setBusy(true);
    try { setData(await readForecast(gh, userId, s)); } catch (e) { setError(e.message); }
    setBusy(false);
    const mine = (await activeRuns(gh)).find((r) => r.symbol === s);
    if (mine) { setRun({ startedAt: mine.createdAt, status: mine.status, url: mine.url }); setInfo(`Forecast is already running for ${s}.`); }
  }

  async function start() {
    if (!userId) { setError('Log in with Upstox first — forecasts are saved under your user id.'); return; }
    if (!inst?.key) { setError(`${active} is not in the scanner's stock list, so its Upstox instrument key is unknown.`); return; }
    setError(''); setInfo('');
    const busyRuns = await activeRuns(gh);
    if (busyRuns.length) {
      const names = [...new Set(busyRuns.map((r) => r.symbol).filter(Boolean))];
      setInfo(`Forecast is already running for ${names.length ? names.join(', ') : 'another stock'}. Please wait until it finishes.`);
      const mine = busyRuns.find((r) => r.symbol === active);
      if (mine) setRun({ startedAt: mine.createdAt, status: mine.status, url: mine.url });
      return;
    }
    try {
      const startedAt = await dispatchForecast(gh, { userId, symbol: active, instrumentKey: inst.key, company: inst.n });
      setRun({ startedAt, status: 'queued', url: '' });
      lg?.(`Neuron: forecast started for ${active}`, 'o');
    } catch (e) { setError(e.message); }
  }

  // Follow the workflow run, then load the file it wrote.
  useEffect(() => {
    if (!run || run.status === 'failed') return undefined;
    const sym0 = active;
    const id = setInterval(async () => {
      if (Date.now() - run.startedAt > 50 * 60000) { setRun({ ...run, status: 'failed' }); setError('Timed out waiting for the forecast run.'); return; }
      try {
        const r = await latestRun(gh, run.startedAt, sym0);
        if (!r) return;
        if (r.status !== 'completed') { setRun((p) => (p ? { ...p, status: r.status, url: r.url } : p)); return; }
        if (r.conclusion !== 'success') { setRun((p) => (p ? { ...p, status: 'failed', url: r.url } : p)); setError(r.conclusion === 'cancelled' ? 'Forecast was cancelled. Press Run Forecast to start it again.' : 'Forecast could not be completed. Please try again in a few minutes.'); return; }
        const d = await readForecast(gh, userId, sym0);
        if (d && new Date(d.generated_at).getTime() >= run.startedAt - 120000) { setData(d); setRun(null); setInfo(''); }
      } catch { /* transient — try again next tick */ }
    }, 15000);
    return () => clearInterval(id);
  }, [run?.startedAt, run?.status === 'failed']); // eslint-disable-line

  const a = cur && cur !== 'all' ? data.algos[cur] : null;
  const running = run && run.status !== 'failed';
  const mobile = useIsMobile();

  const input = { width: '100%', padding: '10px 12px', border: '1px solid #cbd5e1', borderRadius: 10, fontSize: 14, fontWeight: 700, background: '#fff', color: '#0f172a' };
  const analyseBtn = { padding: '10px 16px', borderRadius: 10, border: '1px solid #4f46e5', background: '#4f46e5', color: '#fff', fontWeight: 800, fontSize: 13, cursor: 'pointer', flexShrink: 0 };
  const runBtn = { padding: '10px', borderRadius: 10, border: 'none', background: running ? '#e2e8f0' : '#16a34a', color: running ? '#94a3b8' : '#fff', fontWeight: 800, fontSize: 13, cursor: running ? 'not-allowed' : 'pointer' };
  const algoList = data ? ALGOS.filter((x) => x.id === 'all' || data.algos[x.id]) : [];

  const searchCard = (
    <Card>
      {!mobile && <div style={{ fontSize: 11, fontWeight: 700, color: '#64748b', marginBottom: 6 }}>NSE Symbol</div>}
      <div style={{ display: 'flex', gap: 8 }}>
        <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
          <input value={sym} onChange={(e) => setSym(e.target.value.toUpperCase())} onKeyDown={(e) => e.key === 'Enter' && pick()} placeholder={mobile ? 'Search NSE symbol, e.g. SBIN' : 'e.g. SBIN'} style={input} autoCapitalize="characters" />
          {dd.length > 0 && (
            <div style={{ position: 'absolute', left: 0, right: 0, top: '100%', zIndex: 20, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, boxShadow: '0 8px 20px rgba(0,0,0,.12)', maxHeight: 260, overflowY: 'auto', marginTop: 4 }}>
              {dd.map((s) => (
                <div key={s.key} onClick={() => pick(s.s)} style={{ padding: '8px 12px', cursor: 'pointer', fontSize: 12, borderBottom: '1px solid #f1f5f9' }}>
                  <b>{s.s}</b> <span style={{ color: '#64748b' }}>{s.n}</span>
                </div>
              ))}
            </div>
          )}
        </div>
        {mobile && <button onClick={() => pick()} style={analyseBtn}>Analyse</button>}
      </div>
      {recent.length > 0 && (
        <div style={{ display: 'flex', gap: 6, marginTop: 10, flexWrap: mobile ? 'nowrap' : 'wrap', overflowX: mobile ? 'auto' : 'visible' }}>
          {recent.map((r) => (
            <button key={r} onClick={() => pick(r)} style={{ flexShrink: 0, border: '1px solid #c7d2fe', background: '#eef2ff', color: '#4338ca', borderRadius: 6, padding: '3px 8px', fontSize: 10.5, fontWeight: 700, cursor: 'pointer' }}>{r}</button>
          ))}
        </div>
      )}
      {!mobile && <button onClick={() => pick()} style={{ ...analyseBtn, width: '100%', marginTop: 12 }}>Analyse</button>}
    </Card>
  );

  // Mobile: algorithms become a single scrolling row of chips instead of five tall cards.
  const algoChips = data && (
    <div style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 8, marginBottom: 6 }}>
      {algoList.map((x) => {
        const on = cur === x.id;
        return (
          <button key={x.id} onClick={() => setAlgo(x.id)} style={{ flexShrink: 0, padding: '6px 12px', borderRadius: 999, cursor: 'pointer', fontSize: 12, fontWeight: 700, border: `1px solid ${on ? '#4f46e5' : '#cbd5e1'}`, background: on ? '#eef2ff' : '#fff', color: on ? '#3730a3' : '#334155' }}>
            {x.id === 'all' ? 'Compare all' : x.name}{x.id === data.best_algo ? ' ★' : ''}
          </button>
        );
      })}
    </div>
  );

  return (
    <div style={{ padding: mobile ? 10 : 12, display: mobile ? 'block' : 'flex', gap: 14, flexWrap: 'wrap', alignItems: 'flex-start' }}>
      {/* ── Controls ── */}
      <div style={mobile ? undefined : { flex: '0 0 280px', maxWidth: '100%', minWidth: 0 }}>
        {searchCard}

        {!mobile && data && (
          <Card title="Algorithm">
            <div style={{ display: 'grid', gap: 6 }}>
              {algoList.map((x) => {
                const on = cur === x.id;
                return (
                  <button key={x.id} onClick={() => setAlgo(x.id)} style={{ textAlign: 'left', padding: '8px 10px', borderRadius: 10, cursor: 'pointer', border: `1px solid ${on ? '#4f46e5' : '#e2e8f0'}`, background: on ? '#eef2ff' : '#fff' }}>
                    <div style={{ fontSize: 12.5, fontWeight: 800, color: '#0f172a' }}>{x.name}{x.id === data.best_algo ? ' ★' : ''}</div>
                    <div style={{ fontSize: 10.5, color: '#64748b' }}>{x.sub}</div>
                  </button>
                );
              })}
            </div>
            <div style={{ fontSize: 10, color: '#94a3b8', marginTop: 8 }}>★ lowest RMSE</div>
          </Card>
        )}

        {!mobile && active && (
          <Card>
            <button onClick={start} disabled={running || !hasGh(gh)} style={{ ...runBtn, width: '100%' }}>
              {running ? 'Running…' : data ? '▶ Re-run Forecast' : '▶ Run Forecast'}
            </button>
            <div style={{ fontSize: 10.5, color: '#64748b', marginTop: 8, lineHeight: 1.5 }}>
              Trains all 4 models on daily price history (a few minutes). You can leave this page and come back.
            </div>
          </Card>
        )}
      </div>

      {/* ── Results ── */}
      <div style={mobile ? undefined : { flex: '1 1 380px', minWidth: 0 }}>
        {!active && (
          <Card><div style={{ fontSize: 13, color: '#475569', lineHeight: 1.6 }}>Search a stock to see its 4-model 5-day forecast, market regime and candlestick patterns. If you hold it, your position shows here too.</div></Card>
        )}

        {active && (
          <>
            <div style={{ marginBottom: 8 }}>
              <span style={{ fontSize: mobile ? 17 : 19, fontWeight: 900, color: '#0f172a' }}>{data?.name || inst?.n || active}</span>{' '}
              <span style={{ fontSize: 13, fontWeight: 700, color: '#64748b', fontFamily: 'ui-monospace,Consolas,monospace' }}>({active})</span>
            </div>
            <HoldingBanner state={hold} symbol={active} />
          </>
        )}

        {error && (
          <div style={{ background: '#fef2f2', border: '1px solid #fecaca', color: '#b91c1c', borderRadius: 10, padding: '9px 12px', fontSize: 12, marginBottom: 10 }}>{error}</div>
        )}
        {info && (
          <div style={{ background: '#eff6ff', border: '1px solid #bfdbfe', color: '#1e40af', borderRadius: 10, padding: '9px 12px', fontSize: 12, marginBottom: 10 }}>
            ℹ️ {info}
          </div>
        )}
        {running && (
          <div style={{ background: '#eef2ff', border: '1px solid #c7d2fe', color: '#3730a3', borderRadius: 10, padding: '9px 12px', fontSize: 12, marginBottom: 10 }}>
            ⏳ {run.status === 'in_progress' ? 'Training models…' : 'Starting…'} This takes a few minutes.
          </div>
        )}
        {busy && <div style={{ fontSize: 12, color: '#64748b' }}>Loading saved forecast…</div>}
        {active && !busy && !data && !running && !error && (
          <Card>
            <div style={{ fontSize: 13, color: '#475569', marginBottom: mobile ? 10 : 0 }}>
              No forecast saved for {active} yet.{!mobile && <> Press <b>Run Forecast</b> to create one.</>}
            </div>
            {mobile && <button onClick={start} disabled={!hasGh(gh)} style={{ ...runBtn, width: '100%' }}>▶ Run Forecast</button>}
          </Card>
        )}

        {data && (
          <>
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', justifyContent: 'space-between', marginBottom: 10 }}>
              <div style={{ minWidth: 0, fontSize: 11, color: '#64748b' }}>
                <span style={{ display: 'inline-block', background: '#f0fdf4', border: '1px solid #bbf7d0', color: '#15803d', borderRadius: 8, padding: '3px 9px', fontWeight: 700 }}>Forecast {ago(data.generated_at)}</span>
                <div style={{ marginTop: 4 }}>Last close {inr(data.last_close)} on {data.last_date}</div>
              </div>
              {mobile && (
                <button onClick={start} disabled={running || !hasGh(gh)} style={{ flexShrink: 0, padding: '7px 12px', borderRadius: 8, border: `1px solid ${running ? '#e2e8f0' : '#16a34a'}`, background: '#fff', color: running ? '#94a3b8' : '#16a34a', fontWeight: 800, fontSize: 12, cursor: running ? 'not-allowed' : 'pointer' }}>
                  {running ? 'Running…' : '↻ Re-run'}
                </button>
              )}
            </div>

            <div style={{ display: 'flex', gap: 2, borderBottom: '1px solid #e2e8f0', marginBottom: 10, overflowX: 'auto' }}>
              {[['forecast', 'Forecast'], ['chart', 'Chart'], ['regime', mobile ? 'Regime' : 'Regime & Patterns']].map(([id, label]) => (
                <button key={id} onClick={() => setTab(id)} style={{ flex: mobile ? 1 : 'none', background: 'none', border: 'none', borderBottom: `2px solid ${tab === id ? '#4f46e5' : 'transparent'}`, padding: '8px 12px', fontSize: 12.5, fontWeight: tab === id ? 800 : 600, color: tab === id ? '#0f172a' : '#64748b', cursor: 'pointer', whiteSpace: 'nowrap' }}>{label}</button>
              ))}
            </div>

            {mobile && tab !== 'regime' && algoChips}

            {tab === 'forecast' && (a ? <ForecastTable algo={a} compact={mobile} /> : <CompareCard data={data} compact={mobile} />)}

            {tab === 'chart' && (
              <Card title="Candlestick + Forecast" right={a && <span style={{ fontSize: 10.5, color: '#4f46e5', fontWeight: 700 }}>- - {a.name}</span>}>
                <CandleChart hist={data.historical} forecast={a?.forecast || data.algos[data.best_algo]?.forecast} lastClose={data.last_close} compact={mobile} />
              </Card>
            )}

            {tab === 'regime' && (
              <>
                <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap' }}>
                  <div style={{ flex: '1 1 240px', minWidth: 0 }}>
                    <Card title="Market regime" accent={REGIME[data.regime?.regime] || '#64748b'}>
                      <div style={{ fontSize: 22, fontWeight: 900, color: REGIME[data.regime?.regime] || '#64748b' }}>{data.regime?.regime || 'UNKNOWN'}</div>
                      {data.regime?.sufficient_data && (
                        <div style={{ fontSize: 12, marginTop: 8, display: 'grid', gap: 4 }}>
                          <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: '#64748b' }}>SMA 50</span><b style={{ fontFamily: 'ui-monospace,Consolas,monospace' }}>{num2(data.regime.sma_fast)}</b></div>
                          <div style={{ display: 'flex', justifyContent: 'space-between' }}><span style={{ color: '#64748b' }}>SMA 200</span><b style={{ fontFamily: 'ui-monospace,Consolas,monospace' }}>{num2(data.regime.sma_slow)}</b></div>
                          <div style={{ display: 'flex', justifyContent: 'space-between', borderTop: '1px solid #e2e8f0', paddingTop: 6, marginTop: 2 }}><span style={{ color: '#64748b' }}>Recommended</span><b style={{ color: '#4f46e5' }}>{data.regime.recommended_model}</b></div>
                        </div>
                      )}
                    </Card>
                  </div>
                  <div style={{ flex: '2 1 280px', minWidth: 0 }}>
                    <Card title="Candlestick patterns (last 10 sessions)">
                      {(data.patterns || []).length === 0 && <div style={{ fontSize: 12, color: '#64748b' }}>No active patterns.</div>}
                      {(data.patterns || []).map((p, i) => (
                        <div key={i} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 12, padding: '4px 0' }}>
                          <b>{p.name}</b>
                          <span><span style={{ color: p.direction === 'Bullish' ? UP : DN, fontWeight: 800 }}>{p.direction}</span> <span style={{ color: '#94a3b8' }}>{p.date}</span></span>
                        </div>
                      ))}
                      {data.insight && <div style={{ fontSize: 12, color: '#475569', marginTop: 8, borderTop: '1px solid #e2e8f0', paddingTop: 8 }}>{data.insight}</div>}
                    </Card>
                  </div>
                </div>
                <Card title="Historical candlestick"><CandleChart hist={data.historical} compact={mobile} /></Card>
              </>
            )}

            <div style={{ fontSize: 10.5, color: '#94a3b8', marginTop: 4 }}>
              Experimental model output for research only — not SEBI-registered advice. Forecasts can be wrong; use alongside your own analysis.
            </div>
          </>
        )}
      </div>
    </div>
  );
}
