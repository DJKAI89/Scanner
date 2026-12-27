// ── GitHub API service ── exact port from HTML ──

import { optionTrigger } from './triggers.js';
import { getISTDate } from '../utils/marketTime.js';
import { splitModelForStorage, mergeModelFromStorage } from './mlRanking.js';
import { isClosed, isWin, isLoss } from './outcome.js';


// ── userId helper — sanitised same as HTML ──
function _uid() {
  return (localStorage.getItem('scanner_user_id') || 'default').replace(/[^a-zA-Z0-9_-]/g, '_');
}

// ── Settings path — MATCHES HTML exactly ──
// HTML: user-settings/{safe_userId}.json
function getSettingsFilePath() {
  return `user-settings/${_uid()}.json`;
}

// ── Signal log paths — MATCHES HTML exactly ──
function getLogFolder()      { return `signal-logs/${_uid()}`; }
function getLogDayPath(date) { return `${getLogFolder()}/${date}.json`; }
function getLogIndexPath()   { return `${getLogFolder()}/index.json`; }
function getAiFolder()       { return `ai-models/${_uid()}`; }
function getAiLatestPath()   { return `${getAiFolder()}/latest.json`; }               // oldest legacy — combined file, read-only fallback
function getAiStockPath()    { return `${getAiFolder()}/stock.json`; }                // previous scheme — flat split, read-only fallback
function getAiOptionPath()   { return `${getAiFolder()}/option.json`; }
function getAiModelIndexPath()        { return `${getAiFolder()}/index.json`; }       // tracks which month is current
function getAiMonthlyStockPath(month)  { return `${getAiFolder()}/${month}/stock.json`; }
function getAiMonthlyOptionPath(month) { return `${getAiFolder()}/${month}/option.json`; }
function getAiHistoryIndexPath()        { return `${getAiFolder()}/history/index.json`; }
function getAiHistoryDayPath(date)      { return `${getAiFolder()}/history/${date}.json`; }
function getVixHistoryPath()            { return `${getAiFolder()}/vix-history.json`; }

// ── Base GitHub fetch ──
const _ghInflight = new Map();

