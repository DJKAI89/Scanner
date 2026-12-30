// Stocks the "Neuron Daily" workflow forecasts after market close. Kept in the data repo as
// neuron-watchlist/<uid>.json and managed from the Neuron page.
import { neuronUid } from './neuronService';

export const MAX_WATCH = 10; // each stock trains 4 models, so the run time grows with every one

const url = (gh, userId) => `https://api.github.com/repos/${gh.user}/${gh.repo}/contents/neuron-watchlist/${neuronUid(userId)}.json`;
const headers = (gh) => ({ Authorization: 'Bearer ' + gh.token, Accept: 'application/vnd.github+json' });

async function read(gh, userId) {
  const r = await fetch(url(gh, userId), { cache: 'no-store', headers: headers(gh) });
  if (r.status === 404) return { stocks: [], sha: undefined };
  if (!r.ok) throw new Error('Could not read the watchlist (HTTP ' + r.status + ')');
  const file = await r.json();
  const bytes = Uint8Array.from(atob(file.content.replace(/\n/g, '')), (c) => c.charCodeAt(0));
  return { stocks: JSON.parse(new TextDecoder().decode(bytes)).stocks || [], sha: file.sha };
}

export const readWatchlist = async (gh, userId) => (await read(gh, userId)).stocks;

/** change(stocks) -> new list. Re-reads first, so an edit from another device is not lost. */
export async function updateWatchlist(gh, userId, change) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { stocks, sha } = await read(gh, userId);
    const next = change(stocks);
    if (next.length > MAX_WATCH) throw new Error(`The daily list holds at most ${MAX_WATCH} stocks`);
    const text = JSON.stringify({ stocks: next }, null, 2);
    const content = btoa(String.fromCharCode(...new TextEncoder().encode(text)));
    const r = await fetch(url(gh, userId), {
      method: 'PUT',
      headers: { ...headers(gh), 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: 'SCANNER neuron watchlist', content, sha }),
    });
    if (r.ok) return next;
    if (r.status !== 409 && r.status !== 422) throw new Error('Could not save the watchlist (HTTP ' + r.status + ')');
  }
  throw new Error('Watchlist changed elsewhere — try again');
}
