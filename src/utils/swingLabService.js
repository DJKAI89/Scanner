// Reads swing-lab/results.json from the DATA repo and starts/follows the "Swing Lab" workflow in the CODE repo.
const GH_API = 'https://api.github.com';
const WORKFLOW = 'swing-lab.yml';
const CODE_REPO = { user: 'DJKAI89', repo: 'Scanner' };
const codeRepo = () => {
  const [u, r] = String(localStorage.getItem('scanner_code_repo') || '').split('/');
  return u && r ? { user: u, repo: r } : CODE_REPO;
};
export const codeRepoInfo = () => codeRepo();
const headers = (gh, raw) => ({ Authorization: 'Bearer ' + gh.token, Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' });
export const hasGh = (gh) => Boolean(gh?.token && gh?.user && gh?.repo);
const codeUrl = (p) => `${GH_API}/repos/${codeRepo().user}/${codeRepo().repo}${p}`;

export async function readSwingResults(gh) {
  const r = await fetch(`${GH_API}/repos/${gh.user}/${gh.repo}/contents/swing-lab/results.json`, { cache: 'no-store', headers: headers(gh, true) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error('GitHub ' + r.status + ' while reading the results');
  const data = await r.json();
  if (data.schema > 1) throw new Error('These results need a newer app version. Reload the page.');
  return data;
}

async function ref(gh) {
  try {
    const r = await fetch(codeUrl(''), { headers: headers(gh) });
    if (r.ok) return (await r.json()).default_branch || 'main';
  } catch { /* fall through */ }
  return 'main';
}

export async function startSwingRun(gh, universe = 'top500') {
  const startedAt = Date.now();
  const branch = await ref(gh);
  const r = await fetch(codeUrl(`/actions/workflows/${WORKFLOW}/dispatches`), {
    method: 'POST', headers: { ...headers(gh), 'Content-Type': 'application/json' }, body: JSON.stringify({ ref: branch, inputs: { universe } }),
  });
  if (r.status === 404) throw new Error(`GitHub has not registered ${WORKFLOW} on branch "${branch}" yet. Push a change to that workflow file, wait a minute, then try again.`);
  if (r.status === 401 || r.status === 403) throw new Error('GitHub token needs "Actions: write" permission to start the run');
  if (!r.ok) throw new Error('Could not start the run (HTTP ' + r.status + ')');
  return startedAt;
}

export async function latestSwingRun(gh) {
  const r = await fetch(codeUrl(`/actions/workflows/${WORKFLOW}/runs?per_page=5`), { cache: 'no-store', headers: headers(gh) });
  if (!r.ok) return null;
  const run = ((await r.json()).workflow_runs || []).find((x) => x.event !== 'push');
  return run ? { status: run.status, conclusion: run.conclusion, url: run.html_url, createdAt: new Date(run.created_at).getTime() } : null;
}