async function _ghFetch(gh, path) {
  if (!gh.token || !gh.user || !gh.repo) return null;
  const reqKey = `${gh.user}/${gh.repo}:${path}`;
  if (_ghInflight.has(reqKey)) return _ghInflight.get(reqKey);
  const pending = (async () => {
    try {
      const r = await fetch(
        `https://api.github.com/repos/${gh.user}/${gh.repo}/contents/${path}`,
        {
          // GitHub answers with max-age=60, so without this the browser re-serves a file it read seconds ago —
          // e.g. the history file right after the app rewrote it — and the page keeps showing the old data.
          cache: 'no-store',
          headers: { Authorization: 'Bearer ' + gh.token, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
        }
      );
      if (r.status === 404) return null;
      if (!r.ok) throw new Error('HTTP ' + r.status);
      return r.json();
    } catch (e) { return null; }
    finally { _ghInflight.delete(reqKey); }
  })();
  _ghInflight.set(reqKey, pending);
  return pending;
}

// ── Base GitHub PUT ──
async function _ghPut(gh, path, content, sha, message) {
  if (!gh.token || !gh.user || !gh.repo) return null;
  const encoded = btoa(unescape(encodeURIComponent(JSON.stringify(content, null, 2))));
  const body = { message, content: encoded };
  if (sha) body.sha = sha;
  return fetch(
    `https://api.github.com/repos/${gh.user}/${gh.repo}/contents/${path}`,
    {
      method: 'PUT',
      headers: {
        Authorization: 'Bearer ' + gh.token,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    }
  );
}

// ── Decode GitHub content (handles both escape styles) ──
function _decode(content) {
  try { return JSON.parse(decodeURIComponent(escape(atob(content.replace(/[\r\n\s]/g, ''))))); }
  catch (e) { return JSON.parse(atob(content.replace(/\n/g, ''))); }
}

// ══════════════════════════════════════════════════════════
// SETTINGS — user-settings/{safe_userId}.json
// Payload: { settings: CFG, upstoxId, savedAt, version }
// Matches HTML exactly
// ══════════════════════════════════════════════════════════

export async function pushSettingsToGH(gh, cfg) {
  if (!gh.token || !gh.user || !gh.repo) return false;
  try {
    const path = getSettingsFilePath();
    const existing = await _ghFetch(gh, path);
    const sha = existing?.sha || null;
    // Build payload — exact same structure as HTML
    const settingsPayload = { ...cfg };
    delete settingsPayload._token; // never store token in GitHub
    const payload = {
      settings: settingsPayload,
      upstoxId: localStorage.getItem('scanner_user_id') || 'unknown',
      savedAt:  new Date().toISOString(),
      version:  'v4',
    };
    const r = await _ghPut(gh, path, payload, sha, 'SCANNER settings sync');
    return r?.ok ?? false;
  } catch (e) { return false; }
}

export async function pullSettingsFromGH(gh) {
  if (!gh.token || !gh.user || !gh.repo) return null;
  try {
    const d = await _ghFetch(gh, getSettingsFilePath());
    if (!d) return null;
    const payload = _decode(d.content);
    if (!payload?.settings) return null;
    return payload.settings; // return just the settings object (same as HTML)
  } catch (e) { return null; }
}

export async function pullAiModelFromGH(gh) {
  try {
    // 1) Current scheme: month-partitioned. index.json says which month is current.
    const indexFile = await _ghFetch(gh, getAiModelIndexPath());
    if (indexFile) {
      const index = _decode(indexFile.content);
      const month = index?.latestMonth;
      if (month) {
        const [stockRes, optionRes] = await Promise.all([
          _ghFetch(gh, getAiMonthlyStockPath(month)),
          _ghFetch(gh, getAiMonthlyOptionPath(month)),
        ]);
        const stockFile  = stockRes  ? _decode(stockRes.content)  : null;
        const optionFile = optionRes ? _decode(optionRes.content) : null;
        if (stockFile || optionFile) return mergeModelFromStorage(stockFile, optionFile);
      }
    }

    // 2) Previous scheme: flat split (stock.json/option.json, no month folder) —
    // covers accounts that retrained under that scheme but haven't since this
    // month-partitioned one shipped.
    const [flatStockRes, flatOptionRes] = await Promise.all([
      _ghFetch(gh, getAiStockPath()),
      _ghFetch(gh, getAiOptionPath()),
    ]);
    const flatStock  = flatStockRes  ? _decode(flatStockRes.content)  : null;
    const flatOption = flatOptionRes ? _decode(flatOptionRes.content) : null;
    if (flatStock || flatOption) return mergeModelFromStorage(flatStock, flatOption);

    // 3) Oldest scheme: single combined latest.json.
    const legacy = await _ghFetch(gh, getAiLatestPath());
    return legacy ? _decode(legacy.content) : null;
  } catch (_) { return null; }
}

export async function pushAiModelToGH(gh, modelPayload) {
  if (!gh.token || !gh.user || !gh.repo || !modelPayload) return false;
  try {
    // Partition by the month the model was actually computed in, not wall-clock
    // "now" — keeps a retrain that runs just after midnight UTC filed under the
    // month its training data belongs to.
    const month = (modelPayload.computedAt || new Date().toISOString()).slice(0, 7);
    const { stock, option } = splitModelForStorage(modelPayload);
    const savedAt = new Date().toISOString();
    const upstoxId = _uid();
    let ok = true;
    if (stock) {
      const path = getAiMonthlyStockPath(month);
      const existing = await _ghFetch(gh, path);
      const r = await _ghPut(gh, path, { ...stock, savedAt, upstoxId, month }, existing?.sha || null, `SCANNER AI stock model · ${upstoxId} · ${month}`);
      ok = ok && (r?.ok ?? false);
    }
    if (option) {
      const path = getAiMonthlyOptionPath(month);
      const existing = await _ghFetch(gh, path);
      const r = await _ghPut(gh, path, { ...option, savedAt, upstoxId, month }, existing?.sha || null, `SCANNER AI option model · ${upstoxId} · ${month}`);
      ok = ok && (r?.ok ?? false);
    }
    // Update the month index so pullAiModelFromGH knows which folder is current.
    const indexExisting = await _ghFetch(gh, getAiModelIndexPath());
    const index = indexExisting ? (_decode(indexExisting.content) || { months: [] }) : { months: [] };
    const months = Array.from(new Set([...(index.months || []), month])).sort();
    const r = await _ghPut(gh, getAiModelIndexPath(), { months, latestMonth: month, updatedAt: savedAt }, indexExisting?.sha || null, `SCANNER AI model index · ${upstoxId} · ${month}`);
    ok = ok && (r?.ok ?? false);
    return ok;
  } catch (_) { return false; }
}

export async function pullVixHistoryFromGH(gh) {
  try {
    const d = await _ghFetch(gh, getVixHistoryPath());
    if (!d) return null;
    return _decode(d.content);
  } catch (_) { return null; }
}

export async function pushVixHistoryToGH(gh, payload) {
  if (!gh.token || !gh.user || !gh.repo || !payload) return false;
  try {
    const existing = await _ghFetch(gh, getVixHistoryPath());
    const sha = existing?.sha || null;
    const r = await _ghPut(gh, getVixHistoryPath(), payload, sha, `SCANNER VIX history · ${_uid()}`);
    return r?.ok ?? false;
  } catch (_) { return false; }
}

export async function appendAiHistoryToGH(gh, snapshot) {
  if (!gh.token || !gh.user || !gh.repo || !snapshot) return false;
  try {
    const today = getISTDate();
    const dayPath = getAiHistoryDayPath(today);
    const dayExisting = await _ghFetch(gh, dayPath);
    const dayR = await _ghPut(gh, dayPath, { date: today, snapshot, upstoxId: _uid() }, dayExisting?.sha || null, `SCANNER AI history · ${_uid()} · ${today}`);

    const indexPath = getAiHistoryIndexPath();
    const indexExisting = await _ghFetch(gh, indexPath);
    const prevIndex = indexExisting ? _decode(indexExisting.content) : { dates: [] };
    const dates = Array.from(new Set([...(prevIndex?.dates || []), today])).sort().slice(-100);
    const indexR = await _ghPut(gh, indexPath, { dates, updatedAt: new Date().toISOString() }, indexExisting?.sha || null, `SCANNER AI history index · ${_uid()}`);

    return (dayR?.ok ?? false) && (indexR?.ok ?? false);
  } catch (_) { return false; }
}

export async function pullAiHistoryFromGH(gh, limit = 100) {
  if (!gh.token || !gh.user || !gh.repo) return [];
  try {
    const indexExisting = await _ghFetch(gh, getAiHistoryIndexPath());
    if (!indexExisting) return [];
    const index = _decode(indexExisting.content);
    const dates = (index?.dates || []).slice(-limit).reverse();
    const items = [];
    for (const date of dates) {
      const day = await _ghFetch(gh, getAiHistoryDayPath(date));
      if (!day) continue;
      const payload = _decode(day.content);
      if (payload?.snapshot) items.push(payload.snapshot);
    }
    return items;
  } catch (_) { return []; }
}

// ══════════════════════════════════════════════════════════
// SIGNAL LOG — signal-logs/{userId}/YYYY-MM-DD.json
// ══════════════════════════════════════════════════════════

// In-memory day cache: date → { signals, sha, loadedAt }
const _ghDayCache = {};
let _lastWriteFailReason = null;
function _cachePut(date, signals, sha) { _ghDayCache[date] = { signals, sha, loadedAt: Date.now() }; }
function _cacheGet(date, maxAgeMs = 90000) {
  const c = _ghDayCache[date];
  if (!c || Date.now() - c.loadedAt > maxAgeMs) return null;
  return c;
}

export async function ghReadDay(gh, date) {
  const cached = _cacheGet(date);
  if (cached) return { signals: cached.signals, sha: cached.sha };
  const d = await _ghFetch(gh, getLogDayPath(date));
  if (!d) {
    // Cache the "file doesn't exist yet" state briefly (5 s) so concurrent
    // Stocks + Options scans share the same empty baseline instead of both
    // hitting GitHub and racing to create the file simultaneously.
    _cachePut(date, [], null);
    _ghDayCache[date].loadedAt = Date.now() - 85000; // expire in ~5 s (maxAge=90000)
    return { signals: [], sha: null };
  }
  try {
    const content = _decode(d.content);
    const signals = content.signals || [];
    _cachePut(date, signals, d.sha);
    return { signals, sha: d.sha };
  } catch (e) { return { signals: [], sha: null }; }
}

function computeLogStats(signals = []) {
  const hits = signals.filter((s) => isWin(s)).length;
  const sls = signals.filter((s) => isLoss(s)).length;
  const open = signals.filter((s) => s.status === 'OPEN').length;
  const closed = hits + sls;
  return {
    total: signals.length,
    hits,
    sls,
    open,
    winRate: closed ? Math.round(hits / closed * 100) : null,
  };
}

export async function ghWriteDay(gh, signals, sha, date, retryCount = 0) {
  const payload = {
    signals,
    lastUpdated: new Date().toISOString(),
    upstoxId:    _uid(),
    date,
    stats:       computeLogStats(signals),
  };
  let r = await _ghPut(gh, getLogDayPath(date), payload, sha, `SCANNER signal log · ${_uid()} · ${date}`);
  if (r?.ok) {
    const rd = await r.json();
    const newSha = rd?.content?.sha || sha;
    _cachePut(date, signals, newSha);
    // Keep the index's open-count in sync with what just got written — this
    // was previously only set once at signal-creation time and never
    // refreshed after a resolution write, so datesWithOpen (used by
    // runSignalMonitor/monitorSignals.mjs to decide which dates to even
    // check) could silently drift stale over time. Fire-and-forget: a
    // missed index refresh here is a minor inefficiency (a resolved date
    // gets checked once more than necessary), not a correctness issue —
    // datesWithOpen only needs the count to still be nonzero, not exact.
    ghUpdateIndex(gh, date, payload.stats).catch(() => {});
    return newSha;
  }

  if (r && r.status !== 409 && r.status !== 422) {
    // Unexpected failure — log status + specific reason for debugging
    const reason = r.status === 401 ? 'token invalid/expired'
      : r.status === 403 ? (r.headers?.get?.('x-ratelimit-remaining') === '0' ? 'GitHub API rate limit hit' : 'token lacks "Contents: write" permission for this repo')
      : r.status === 404 ? 'repo not found — check username/repo name in Settings'
      : `HTTP ${r.status}`;
    console.warn(`[SCANNER] ghWriteDay: ${reason} for ${getLogDayPath(date)}`);
    _lastWriteFailReason = reason;
  }

  if (r && (r.status === 409 || r.status === 422) && retryCount < 2) {
    await new Promise(res => setTimeout(res, 1200 + Math.random() * 800)); // match HTML sleep
    const fresh = await _ghFetch(gh, getLogDayPath(date));
    if (!fresh) {
      return ghWriteDay(gh, signals, null, date, retryCount + 1);
    }

    let freshSignals = [];
    try {
      freshSignals = _decode(fresh.content).signals || [];
    } catch (e) {
      freshSignals = [];
    }

    const existingIds = new Set(freshSignals.map((s) => s.id));
    const merged = freshSignals.map((sig) => {
      const ours = signals.find((item) => item.id === sig.id);
      return (ours && ours.status !== 'OPEN' && sig.status === 'OPEN') ? ours : sig;
    });
    merged.push(...signals.filter((sig) => !existingIds.has(sig.id)));
    return ghWriteDay(gh, merged, fresh.sha || null, date, retryCount + 1);
  }

  // Retries exhausted (2 conflicts in a row) — the computed update (e.g. a
  // signal resolving to SL_HIT/TARGET_HIT) is being silently dropped here.
  // This used to return null with no trace at all, which is exactly the
  // kind of bug that lets a signal sit wrongly marked OPEN indefinitely if
  // two writers (client runSignalMonitor + server monitorSignals.mjs) keep
  // colliding on the same day file. Surfacing it so it's at least visible.
  if (r && (r.status === 409 || r.status === 422)) {
    console.warn(`[SCANNER] ghWriteDay: gave up after ${retryCount} retries for ${getLogDayPath(date)} — update was NOT persisted`);
    _lastWriteFailReason = `write conflict, retries exhausted for ${date}`;
  }
  return null;
}

export async function ghReadIndex(gh) {
  const d = await _ghFetch(gh, getLogIndexPath());
  if (!d) return { dates: [], dailyStats: {}, sha: null };
  try {
    const content = _decode(d.content);
    return { dates: content.dates || [], dailyStats: content.dailyStats || {}, sha: d.sha };
  } catch (e) { return { dates: [], dailyStats: {}, sha: null }; }
}

export async function ghUpdateIndex(gh, date, stats) {
  try {
    const { dates, dailyStats, sha } = await ghReadIndex(gh);
    const newDates   = dates.includes(date) ? dates : [...dates, date].sort();
    // No age cap: the AI trainer learns from every logged day, so the index keeps every date.
    const newStats   = { ...dailyStats, [date]: stats };
    const r = await _ghPut(gh, getLogIndexPath(), {
      dates: newDates, dailyStats: newStats,
      lastUpdated: new Date().toISOString(), upstoxId: _uid(),
    }, sha, `SCANNER index · ${_uid()}`);
    if (r && !r.ok) console.warn(`[SCANNER] ghUpdateIndex: HTTP ${r.status}`);
  } catch (e) { console.warn('[SCANNER] ghUpdateIndex failed:', e.message); }
}

export async function ghReadMultipleDays(gh, maxDays = 30) {
  const { dates: indexed } = await ghReadIndex(gh);
  let dates = indexed;
  // Older indexes were trimmed to 90 days. For deep reads also list the day files in the folder,
  // so days that dropped out of the index are still found.
  if (maxDays > 90) {
    try {
      const folder = await _ghFetch(gh, getLogFolder());
      if (Array.isArray(folder)) {
        const listed = folder.map((i) => i.name).filter((n) => /^\d{4}-\d{2}-\d{2}\.json$/.test(n)).map((n) => n.slice(0, 10));
        dates = [...new Set([...indexed, ...listed])].sort();
      }
    } catch (_) { /* fall back to the index */ }
  }
  if (!dates.length) return [];
  const toFetch = dates.slice(-maxDays);
  const all = [];
  for (let i = 0; i < toFetch.length; i += 5) {
    const batch = toFetch.slice(i, i + 5);
    const res = await Promise.allSettled(batch.map((d) => ghReadDay(gh, d)));
    for (const r of res) { if (r.status === 'fulfilled') all.push(...r.value.signals); }
  }
  return all;
}

// ══════════════════════════════════════════════════════════════
// SIGNAL BUILDERS — EXACT port from HTML
// ══════════════════════════════════════════════════════════════

function _istNow() {
  const d = new Date();
  return {
    date: d.toLocaleDateString('en-CA',    { timeZone: 'Asia/Kolkata' }),
    time: d.toLocaleTimeString('en-IN',    { timeZone: 'Asia/Kolkata', hour12: false }),
  };
}

export function buildStockSignal(p, vixVal) {
  const { date, time } = _istNow();
  const rec = (p.rec || '').toUpperCase();
  const holdDays = rec.includes('STRONG') ? 5 : rec === 'BUY' || rec === 'SELL' ? 3 : rec === 'MODERATE' ? 2 : 1;
  // strength label — exact HTML: getSignalStrength(numInds, conf, reversal).label
  const ni = p.numInds || 0, cf = p.conf || 0;
  const revBoost = p.reversal?.type && p.reversal.type !== 'NONE' ? 1 : 0;
  const eff = ni + revBoost;
  const strengthLabel = (eff >= 5 && cf >= 70) ? 'STRONG' : (eff >= 3 || cf >= 55) ? 'MODERATE' : 'WEAK';
  return {
    id:             `${date}-${time.replace(/:/g,'').slice(0,4)}-${p.s}-STOCK`,
    date, time,
    type:           'STOCK',
    stock:          p.s,
    instrKey:       p.key || null,
    name:           p.n,
    signal:         p.rec,
    confidence:     p.conf,
    strength:       strengthLabel,
    numInds:        p.numInds  || 0,
    entry:          +p.ltp.toFixed(2),
    sl:             +p.sl.toFixed(2),
    target:         +(p.target || p.pot?.mod || 0).toFixed(2),
    targetCons:     +(p.pot?.cons || 0).toFixed(2),
    targetMod:      +(p.pot?.mod  || 0).toFixed(2),
    targetAgg:      +(p.pot?.agg  || 0).toFixed(2),
    rr:             p.pot?.rr || 0,
    winRateEst:     p.pot?.wr || 0,
    risk:           p.risk || 0,
    rsi:            p.rsi  || null,
    vix:            vixVal || null,
    reversal:       p.reversal?.type || 'NONE',
    entryTriggerPx: p.entryTrigger?.trigger || p.ltp,
    triggerMethod:  p.entryTrigger?.method  || 'Market',
    // SL/Target method labels — exact HTML: from slTargets
    slMethod:       p.slTargets?.consMethod?.includes('R1') || p.slTargets?.consMethod?.includes('R2') ? 'S1 support' : 'ATR+VIX',
    tgtMethod:      p.slTargets?.modMethod || '2:1 R:R',
    compositeScore: p.compositeScore || null,
    momentumScore:  p.momentumScore  ?? null,
    mlProbability:  p.mlProbability ?? null,
    mtfGrade: p.mtf?.grade ?? null, mtfScore: p.mtf?.score ?? null, mtfDirs: p.mtf?.dirs ?? null,
    trigger: p.trigger ?? null, turnoverCr: p.turnoverCr ?? null, ema50: p.ema50 ?? null, ema200: p.ema200 ?? null, hi52: p.hi52 ?? null, lo52: p.lo52 ?? null,
    mtfRoomATR: p.mtf?.roomATR ?? null, mtfSupport: p.mtf?.support ?? null, mtfResistance: p.mtf?.resistance ?? null,
    mlAdj:          p.mlAdj ?? null,
    // Persisted so training sees the same values live scoring does, and so the
    // Analysis page's regime-shift / which-model sections have data to read.
    // (Neither field was logged before, so volRegimeShift trained as a constant 0.)
    volRegimeShift: p.volRegimeShift ?? null,
    mlSegment:      p.mlSegment ?? null,
    // ── Indicator snapshot — used by adaptWeights to learn which signals predict wins ──
    // p._indSnap is the SAME object already used at scan time (applyAdaptWeights)
    // in stockScan.js/lookupService.js. Persisting it directly — instead of a
    // separate hand-maintained field list here — is the fix for a real bug: this
    // list had drifted out of sync with _indSnap (missing vixVeryLow, vixHighFear,
    // confluenceStrong/Weak/Conflict, fiiAligned/Against, rsiOversold/Overbought,
    // near52wLow/High, and others), so every one of those flags was silently
    // discarded at log time and could never accumulate the samples adaptWeights
    // needs to learn from them — no matter how long the app ran.
    indicators: p._indSnap || {},
    regime: p.regime || null,
    status:         'OPEN',
    holdDays,
    atr:            p.atr || 0,
    dayChg:         p.chgPct ?? null,     // the stock's own move today, at signal time
    volRatio:       p.volRatio ?? null,   // today's volume vs its 20-day average
    gapPct:         p.gapPct ?? null,     // opening gap vs previous close
    niftyChg:       p.niftyChg ?? null,   // NIFTY's move at signal time (for relative strength)
    // ── Trade management: multi-target partial exits + ATR trailing stop ──
    targetT1:       +(p.pot?.cons || p.target || 0).toFixed(2),
    targetT2:       +(p.target   || p.pot?.mod || 0).toFixed(2),
    targetT3:       +(p.pot?.agg || p.target || 0).toFixed(2),
    partials:       [],
    remainingPct:   100,
    beActive:       false,
    trailSL:        null,
    maxFavPrice:    +p.ltp.toFixed(2),
    exitPrice: null, exitTime: null, exitDate: null, pnlPct: null, exitReason: null, note: '',
  };
}

export function buildOptionSignal(p, vixVal) {
  const { date, time } = _istNow();
  const instrKey = p.instrKey || p.key || p.instrument_key || p.instrumentKey || null;
  const conf = p.confidence || 0;
  const strengthLabel = conf >= 75 ? 'STRONG' : conf >= 55 ? 'MODERATE' : 'WEAK';
  return {
    id:             `${date}-${time.replace(/:/g,'').slice(0,4)}-${p.und}-${p.strike}-${p.type}`,
    date, time,
    type:           'OPTION',
    stock:          p.und,
    instrKey,
    key:            instrKey,
    name:           `${p.und} ${p.strike} ${p.type}`,
    optType:        p.type,
    strike:         p.strike,
    expiry:         p.expiry,
    // signal stores the raw action (BUY or SELL) — exact match with HTML
    signal:         p.action,
    action:         p.action,
    confidence:     conf,
    strength:       strengthLabel,
    numInds:        p.score || 0,
    entry:          +p.entry.toFixed(2),
    sl:             +p.sl.toFixed(2),
    target:         +(p.tgt || 0).toFixed(2),
    rr:             p.rr || 0,
    lot:            p.lot  || 0,
    iv:             p.iv   || 0,
    delta:          p.delta || 0,
    theta:          p.theta || 0,
    capitalReq:     p.amtRequired || 0,
    capitalIsMargin: p.amtIsMargin || false,
    vix:            vixVal || null,
    slTgtMethod:    p.slTgtMethod  || null,
    compositeScore: p.compositeScore  ?? null,
    momentumScore:  p.momentumScore   ?? null,
    mlProbability:  p.mlProbability ?? null,
    mtfGrade: p.mtf?.grade ?? null, mtfScore: p.mtf?.score ?? null, mtfDirs: p.mtf?.dirs ?? null,
    trigger: p.trigger ?? optionTrigger(p), spreadPct: p.spreadPct ?? null, bid: p.bid ?? null, ask: p.ask ?? null,
    mtfRoomATR: p.mtf?.roomATR ?? null, mtfSupport: p.mtf?.support ?? null, mtfResistance: p.mtf?.resistance ?? null,
    mlAdj:          p.mlAdj ?? null,
    // oi was on every pick but never logged, so estimateCostPct (mlRanking.js) saw
    // oi=0 for every closed option and charged the thin-liquidity cost to all of
    // them, and the Analysis liquidity bands could only ever show "0 / no OI".
    // dte likewise: expiryDay trained as a constant while live scoring varied.
    oi:             p.oi ?? null,
    oiChg:          p.oiChg ?? null,
    dte:            p._dte ?? null,
    // Underlying price and max pain at signal time: the model needs them for strike distance
    // (otmPct / moveRatio) and max-pain distance; neither was logged before.
    spot:           p.spot ?? null,
    maxPain:        p.maxPain ?? null,
    atm:            !!p.atm,
    volRegimeShift: p.volRegimeShift ?? null,
    mlSegment:      p.mlSegment ?? null,
    emaCross:       p.emaCross        ?? null,
    priceZone:      p.priceZone       || '',
    oiBuildType:    p.oiBuildType     || '',
    trendAligned:   p.trendAligned    || false,
    // ── Indicator snapshot for adaptWeights ──
    // Same fix as buildStockSignal above: persist the actual _indSnap object
    // computed at scan time instead of a separate, drift-prone field list —
    // this one was missing vixVeryLow, vixHighFear, confluenceStrong/Weak/
    // Conflict, and fiiAligned/Against entirely.
    indicators: p._indSnap || {},
    regime: p.regime || null,
    status:         'OPEN',
    holdDays:       strengthLabel === 'STRONG' ? 3 : strengthLabel === 'MODERATE' ? 2 : 1,
    riskDist:       +Math.abs((p.entry || 0) - (p.sl || 0)).toFixed(2),
    // ── Trade management: multi-target partial exits + R-multiple trailing stop ──
    targetT1:       +(p.t1 ?? p.tgt ?? 0).toFixed(2),
    targetT2:       +(p.t2 ?? p.tgt ?? 0).toFixed(2),
    targetT3:       +(p.t3 ?? p.tgt ?? 0).toFixed(2),
    partials:       [],
    remainingPct:   100,
    beActive:       false,
    trailSL:        null,
    maxFavPrice:    +(p.entry || 0).toFixed(2),
    exitPrice:      null,
    exitTime:       null,
    exitDate:       null,
    pnlPct:         null,
    exitReason:     null,
    note:           '',
  };
}

// ── One-time migration from legacy single file → daily files (exact HTML port) ──
export async function ghMigrateIfNeeded(gh, lg = () => {}) {
  if (!gh.token || !gh.user || !gh.repo) return;
  const migKey = `scanner_log_migrated_v2_${_uid()}`;
  if (localStorage.getItem(migKey)) return; // already done
  try {
    const legacyPath = `signal-logs/${_uid()}.json`;
    const d = await _ghFetch(gh, legacyPath);
    if (!d) { localStorage.setItem(migKey, '1'); return; } // no legacy file
    lg('📦 Migrating legacy signal log to daily files...', 'o');
    const content = _decode(d.content);
    const signals = content.signals || [];
    if (!signals.length) { localStorage.setItem(migKey, '1'); return; }
    // Group by date
    const byDate = {};
    for (const sig of signals) {
      if (!sig.date) continue;
      if (!byDate[sig.date]) byDate[sig.date] = [];
      byDate[sig.date].push(sig);
    }
    let written = 0;
    for (const [date, daySigs] of Object.entries(byDate)) {
      const { sha } = await ghReadDay(gh, date);
      const newSha = await ghWriteDay(gh, daySigs, sha, date);
      if (newSha) {
        await ghUpdateIndex(gh, date, computeLogStats(daySigs));
        written++;
      }
      await new Promise(r => setTimeout(r, 500));
    }
    localStorage.setItem(migKey, '1');
    lg(`✅ Migration complete: ${written} day files from ${signals.length} signals`, 'o');
  } catch (e) { lg('ghMigrateIfNeeded: ' + e.message, 'w'); }
}

// ── isBullSignal — exact HTML port + legacy CALL/PUT backwards compat ──
// 1 = long, -1 = short, 0 = not a trade (WATCH, AVOID, unknown).
export function tradeDirection(sig) {
  const v = String(sig?.signal ?? '').trim().toUpperCase();
  if (!v || v === 'BUY' || v === 'STRONG BUY' || v === 'CALL' || v === 'PUT') return 1; // empty = legacy long
  if (v === 'SELL' || v === 'STRONG SELL') return -1;
  return 0;
}
export function isBullSignal(sig) {
  return tradeDirection(sig) === 1;
}

// ── logSignals — auto-log after each scan (port from HTML logSignals) ──
function signalChangedSignificantly(existing, newSig) {
  const pctDiff = (a, b) => a && b ? Math.abs((a - b) / a * 100) : 0;
  return pctDiff(existing.entry, newSig.entry) > 1 ||
         pctDiff(existing.sl,    newSig.sl)    > 1 ||
         pctDiff(existing.target, newSig.target) > 1;
}

export async function logSignals(gh, newSignals, vixVal, lg = () => {}) {
  if (!gh.token || !gh.user || !gh.repo) { lg('Signal log: GitHub not configured', 'w'); return; }
  if (!newSignals?.length) return;
  try {
    const istDate = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' });
    const { signals, sha } = await ghReadDay(gh, istDate);
    let added = 0, skipped = 0;
    // One idea at a time: no new signal for an underlying+direction while one is still OPEN, and a
    // cooldown after a stop-out. Previously several strikes / re-scans of the same view were logged as
    // separate signals (10 copies of one wrong call = 10 "losses").
    const nowMin = (() => { const p = new Date().toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false }).split(':'); return (+p[0]) * 60 + (+p[1]); })();
    const COOLDOWN_MIN = 45;
    const view = (s) => (s.type === 'STOCK' ? (s.signal === 'SELL' ? -1 : 1) : (((s.action || s.signal) === 'BUY') === ((s.optType || s.type) === 'CE') ? 1 : -1));
    let skippedIdea = 0;
    for (const ns of newSignals) {
      const nv = view(ns);
      const sameIdea = signals.filter(s => s.date === istDate && !s.shadow && s.stock === ns.stock && s.type === ns.type && view(s) === nv);
      const hasOpen = sameIdea.some(s => s.status === 'OPEN');
      const cooling = sameIdea.some(s => {
        if (!(s.status === 'SL_HIT' || (s.status === 'TIME_STOP' && s.pnlPct < 0)) || !s.exitTime) return false;
        const p = String(s.exitTime).split(':');
        return nowMin - ((+p[0]) * 60 + (+p[1])) < COOLDOWN_MIN;
      });
      if (hasOpen || cooling) { skippedIdea++; continue; }
      const existing = signals.filter(s =>
        s.date === istDate && s.status === 'OPEN' &&
        (s.type === 'STOCK'
          ? s.stock === ns.stock && s.type === 'STOCK'
          : s.stock === ns.stock && s.strike === ns.strike && s.optType === (ns.optType || ns.type))
      ).sort((a, b) => b.time.localeCompare(a.time))[0];
      if (existing && !signalChangedSignificantly(existing, ns)) { skipped++; continue; }
      signals.push(ns);
      added++;
    }
    if (skippedIdea) lg(`Signal log: ${skippedIdea} skipped (same idea already open / cooling down)`, 'o');
    if (!added) { lg(`Signal log: ${skipped} skipped (no change)`, 'o'); return; }
    const newSha = await ghWriteDay(gh, signals, sha, istDate);
    if (newSha) {
      const stats = {
        total: signals.length,
        hits:  signals.filter(s => isWin(s)).length,
        sls:   signals.filter(s => isLoss(s)).length,
        open:  signals.filter(s => s.status === 'OPEN').length,
        winRate: null,
      };
      const closed = signals.filter(s => isClosed(s));
      if (closed.length) stats.winRate = Math.round(stats.hits / closed.length * 100);
      ghUpdateIndex(gh, istDate, stats).catch(() => {});
      lg(`Signal log: ✅ +${added} saved · ${skipped} unchanged`, 'o');
    } else {
      lg(`Signal log: ⚠ GitHub write failed (${_lastWriteFailReason || 'unknown reason'}) — ${added} signals NOT saved. Check ⚙ Settings.`, 'w');
    }
  } catch (e) { lg('logSignals: ' + e.message, 'w'); }
}


