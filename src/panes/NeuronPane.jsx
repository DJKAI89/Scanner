import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../context/AppContext';
import LiveChart from '../components/LiveChart';
import { computeLevels, RULES } from '../utils/neuronLevels';
import { trackView } from '../utils/neuronTrack';
import {
  hasGh, readForecast, dispatchForecast, latestRun, activeRuns, checkHolding,
} from '../services/neuronService';
import NeuronWatchlist from '../components/NeuronWatchlist';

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
const ALGO_COLOR = { lstm: '#3b82f6', bilstm: '#a855f7', gru: '#f97316', cnn_lstm: '#22c55e' };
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

function Card({ title, right, children, accent = '#4f46e5', clip = true }) {
  return (
    <div style={{ background: '#fff', border: '1px solid #e2e8f0', borderRadius: 14, overflow: clip ? 'hidden' : 'visible', marginBottom: 12, boxShadow: '0 1px 4px rgba(0,0,0,.04)' }}>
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

function LevelsCard({ L }) {
  const accent = L.valid ? '#16a34a' : '#b91c1c';
  const fails = L.checks.filter((c) => !c.pass).length;
  const stat = (label, value, sub, color) => (
    <div style={{ background: '#f8fafc', border: '1px solid #e2e8f0', borderRadius: 10, padding: '8px 10px', minWidth: 0 }}>
      <div style={{ fontSize: 9.5, fontWeight: 700, color: '#64748b', letterSpacing: 0.5 }}>{label}</div>
      <div style={{ fontSize: 15, fontWeight: 900, color: color || '#0f172a', fontFamily: 'ui-monospace,Consolas,monospace' }}>{value}</div>
      {sub && <div style={{ fontSize: 10, color: '#64748b' }}>{sub}</div>}
    </div>
  );
  return (
    <Card
      title="Trade levels (indicative)"
      accent={accent}
      right={<span style={{ background: L.valid ? '#dcfce7' : '#fee2e2', color: accent, borderRadius: 999, padding: '2px 10px', fontSize: 10.5, fontWeight: 800 }}>{L.valid ? 'BUY SETUP' : 'NO TRADE'}</span>}
    >
      {!L.valid && (
        <div style={{ fontSize: 12, color: '#475569', marginBottom: 10 }}>
          {fails} of {L.checks.length} checks not met, so this is not a buy setup. The levels below are for reference only.
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(105px, 1fr))', gap: 8, marginBottom: 10 }}>
        {stat('ENTRY', inr(L.entry), 'last close')}
        {stat('TARGET', inr(L.target), sgn(L.rewardPct), UP)}
        {stat('STOP-LOSS', inr(L.stop), sgn(-L.riskPct), DN)}
        {stat('REWARD : RISK', `1 : ${L.rr.toFixed(1)}`, `risk ₹${num2(L.risk)}/share`)}
      </div>
      <div style={{ display: 'grid', gap: 5 }}>
        {L.checks.map((c) => (
          <div key={c.id} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 11.5, color: '#334155' }}>
            <b style={{ color: c.pass ? UP : DN, width: 14, flexShrink: 0 }}>{c.pass ? '✓' : '✗'}</b>
            <span style={{ flex: 1, minWidth: 0 }}>{c.label}</span>
            <span style={{ color: '#64748b', fontFamily: 'ui-monospace,Consolas,monospace', fontSize: 11, whiteSpace: 'nowrap' }}>{c.detail}</span>
          </div>
        ))}
      </div>
      <div style={{ fontSize: 10, color: '#94a3b8', marginTop: 10, lineHeight: 1.5 }}>
        Target = highest forecast High in the next 5 days ({L.algoName}). Stop-loss = entry − {RULES.atrMult} × ATR({RULES.atrPeriod}) = ₹{num2(L.atr)} average daily range. Experimental, not investment advice.
      </div>
    </Card>
  );
}

function TrackCard({ T }) {
  if (!T) return null;
  if (!T.n) {
    return (
      <Card title="Track record" accent="#0ea5e9">
        <div style={{ fontSize: 12, color: '#475569', lineHeight: 1.6 }}>
          Every forecast you run is checked against the real prices 5 trading days later. {T.pending ? `${T.pending} forecast${T.pending > 1 ? 's are' : ' is'} waiting for ${T.pending > 1 ? 'their' : 'its'} 5 days.` : 'Nothing to check yet.'}
        </div>
      </Card>
    );
  }
  const best = T.best;
  return (
    <Card title="Track record — how accurate has it been?" accent="#0ea5e9" right={<span style={{ fontSize: 10.5, color: '#64748b', fontWeight: 700 }}>{T.n} checked</span>}>
      {T.small && (
        <div style={{ background: '#fffbeb', border: '1px solid #fde68a', color: '#92400e', borderRadius: 8, padding: '6px 10px', fontSize: 11.5, marginBottom: 10 }}>
          Only {T.n} forecast{T.n > 1 ? 's' : ''} checked so far — too few to draw conclusions. Treat this as a first look.
        </div>
      )}
      <div style={{ overflowX: 'auto', margin: '-4px -6px 8px' }}>
        <table style={{ width: '100%', borderCollapse: 'collapse' }}>
          <thead>
            <tr>{['MODEL', 'DIRECTION RIGHT', 'AVG 5-DAY ERROR'].map((h, i) => <th key={h} style={{ ...th, textAlign: i === 0 ? 'left' : 'right' }}>{h}</th>)}</tr>
          </thead>
          <tbody>
            {T.rows.map((r) => (
              <tr key={r.id}>
                <td style={{ ...td, textAlign: 'left', fontFamily: 'inherit', fontWeight: 700 }}>{r.name}</td>
                <td style={td}>{r.hits}/{r.n} ({r.pct}%)</td>
                <td style={td}>{Number(r.mape).toFixed(2)}%</td>
              </tr>
            ))}
            <tr style={{ background: '#f8fafc' }}>
              <td style={{ ...td, textAlign: 'left', fontFamily: 'inherit', color: '#64748b' }}>Stock actually rose</td>
              <td style={td}>{T.basePct}% of the time</td>
              <td style={{ ...td, color: '#64748b' }}>{Number(T.naive).toFixed(2)}% if you guess "no change"</td>
            </tr>
          </tbody>
        </table>
      </div>
      <div style={{ display: 'grid', gap: 5, fontSize: 11.5, color: '#334155', lineHeight: 1.5 }}>
        {best && (
          <div>
            <b style={{ color: T.beatsNaive ? UP : DN }}>{T.beatsNaive ? '✓' : '✗'}</b>{' '}
            Closest model ({best.name}) was off by {Number(best.mape).toFixed(2)}% on average — {T.beatsNaive ? 'better than' : 'no better than'} guessing that the price stays put ({Number(T.naive).toFixed(2)}%).
          </div>
        )}
        {T.consensus.calls > 0 && (
          <div>When at least 3 of 4 models said UP, the price rose in {T.consensus.rose} of {T.consensus.calls} cases ({T.consensus.pct}%).</div>
        )}
        <div>
          Using the target and stop-loss levels above: target reached in {T.levels.target} of {T.levels.n}, stop-loss hit in {T.levels.stop} of {T.levels.n}, neither within 5 days in {T.levels.none} of {T.levels.n}.
        </div>
      </div>
      <div style={{ fontSize: 10, color: '#94a3b8', marginTop: 8, lineHeight: 1.5 }}>
        Based on forecasts run for this stock between {T.since} and {T.until}{T.pending ? `, plus ${T.pending} still waiting for their 5 days` : ''}. A day where target and stop-loss are both touched counts as a stop-loss. Past accuracy does not guarantee future results.
      </div>
    </Card>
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
    const rank = (st) => (st.s === q ? 0 : st.s.startsWith(q) ? 1 : String(st.n || '').toUpperCase().includes(q) ? 2 : 9);
    setDd(
      (stocks || [])
        .map((st) => ({ st, r: rank(st) }))
        .filter((x) => x.r < 9)
        .sort((x, y) => x.r - y.r || x.st.s.localeCompare(y.st.s))
        .slice(0, 10)
        .map((x) => x.st)
    );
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
  const chartLines = useMemo(() => {
    if (!data) return [];
    if (a) return [{ id: cur, name: a.name, color: ALGO_COLOR[cur] || '#4f46e5', rows: a.forecast || [], markers: true, band: true }];
    return Object.entries(data.algos).map(([id, v]) => ({ id, name: v.name, color: ALGO_COLOR[id] || '#4f46e5', rows: v.forecast || [], markers: id === data.best_algo }));
  }, [data, cur]); // eslint-disable-line
  const levels = useMemo(() => computeLevels(data, cur), [data, cur]);
  const track = useMemo(() => trackView(data?.track, Object.fromEntries(Object.entries(data?.algos || {}).map(([k, v]) => [k, v.name]))), [data]);
  const seed = useMemo(() => (data?.historical || []).map((h) => [Date.parse(h.date + 'T00:00:00+05:30'), h.open ?? h.close, h.high, h.low, h.close, h.volume || 0]), [data]);

  const input = { width: '100%', padding: '10px 12px', border: '1px solid #cbd5e1', borderRadius: 10, fontSize: 14, fontWeight: 700, background: '#fff', color: '#0f172a' };
  const analyseBtn = { padding: '10px 16px', borderRadius: 10, border: '1px solid #4f46e5', background: '#4f46e5', color: '#fff', fontWeight: 800, fontSize: 13, cursor: 'pointer', flexShrink: 0 };
  const runBtn = { padding: '10px', borderRadius: 10, border: 'none', background: running ? '#e2e8f0' : '#16a34a', color: running ? '#94a3b8' : '#fff', fontWeight: 800, fontSize: 13, cursor: running ? 'not-allowed' : 'pointer' };
  const algoList = data ? ALGOS.filter((x) => x.id === 'all' || data.algos[x.id]) : [];

  const searchCard = (
    <Card clip={false}>
      {!mobile && <div style={{ fontSize: 11, fontWeight: 700, color: '#64748b', marginBottom: 6 }}>NSE Symbol</div>}
      <div style={{ display: 'flex', gap: 8 }}>
        <div style={{ position: 'relative', flex: 1, minWidth: 0 }}>
          <input value={sym} onChange={(e) => setSym(e.target.value.toUpperCase())} onKeyDown={(e) => e.key === 'Enter' && pick()} placeholder={mobile ? 'Search NSE symbol, e.g. SBIN' : 'e.g. SBIN'} style={input} autoCapitalize="characters" />
          {dd.length > 0 && (
            <div style={{ position: 'absolute', left: 0, right: 0, top: '100%', zIndex: 20, background: '#fff', border: '1px solid #e2e8f0', borderRadius: 10, boxShadow: '0 8px 20px rgba(0,0,0,.12)', maxHeight: mobile ? 220 : 260, overflowY: 'auto', marginTop: 4 }}>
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

        {hasGh(gh) && <NeuronWatchlist gh={gh} userId={userId} inst={inst} onPick={pick} />}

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

            {tab === 'forecast' && (
              <>
                {levels && <LevelsCard L={levels} />}
                {track && <TrackCard T={track} />}
                {a ? <ForecastTable algo={a} compact={mobile} /> : <CompareCard data={data} compact={mobile} />}
              </>
            )}

            {tab === 'chart' && (
              <Card title="Candlestick + Forecast" right={a ? <span style={{ fontSize: 10.5, color: ALGO_COLOR[cur] || '#4f46e5', fontWeight: 700 }}>- - {a.name}</span> : <span style={{ fontSize: 10.5, color: '#64748b' }}>all models</span>}>
                <LiveChart clean instrKey={inst?.key || ''} candles={seed} symbol={active} forecast={chartLines} entry={levels?.valid ? levels.entry : 0} target={levels?.valid ? levels.target : 0} sl={levels?.valid ? levels.stop : 0} />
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
                <Card title="Price chart"><LiveChart clean instrKey={inst?.key || ''} candles={seed} symbol={active} /></Card>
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
