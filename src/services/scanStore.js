// Tiny external store so a scan keeps running (and keeps its results) when the
// user switches pages. Panes unmount on navigation; the scan promise and its
// state live here instead of in component state.
import { useSyncExternalStore } from 'react';

export function createScanStore(initial) {
  let state = { ...initial };
  const subs = new Set();
  return {
    running: false,
    get: () => state,
    set(patch) {
      const p = typeof patch === 'function' ? patch(state) : patch;
      state = { ...state, ...p };
      subs.forEach((f) => f());
    },
    subscribe(f) { subs.add(f); return () => { subs.delete(f); }; },
  };
}

export function useScanStore(store) {
  return useSyncExternalStore(store.subscribe, store.get);
}

// Auto-scan on page open only if the last finished scan is older than this.
export const FRESH_MS = 5 * 60 * 1000;
export const isFresh = (ts) => !!ts && Date.now() - ts < FRESH_MS;

export const optionsStore = createScanStore({
  loading: false, error: '', groups: [], vix: 0, progress: '', updTime: '',
  scanId: 0, marketCtxMap: {}, lastScanAt: 0, startedAt: 0,
  hits: {}, seenKeys: null, // hits: SL/target reached since scan · seenKeys: picks of previous scan (for NEW badge)
});
export const picksStore = createScanStore({
  loading: false, error: '', picks: [], scanStats: null, time: '',
  progress: '', scanId: 0, lastScanAt: 0, startedAt: 0,
  hits: {}, seenKeys: null,
});
export const breakoutStore = createScanStore({
  loading: false, error: '', cards: [], stats: null, time: '', progress: '', startedAt: 0,
});