// ══════════════════════════════════════════════════════════
// Shadow signals — picks the gate rejected, tracked to an outcome.
// Stored apart from the real log (signal-logs/<uid>/shadow/<date>.json) so they
// never pollute real stats, win-rate calibration or the open-signal count.
// ══════════════════════════════════════════════════════════
// Every scored candidate the gate rejected is worth tracking: the model can only learn what the
// filters threw away if those picks are followed to an outcome. Keep the floor low and the caps
// high; the per-day cap keeps one day file well under GitHub's 1 MB inline-read limit.
const SHADOW_MAX_PER_SCAN = 60;
const SHADOW_MIN_CONF = 25;
const SHADOW_MAX_PER_DAY = 350;
function getShadowPath(date) { return `${getLogFolder()}/shadow/${date}.json`; }

export async function logShadowSignals(gh, items, vixVal, lg = () => {}) {
  if (!gh?.token || !gh.user || !gh.repo || !items?.length) return;
  try {
    const { date } = _istNow();
    const built = [];
    const seen = new Set();
    const ranked = [...items].sort((a, b) => ((b.p.confidence ?? b.p.conf ?? 0) - (a.p.confidence ?? a.p.conf ?? 0)));
    for (const it of ranked) {
      const conf = it.p.confidence ?? it.p.conf ?? 0;
      if (conf < SHADOW_MIN_CONF) continue;
      let s;
      try { s = it.type === 'OPTION' ? buildOptionSignal(it.p, vixVal) : buildStockSignal(it.p, vixVal); }
      catch (_) { continue; }
      if (!(s.entry > 0) || !(s.sl > 0)) continue;
      // one shadow per pick per day (first sighting), so repeated scans don't pile up duplicates
      s.id = it.type === 'OPTION'
        ? `shadow-${date}-${s.stock}-${s.strike}-${s.optType}`
        : `shadow-${date}-${s.stock}-STOCK`;
      if (seen.has(s.id)) continue;
      seen.add(s.id);
      s.shadow = true;
      s.shadowReason = it.reason;
      built.push(s);
      if (built.length >= SHADOW_MAX_PER_SCAN) break;
    }
    if (!built.length) return;
    for (let attempt = 0; attempt < 3; attempt++) {
      const f = await _ghFetch(gh, getShadowPath(date));
      const existing = f ? (_decode(f.content).signals || []) : [];
      const have = new Set(existing.map(s => s.id));
      const room = Math.max(0, SHADOW_MAX_PER_DAY - existing.length);
      // When the daily cap bites, keep the strongest candidates (they teach the most).
      const fresh = built.filter(s => !have.has(s.id)).sort((a, b) => (b.confidence || 0) - (a.confidence || 0)).slice(0, room);
      if (!fresh.length) return;
      const payload = { signals: [...existing, ...fresh], date, lastUpdated: new Date().toISOString() };
      const r = await _ghPut(gh, getShadowPath(date), payload, f?.sha, `SCANNER shadow log · ${date}`);
      if (r?.ok) { lg(`Shadow log: +${fresh.length} rejected picks tracked`, 'o'); return; }
      if (!r || (r.status !== 409 && r.status !== 422)) return;
      await new Promise(res => setTimeout(res, 600 + Math.random() * 600));
    }
  } catch (e) { lg('logShadowSignals: ' + e.message, 'w'); }
}

