// ── Neuron Forecast service ───────────────────────────────────────────────
// Forecasts are produced by the "Neuron Forecast" GitHub workflow (NSE-Neuron's 4 models
// trained on Upstox daily candles) and saved to neuron-forecasts/<uid>/<YYYY-MM-DD>.json in the data repo —
// the same user-wise, date-wise layout as signal-logs (one file per day, every symbol of that day inside).
// This file only dispatches that workflow, follows its run, reads the JSON, and checks
// whether a symbol is in the user's live Upstox holdings. Nothing is stored locally.

import { loadPortfolio, enrichPortfolioRows } from './portfolioService';

const GH_API = 'https://api.github.com';
const WORKFLOW = 'neuron-forecast.yml';

function headers(gh) {
  return {
    Authorization: 'Bearer ' + gh.token,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };
}
const repoUrl = (gh, path) => `${GH_API}/repos/${gh.user}/${gh.repo}${path}`;
export const hasGh = (gh) => Boolean(gh?.token && gh?.user && gh?.repo);

// Same sanitising as github.js _uid(), so the folder name matches signal-logs/<uid>.
export const neuronUid = (userId) =>
  String(userId || localStorage.getItem('scanner_user_id') || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');

const decode = (file) => {
  const bytes = Uint8Array.from(atob(String(file.content || '').replace(/\n/g, '')), (c) => c.charCodeAt(0));
  return JSON.parse(new TextDecoder().decode(bytes));
};

// Newest saved forecast for a symbol (looks through the latest day files), or null.
export async function readForecast(gh, userId, symbol) {
  const folder = `neuron-forecasts/${neuronUid(userId)}`;
  const list = await fetch(repoUrl(gh, `/contents/${folder}`), { cache: 'no-store', headers: headers(gh) });
  if (list.status === 404) return null;
  if (!list.ok) throw new Error('GitHub read failed (HTTP ' + list.status + ')');
  const days = (await list.json())
    .map((f) => f.name)
    .filter((n) => /^\d{4}-\d{2}-\d{2}\.json$/.test(n))
    .sort()
    .reverse()
    .slice(0, 10);
  for (const name of days) {
    const r = await fetch(repoUrl(gh, `/contents/${folder}/${name}`), { cache: 'no-store', headers: headers(gh) });
    if (!r.ok) continue;
    const hit = decode(await r.json())?.forecasts?.[symbol];
    if (hit) return hit;
  }
  return null;
}

// Starts the workflow. Returns the dispatch time (ms) used to find the matching run.
export async function dispatchForecast(gh, { userId, symbol, instrumentKey, company }) {
  const repoRes = await fetch(repoUrl(gh, ''), { headers: headers(gh) });
  if (!repoRes.ok) throw new Error('Cannot read the GitHub repo (HTTP ' + repoRes.status + ')');
  const ref = (await repoRes.json()).default_branch || 'main';
  const startedAt = Date.now();
  const r = await fetch(repoUrl(gh, `/actions/workflows/${WORKFLOW}/dispatches`), {
    method: 'POST',
    headers: { ...headers(gh), 'Content-Type': 'application/json' },
    body: JSON.stringify({ ref, inputs: { symbol, instrument_key: instrumentKey, user_id: neuronUid(userId), company: company || '' } }),
  });
  if (r.status === 404) throw new Error(`${WORKFLOW} not found on branch "${ref}" — merge the workflow file into that branch first`);
  if (r.status === 403 || r.status === 401) throw new Error('GitHub token needs "Actions: write" permission to start the forecast');
  if (!r.ok) throw new Error('Could not start the forecast (HTTP ' + r.status + ')');
  return startedAt;
}

// Latest workflow run created at/after `sinceMs` → { status, conclusion, url } or null if not visible yet.
export async function latestRun(gh, sinceMs) {
  const r = await fetch(
    repoUrl(gh, `/actions/workflows/${WORKFLOW}/runs?event=workflow_dispatch&per_page=5`),
    { cache: 'no-store', headers: headers(gh) }
  );
  if (!r.ok) return null;
  const runs = (await r.json()).workflow_runs || [];
  const run = runs.find((x) => new Date(x.created_at).getTime() >= sinceMs - 60000);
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
