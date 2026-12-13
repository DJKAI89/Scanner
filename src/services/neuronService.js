// ── Neuron Forecast service ───────────────────────────────────────────────
// Forecasts are produced by the "Neuron Forecast" GitHub workflow (NSE-Neuron's 4 models
// trained on Upstox daily candles) and saved to neuron-forecasts/<uid>/<YYYY-MM-DD>.json in the data repo —
// the same user-wise, date-wise layout as signal-logs (one file per day, every symbol of that day inside).
// This file only dispatches that workflow, follows its run, reads the JSON, and checks
// whether a symbol is in the user's live Upstox holdings. Nothing is stored locally.

import { loadPortfolio, enrichPortfolioRows } from './portfolioService';

const GH_API = 'https://api.github.com';
const WORKFLOW = 'neuron-forecast.yml';
// The workflow + scripts/neuron live in the CODE repo (Scanner). Forecasts are saved to the DATA repo
// (the one in Settings → GitHub, e.g. scannerfile) by the workflow itself. Override the code repo
// with localStorage 'scanner_code_repo' = 'user/repo' if it is ever renamed.
const CODE_REPO = { user: 'DJKAI89', repo: 'Scanner' };
function codeRepo() {
  const [u, r] = String(localStorage.getItem('scanner_code_repo') || '').split('/');
  return u && r ? { user: u, repo: r } : CODE_REPO;
}