export async function ghReadShadow(gh, maxDays = 30) {
  try {
    const folder = await _ghFetch(gh, `${getLogFolder()}/shadow`);
    if (!Array.isArray(folder)) return [];
    const names = folder.map(i => i.name).filter(n => /^\d{4}-\d{2}-\d{2}\.json$/.test(n)).sort().slice(-maxDays);
    const out = [];
    for (let i = 0; i < names.length; i += 5) {
      const chunk = await Promise.all(names.slice(i, i + 5).map(n => _ghFetch(gh, `${getLogFolder()}/shadow/${n}`)));
      chunk.forEach(f => { if (f) { try { out.push(...(_decode(f.content).signals || [])); } catch (_) {} } });
    }
    return out;
  } catch (_) { return []; }
}

// ══════════════════════════════════════════════════════════
// Taken / skipped + actual fills (item 5). Patches ONE signal in its day file
// with read-fresh → patch → write, retrying on conflict. Deliberately does not
// go through ghWriteDay: its conflict merge only keeps resolved-status changes
// and would silently drop this patch.
// ══════════════════════════════════════════════════════════
export async function ghPatchSignal(gh, date, id, patch) {
  if (!gh?.token || !gh.user || !gh.repo) throw new Error('GitHub not configured');
  for (let attempt = 0; attempt < 3; attempt++) {
    const f = await _ghFetch(gh, getLogDayPath(date));
    if (!f) throw new Error('Day file not found');
    const wrapper = _decode(f.content);
    const signals = wrapper.signals || [];
    if (!signals.some(s => s.id === id)) throw new Error('Signal not found in day file');
    const updated = signals.map(s => (s.id === id ? { ...s, ...patch } : s));
    const payload = { ...wrapper, signals: updated, lastUpdated: new Date().toISOString() };
    const r = await _ghPut(gh, getLogDayPath(date), payload, f.sha, `SCANNER trade journal · ${id}`);
    if (r?.ok) {
      const rd = await r.json();
      _cachePut(date, updated, rd?.content?.sha || f.sha);
      return true;
    }
    if (!r || (r.status !== 409 && r.status !== 422)) throw new Error('GitHub write failed' + (r ? ` (HTTP ${r.status})` : ''));
    await new Promise(res => setTimeout(res, 500 + Math.random() * 500));
  }
  throw new Error('Write conflict — try again');
}
