import { isBullSignal } from './github';
// ── Log service — signal log read/write + outcome resolution ─────
// Extracted from LogPane.jsx so the pane only handles UI/state wiring.
// All calculation and GitHub/API-call logic for the Signal Log tab lives here.

import { ghWriteDay, ghReadDay, ghReadIndex } from './github';
import { fetchQ } from './api';
import { getISTDate } from '../utils/marketTime';
import { isClosed, isWin } from './outcome.js';
import { resolveOpenSignal } from './monitorEngine.js';

export function computeDayStats(sigs) {
  const closed  = sigs.filter(s => isClosed(s));
  const hits    = sigs.filter(s => isWin(s)).length;
  const winRate = closed.length ? Math.round(hits/closed.length*100) : null;
  return { total:sigs.length, hits, sls:closed.length-hits, open:sigs.filter(s=>s.status==='OPEN').length, winRate };
}

export function getSignalFeedKey(sig) {
  return sig?.instrKey || sig?.key || '';
}

// ctx: { gh, days, lg, updateBadge }
export async function loadSignalLog(ctx) {
  const { gh, days, lg, updateBadge } = ctx;
  if (!gh.token || !gh.user || !gh.repo) throw new Error('GitHub not configured — go to ⚙ Settings to set it up.');

  const { dates } = await ghReadIndex(gh);
  const sorted = [...dates].sort();
  let calDates;
  if (days === 1) {
    const todayStr = getISTDate();
    calDates = sorted.includes(todayStr) ? [todayStr] : sorted.slice(-1);
  } else {
    calDates = sorted.slice(-days).reverse();
  }

  const all = [];
  const shaMap = {};
  // Read each calendar date in batches of 5
  for (let i = 0; i < calDates.length; i += 5) {
    const batch = calDates.slice(i, i + 5);
    const res = await Promise.allSettled(batch.map(d => ghReadDay(gh, d)));
    res.forEach((r, idx) => {
      if (r.status === 'fulfilled' && r.value?.signals?.length) {
        all.push(...r.value.signals);
        if (r.value.sha) shaMap[batch[idx]] = r.value.sha;
      }
    });
  }
  // Primary: newest logged first. Secondary (only breaks ties within the
  // same date+time — e.g. a whole scan batch logged in the same minute):
  // OPEN signals before closed ones, since those are the actionable ones.
  all.sort((a, b) => {
    const byTime = (b.date + b.time).localeCompare(a.date + a.time);
    if (byTime !== 0) return byTime;
    const rank = (s) => (s.status === 'OPEN' ? 0 : 1);
    return rank(a) - rank(b);
  });
  updateBadge('log', String(all.length));
  if (days === 1 && calDates[0] && calDates[0] !== getISTDate()) {
    lg(`Signal log: no entry for today yet — showing ${calDates[0]} (${all.length} signals)`, 'w');
  } else {
    lg(`Signal log: ${all.length} signals (${days === 1 ? 'Today' : `${days}d`})`, 'o');
  }
  return { signals: all, shaMap, calDates };
}

// Real-time WS-driven SL/Target resolution — direction-aware (BUY vs SELL).
// Returns the updated signals array and a list of newly-resolved signal ids.
export function applyLivePrices(signals, lastPrices) {
  const updated = signals.map(sig => {
    const feedKey = getSignalFeedKey(sig);
    if (sig.status !== 'OPEN' || !feedKey) return sig;

    const live = lastPrices[feedKey];
    // Display only. Closing and saving belong to the global monitor, so there is one writer.
    if (!live?.ltp) return sig;
    const pnl = sig.entry ? (isBullSignal(sig) ? 1 : -1) * (live.ltp - sig.entry) / sig.entry * 100 : null;
    return { ...sig, livePrice: +live.ltp.toFixed(2), livePnlPct: pnl == null ? null : +pnl.toFixed(2) };
  });
  return { updated };
}

// Polls live REST quotes for all OPEN signals across all day-files and resolves
// SL/Target hits — direction-aware (BUY vs SELL), unlike a naive single-direction check.
// ctx: { gh, token, onTokenExpired, lg }
export async function checkAllOutcomes(ctx) {
  const { gh, token, cfg, onTokenExpired, lg } = ctx;
  if (!gh.token || !gh.user || !gh.repo) throw new Error('GitHub not configured.');
  if (!token) throw new Error('No Upstox token — log in first.');

  const { dates, dailyStats } = await ghReadIndex(gh);
  const datesWithOpen = dates.filter(d => dailyStats[d]?.open > 0);
  if (!datesWithOpen.length) { lg('No open signals found.', 'w'); return { updated: 0 }; }
  lg(`checkAllOutcomes: checking ${datesWithOpen.length} day file(s)`, 'o');

  const dayMap = {};
  const reads = await Promise.allSettled(datesWithOpen.map(d => ghReadDay(gh, d)));
  reads.forEach((res, i) => { if (res.status==='fulfilled'&&res.value?.signals) dayMap[datesWithOpen[i]] = { signals:res.value.signals, sha:res.value.sha }; });

  let updated = 0;
  for (const [date, { signals: daySigs, sha }] of Object.entries(dayMap)) {
    const openSigs = daySigs.filter(s => s.status === 'OPEN');
    if (!openSigs.length) continue;
    const keys = [...new Set(openSigs.map(s => s.instrKey || s.key).filter(Boolean))].join(',');
    let quotes = {};
    try { if (keys) quotes = await fetchQ(keys, token, onTokenExpired); } catch(_) {}
    let changed = false;
    const newSigs = [];
    let closed = 0;
    for (const s of daySigs) {
      const instrK = s.instrKey || s.key;
      if (s.status !== 'OPEN' || !instrK) { newSigs.push(s); continue; }
      const now = new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false });
      const next = await resolveOpenSignal(s, {
        ltp: quotes[instrK]?.last_price ?? null, today: getISTDate(), now, cfg, token, onTokenExpired,
      });
      if (next.status !== 'OPEN') {
        lg(`${isWin(next) ? '✅' : '❌'} ${next.status.replace('_', ' ')}: ${s.sym || s.stock} (blended ${next.pnlPct ?? '—'}%)`, isWin(next) ? 'o' : 'w');
        changed = true; closed++;
      } else if (next !== s && (next.partials || next.trailSL != null || next.beActive)) { changed = true; closed++; }
      newSigs.push(next);
    }
    if (!changed) continue;
    if (await ghWriteDay(gh, newSigs, sha, date)) updated += closed;
    else lg(`⚠ could not save ${date} to GitHub — run the check again`, 'w');
  }
  lg(`✅ checkAllOutcomes: ${updated} signal(s) updated`, 'o');
  return { updated };
}