function headers(gh) {
  return {
    Authorization: 'Bearer ' + gh.token,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}
const repoUrl = (gh, path) => `${GH_API}/repos/${gh.user}/${gh.repo}${path}`;           // data repo
const codeUrl = (path) => `${GH_API}/repos/${codeRepo().user}/${codeRepo().repo}${path}`;  // code repo (workflow)
export const hasGh = (gh) => Boolean(gh?.token && gh?.user && gh?.repo);

// Same sanitising as github.js _uid(), so the folder name matches signal-logs/<uid>.
export const neuronUid = (userId) =>
  String(userId || localStorage.getItem('scanner_user_id') || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');

const decode = (file) => {
  const bytes = Uint8Array.from(atob(String(file.content || '').replace(/\n/g, '')), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
};

// Newest saved forecast for a symbol. Reads neuron-forecasts/<uid>/index.json (like signal-logs) to find
// the latest days, falling back to a folder listing when there is no index yet. Returns null if none.
export async function readForecast(gh, userId, symbol) {
  const folder = `neuron-forecasts/${neuronUid(userId)}`;
  const get = (path) => fetch(repoUrl(gh, `/contents/${path}`), { cache: 'no-store', headers: headers(gh) });
  let days = [];
  const ix = await get(`${folder}/index.json`);
  if (ix.ok) {
    days = (decode(await ix.json())?.dates || []).slice().sort().reverse().slice(0, 10).map((d) => `${d}.json`);
  } else if (ix.status === 404) {
    const list = await get(folder);
    if (list.status === 404) return null;
    if (!list.ok) throw new Error('GitHub read failed (HTTP ' + list.status + ')');
    days = (await list.json()).map((f) => f.name).filter((n) => /^\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort().reverse().slice(0, 10);
  } else {
    throw new Error('GitHub read failed (HTTP ' + ix.status + ')');
  }
  for (const name of days) {
    const r = await get(`${folder}/${name}`);
    if (!r.ok) continue;
    const hit = decode(await r.json())?.forecasts?.[symbol];
    if (hit) return hit;
  }
  return null;
}

// The branch to run on: the default branch if it has the workflow file, otherwise the first other
// branch that does (so it works from a feature branch before anything is merged to main).
let refCache = '';
async function resolveRef(gh) {
  if (refCache) return refCache;
  const repoRes = await fetch(codeUrl(''), { headers: headers(gh) });
  if (!repoRes.ok) throw new Error('Cannot read the GitHub repo (HTTP ' + repoRes.status + ')');
  const def = (await repoRes.json()).default_branch || 'main';
  const brRes = await fetch(codeUrl('/branches?per_page=100'), { headers: headers(gh) });
  const others = brRes.ok ? (await brRes.json()).map((b) => b.name).filter((n) => n !== def) : [];
  for (const name of [def, ...others]) {
    const r = await fetch(codeUrl(`/contents/.github/workflows/${WORKFLOW}?ref=${encodeURIComponent(name)}`), { headers: headers(gh) });
    if (r.ok) { refCache = name; return name; }
  }
  throw new Error(`${WORKFLOW} was not found on any branch of ${codeRepo().user}/${codeRepo().repo} — add .github/workflows/${WORKFLOW} there`);
}

// Starts the workflow. Returns the dispatch time (ms) used to find the matching run.
export async function dispatchForecast(gh, { userId, symbol, instrumentKey, company }) {
  const ref = await resolveRef(gh);
  const startedAt = Date.now();
  const r = await fetch(codeUrl(`/actions/workflows/${WORKFLOW}/dispatches`), {
    method: 'POST',
    headers: { ...headers(gh), 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref, inputs: { symbol, instrument_key: instrumentKey, user_id: neuronUid(userId), company: company || '' } }),
  });
  if (r.status === 404) {
    refCache = '';
    throw new Error(`GitHub has not registered ${WORKFLOW} in ${codeRepo().user}/${codeRepo().repo} on branch "${ref}" yet. Push a change to that workflow file on "${ref}" (its push trigger registers it), wait a minute, then try again`);
  }
  if (r.status === 403 || r.status === 401) throw new Error('GitHub token needs "Actions: write" permission to start the forecast');
  if (!r.ok) throw new Error('Could not start the forecast (HTTP ' + r.status + ')');
  return startedAt;
}

// The workflow names each run "Neuron Forecast · <SYMBOL>" (run-name), so the symbol can be read back.
const symbolOf = (run) => (String(run.display_title || run.name || '').split('·')[1] || '').trim().toUpperCase();

// Forecast runs that are queued or training right now (any stock). Ignores anything older than the
// 45-minute job timeout, so a run GitHub never finished cannot block the page forever.
export async function activeRuns(gh) {
  try {
    const r = await fetch(codeUrl(`/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&per_page=10`), { cache: 'no-store', headers: headers(gh) });
    if (!r.ok) return [];
    return ((await r.json()).workflow_runs || [])
      .filter((x) => x.status !== 'completed' && Date.now() - new Date(x.created_at).getTime() < 60 * 60000)
      .map((x) => ({ symbol: symbolOf(x), status: x.status, url: x.html_url, createdAt: new Date(x.created_at).getTime() }));
  } catch { return []; }
}

// Latest run for `symbol` created at/after `sinceMs` → { status, conclusion, url } or null if not visible yet.
export async function latestRun(gh, sinceMs, symbol) {
  const r = await fetch(
    codeUrl(`/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&per_page=10`),
    { cache: 'no-store', headers: headers(gh) }
  );
  if (!r.ok) return null;
  const run = ((await r.json()).workflow_runs || []).find((x) =>
    new Date(x.created_at).getTime() >= sinceMs - 60000 && (!symbol || !symbolOf(x) || symbolOf(x) === symbol));
  return run ? { status: run.status, conclusion: run.conclusion, url: run.html_url } : null;
}

// Is `symbol` in the user's live Upstox holdings (or an open position)? Never throws.
export async function checkHolding(token, onTokenExpired, symbol) {
  try {
    const { holdings, positions } = await loadPortfolio(token, onTokenExpired);
    const match = (row) =>
      String(row.tradingsymbol || row.trading_symbol || row.symbol || '').toUpperCase() === symbol;
    const pick = (arr) => {
      const row = (arr || []).find(match);
      return row ? enrichPortfolioRows([row], {})[0] : null;
    };
    return { holding: pick(holdings), position: pick(positions), error: '' };
  } catch (e) {
    return { holding: null, position: null, error: e.message || 'Could not load holdings' };
  }
}
