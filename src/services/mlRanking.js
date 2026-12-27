const STOCK_FEATURES = [
  'baseConf', 'rr', 'riskInv', 'numInds', 'potential', 'expectedWR',
  'composite', 'momentum', 'bullish', 'reversal', 'aboveVWAP', 'nearSupport',
  'deliveryHigh', 'deliveryLow', 'macdBullCross', 'adxBull', 'rsiBullDiv', 'bbSqueeze',
  'weekday', 'phase', 'regime', 'volRegimeShift', 'sectorStrength', 'newsSentiment', 'gapType',
  'mtfScore', 'mtfGrade', 'mtfRoom',
  // Added: volatility, position inside the yearly range, distance from the trend averages, day move
  'atrPct', 'hi52Dist', 'lo52Dist', 'ema50Dist', 'ema200Dist', 'dayChg',
  // Added: volume vs its 20-day average, move relative to NIFTY, signed opening gap
  'volRatio', 'relStrength', 'gapSigned',
];

const OPTION_FEATURES = [
  'baseConf', 'rr', 'score', 'composite', 'momentum', 'bullish',
  'trendAligned', 'freshCross', 'momentumFresh', 'volSpike', 'oiBuildUp',
  'deltaAbs', 'iv', 'thetaAbs', 'atm', 'capitalLoad', 'nearPDH', 'nearPDL',
  'weekday', 'phase', 'regime', 'volRegimeShift', 'expiryDay', 'sectorStrength', 'newsSentiment',
  'maxPainDist', 'counterTrend',
  'mtfScore', 'mtfGrade', 'mtfRoom', 'spread',
  // Added: how far the strike is, the move needed vs the expected move, time left, liquidity, OI change
  'otmPct', 'moveRatio', 'dteNorm', 'oiLiq', 'oiChgPct',
];

const BASE_COST_PCT = {
  STOCK: 0.28, // statutory friction + ~0.15% slippage
  OPTION: 0.45,
};
// Option cost model: brokerage per order (paid on both legs) + statutory charges, as % of turnover.
const OPTION_COST = { orderFeeRs: 20, statPct: 0.12 };
// These assumptions decide what counts as a win. Override them with your real numbers
// (the nightly trainer reads AI_STOCK_COST_PCT, AI_OPTION_FLAT_COST_PCT, AI_OPTION_ORDER_FEE_RS,
// AI_OPTION_STAT_PCT).
export function setCostModel({ stockPct, optionFlatPct, orderFeeRs, statPct } = {}) {
  const ok = (v) => Number.isFinite(+v) && +v >= 0;
  if (ok(stockPct)) BASE_COST_PCT.STOCK = +stockPct;
  if (ok(optionFlatPct)) BASE_COST_PCT.OPTION = +optionFlatPct;
  if (ok(orderFeeRs)) OPTION_COST.orderFeeRs = +orderFeeRs;
  if (ok(statPct)) OPTION_COST.statPct = +statPct;
  return { ...BASE_COST_PCT, ...OPTION_COST };
}
export function getCostModel() { return { ...BASE_COST_PCT, ...OPTION_COST }; }

// The flat 0.45% option cost applied identically to every trade regardless
// of strike liquidity. A thin contract (near the 500-OI scan floor in
// technical.js's scanChain) trades on a far wider bid-ask spread than a deep
// ATM contract with 10k+ OI — the EV/threshold math was quietly optimistic
// on exactly the trades most likely to bleed to spread. Scales the flat
// baseline by open interest, which is already logged on every option pick.
// Cost model (percent of turnover, round trip). Options: flat brokerage on BOTH legs
// (~₹20/order) spread over the real turnover (premium × lot), plus statutory charges
// (STT on the sell leg, exchange fees, SEBI, GST), plus adverse market-order slippage
// scaled by open interest. Capped so one tiny-premium contract can't dominate averages.
// ── Learning knobs ────────────────────────────────────────────────
// Recency: every closed signal is used. Newer ones simply count more; old ones never drop below
// RECENCY_FLOOR of a new one's weight, so there is no 30/60/90-day cut-off.
const RECENCY_HALF_LIFE_DAYS = 365;
const RECENCY_FLOOR = 0.35;
// Shadow (rejected-but-tracked) signals teach what the filters threw away, but they were never
// "real" trades, so they count half.
const SHADOW_WEIGHT = 0.5;
// Calibration/thresholds are fitted on out-of-fold (walk-forward) predictions once there are this many.
const WF_MIN_OOF = 50;
// Calibration + regime + learned weights + ML are four learners fed by the same outcomes. Their
// combined effect on a signal's confidence is capped so they cannot stack into a runaway swing.
// The model's say grows with how much it has learned from: none below ML_RAMP_START trained signals,
// full from ML_RAMP_FULL. (Rules-only mode is the Settings switch, handled by the app.)
export const ML_RAMP_START = 150;
export const ML_RAMP_FULL = 400;
export const MAX_LEARNED_ADJ = 25;
export function limitLearnedAdj(total) {
  return Math.max(-MAX_LEARNED_ADJ, Math.min(MAX_LEARNED_ADJ, total));
}

export function estimateCostPct(row, type) {
  if (type !== 'OPTION') return BASE_COST_PCT.STOCK;
  const oi = toNum(row?.signal?.oi ?? row?.oi, 0);
  const premium = toNum(row?.signal?.entry ?? row?.entry, 0);
  const lot = toNum(row?.signal?.lot ?? row?.lot, 0);
  const turnover = premium * lot;
  // Missing premium/lot (older logged signals) → fall back to the flat baseline.
  const statFeePct = turnover > 0 ? ((2 * OPTION_COST.orderFeeRs) / turnover) * 100 + OPTION_COST.statPct : BASE_COST_PCT.OPTION * 0.5;
  let slippagePct = 0.50;               // liquid (10k+ OI)
  if (oi <= 0) slippagePct = 1.80;      // no OI on record — treat conservatively
  else if (oi < 1000) slippagePct = 1.80;
  else if (oi < 3000) slippagePct = 1.10;
  else if (oi < 10000) slippagePct = 0.70;
  // A measured bid-ask spread beats the OI-based guess: crossing the spread costs about one
  // full spread across entry + exit.
  const spreadPct = toNum(row?.signal?.spreadPct ?? row?.spreadPct, 0);
  if (spreadPct > 0) slippagePct = Math.max(0.2, spreadPct);
  return +Math.min(4, statFeePct + slippagePct).toFixed(2);
}


// A signal "wins" when it made money AFTER estimated costs, not merely when the
// status flag says TARGET_HIT. With partial exits + break-even/trailing stops,
// TARGET_HIT can net out tiny and SL_HIT can still be break-even/positive, so a
// binary status label taught the models the wrong thing. Falls back to status
// when no realized P&L is recorded.
export function signalWin(sig) {
  const p = sig?.pnlPct;
  if (p == null || !Number.isFinite(+p)) return sig?.status === 'TARGET_HIT';
  return (+p - estimateCostPct(sig, sig.type)) > 0;
}

// Collapse near-identical signals into one "idea". The scanner often logs the same call
// several times (several strikes of one index, repeat scans) within a few minutes. Each
// copy has the same outcome, so counting them separately makes the model overconfident
// and inflates every sample size. Idea key = day + underlying + direction + 30-min block.
// Real (non-shadow) signals win over shadow ones, then the earliest logged.
let IDEA_KEY_BY_STRIKE = false;
// By default one signal per idea (day + underlying + direction + 30-min block). Turning this on keeps
// different strikes of the same idea as separate rows (AI_DEDUPE_BY_STRIKE=1 in the trainer).
export function setIdeaKeyMode({ byStrike } = {}) { IDEA_KEY_BY_STRIKE = !!byStrike; }
const isClosed = (s) => ['TARGET_HIT', 'SL_HIT', 'TIME_STOP'].includes(s?.status);
export function describeDedupe(signals = []) {
  const closed = signals.filter((x) => isClosed(x));
  const kept = dedupeIdeas(closed);
  return { closed: closed.length, kept: kept.length, dropped: closed.length - kept.length, byStrike: IDEA_KEY_BY_STRIKE };
}
export function ideaKey(s) {
  const hm = String(s?.time || '').slice(0, 5).split(':');
  const mins = hm.length === 2 ? (+hm[0]) * 60 + (+hm[1]) : 0;
  const dir = s?.type === 'OPTION' ? (s.optType || s.signal || '') : (s?.signal || s?.rec || '');
  const strike = IDEA_KEY_BY_STRIKE && s?.type === 'OPTION' ? `|${s?.strike}` : '';
  return `${s?.date}|${s?.stock}|${s?.type}|${dir}|${Math.floor(mins / 30)}${strike}`;
}

export function dedupeIdeas(signals = []) {
  const ordered = [...signals].sort((a, b) =>
    (a.shadow ? 1 : 0) - (b.shadow ? 1 : 0)
    || String(a.date).localeCompare(String(b.date))
    || String(a.time).localeCompare(String(b.time)));
  const seen = new Set();
  const out = [];
  for (const s of ordered) {
    const k = ideaKey(s);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(s);
  }
  return out;
}

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function sigmoid(z) {
  if (z >= 0) {
    const ez = Math.exp(-z);
    return 1 / (1 + ez);
  }
  const ez = Math.exp(z);
  return ez / (1 + ez);
}

function logit(p) {
  const safe = clamp(p, 1e-6, 1 - 1e-6);
  return Math.log(safe / (1 - safe));
}

function toNum(v, fallback = 0) {
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function asBool(v) {
  return v === true ? 1 : 0;
}

function safeDateParts(sig) {
  const dateStr = sig?.date || sig?.exitDate || '';
  const d = dateStr ? new Date(`${dateStr}T00:00:00`) : null;
  const weekday = d && !Number.isNaN(d) ? d.getDay() : 1;
  return { weekday };
}

function getPhaseValue(sig) {
  const time = (sig?.time || '').slice(0, 5);
  if (!time) return 0.5;
  const [hh, mm] = time.split(':').map((x) => parseInt(x, 10) || 0);
  const mins = hh * 60 + mm;
  if (mins <= 585) return 0.2;   // 9:45
  if (mins <= 630) return 0.4;   // 10:30
  if (mins <= 750) return 0.7;   // 12:30
  if (mins <= 840) return 0.55;  // 2:00
  return 0.35;
}

function getRegimeValue(sig) {
  const composite = toNum(sig?.compositeScore, 0);
  const momentum = toNum(sig?.momentumScore, 0);
  const vix = toNum(sig?.vix, 18);
  const trend = clamp((Math.abs(composite) / 3.5) * 0.7 + (Math.abs(momentum) / 3) * 0.3, 0, 1);
  const volPenalty = vix >= 22 ? -0.15 : vix <= 13 ? 0.1 : 0;
  return clamp(trend + volPenalty, 0, 1);
}

function getNewsSentiment(sig) {
  return clamp(toNum(sig?.newsSentiment ?? sig?.sentimentScore, 0.5), 0, 1);
}

function getSectorStrength(sig) {
  return clamp(((toNum(sig?.sectorScore, 0) + 5) / 10), 0, 1);
}

function getGapType(sig) {
  const gp = Math.abs(toNum(sig?.gapPct, 0));
  if (gp >= 2) return 1;
  if (gp >= 0.7) return 0.6;
  return 0;
}

function isBullishSignal(sig) {
  const action = (sig?.action || sig?.signal || sig?.rec || '').toUpperCase();
  if (action === 'SELL' || action === 'PUT') return 0;
  if (action === 'BUY' || action === 'CALL' || action.includes('BUY') || action === 'MODERATE') return 1;
  if (sig?.optType === 'PE') return 0;
  return 1;
}

function getIndicators(sig) {
  return sig?._indSnap || sig?.indicators || {};
}

// Live picks carry type 'CE'/'PE' (the contract side) while logged signals carry type 'OPTION' +
// optType 'CE'/'PE'. Both must resolve to the same subtype / segment, or segment models and
// per-subtype thresholds never apply to live picks.
function optSide(sig) {
  const o = String(sig?.optType || '').toUpperCase();
  if (o === 'CE' || o === 'PE') return o;
  const t = String(sig?.type || '').toUpperCase();
  return t === 'CE' || t === 'PE' ? t : '';
}
// Off by default: live picks (type 'CE'/'PE') keep scoring with the blended option model and thresholds,
// exactly as before. On: they resolve to the same index / stock segment as logged signals do.
let LIVE_PICK_SEGMENTS = false;
export function setLivePickSegments(on) { LIVE_PICK_SEGMENTS = !!on; }
function isOptionLike(sig) {
  if (sig?.type === 'OPTION') return true;
  return LIVE_PICK_SEGMENTS && (sig?.type === 'CE' || sig?.type === 'PE');
}

function getOptionSubtype(sig) {
  if (!isOptionLike(sig)) return 'stock';
  const stock = (sig?.stock || sig?.und || '').toUpperCase();
  if (['NIFTY', 'BANKNIFTY', 'FINNIFTY', 'SENSEX'].includes(stock)) return 'index';
  return 'stock';
}

// Logged signals store the FINAL confidence — i.e. AFTER this model's own mlAdj
// was already applied — while live scoring is handed the PRE-ML confidence.
// Training on the post-ML value meant baseConf carried the previous model's
// own output as an input (a feedback loop) and differed from what the model
// sees at serve time by up to ±18 points. Undo the logged mlAdj so both
// sides see the same quantity. Live sigLikes have no mlAdj, so this is a
// no-op at serve time; older logs without mlAdj are likewise unchanged.
// (Also used for the backtest baseline, so "base ranking vs ML ranking" is a
// fair comparison rather than the ML ranking compared against itself.)
function preMlConfidence(sig, fallback = 50) {
  const c = toNum(sig?.confidence ?? sig?.conf, fallback);
  const adj = Number(sig?.mlAdj);
  return Number.isFinite(adj) ? c - adj : c;
}

function getStockFeatureVector(sig) {
  const ind = getIndicators(sig);
  const pot = sig?.pot || {};
  const entry = toNum(sig?.entry, 0);
  const target = toNum(sig?.target ?? sig?.targetMod, 0);
  const sl = toNum(sig?.sl, 0);
  const impliedPotential = entry > 0 && target > 0 ? ((target - entry) / entry) * 100 : 0;
  const impliedRR = entry > 0 && sl > 0 && target > entry && entry > sl ? (target - entry) / (entry - sl) : 0;
  const { weekday } = safeDateParts(sig);
  const px = toNum(sig?.entry ?? sig?.ltp, 0);
  const atr = toNum(sig?.atr, 0), e50 = toNum(sig?.ema50, 0), e200 = toNum(sig?.ema200, 0);
  const hi52 = toNum(sig?.hi52, 0), lo52 = toNum(sig?.lo52, 0);
  return {
    baseConf: clamp(preMlConfidence(sig) / 100, 0, 1),
    rr: clamp(toNum(sig?.rr ?? pot?.rr, impliedRR) / 4, 0, 1.5),
    riskInv: clamp(1 - toNum(sig?.risk, 50) / 100, 0, 1),
    numInds: clamp(toNum(sig?.numInds, 0) / 10, 0, 1.5),
    potential: clamp(toNum(sig?.pot?.base, impliedPotential) / 15, 0, 1.5),
    expectedWR: clamp(toNum(sig?.pot?.wr ?? sig?.winRateEst, 0) / 100, 0, 1),
    composite: clamp(toNum(sig?.compositeScore, 0) / 4, -1.5, 1.5),
    momentum: clamp(toNum(sig?.momentumScore, 0) / 3, -1.5, 1.5),
    bullish: isBullishSignal(sig),
    reversal: asBool(sig?.reversal?.type ? sig.reversal.type !== 'NONE' : ind.reversalFired),
    aboveVWAP: asBool(ind.aboveVWAP),
    nearSupport: asBool(sig?.nearSupp || ind.nearSupp),
    deliveryHigh: asBool(ind.delivHigh),
    deliveryLow: asBool(ind.delivLow),
    macdBullCross: asBool(ind.macdBullCross),
    adxBull: asBool(ind.adxBull),
    rsiBullDiv: asBool(ind.rsiDiv || ind.rsiDivHidden),
    bbSqueeze: asBool(ind.bbSqueeze),
    weekday: weekday / 6,
    phase: getPhaseValue(sig),
    regime: getRegimeValue(sig),
    volRegimeShift: clamp(toNum(sig?.volRegimeShift, 0), 0, 1),
    sectorStrength: getSectorStrength(sig),
    newsSentiment: getNewsSentiment(sig),
    gapType: getGapType(sig),
    ...mtfFeatures(sig),
    atrPct: px > 0 && atr > 0 ? clamp(atr / px / 0.05, 0, 2) : 0.4,
    hi52Dist: px > 0 && hi52 > 0 ? clamp(((hi52 - px) / px) * 2, 0, 1.5) : 0.5,
    lo52Dist: px > 0 && lo52 > 0 ? clamp((px - lo52) / px, 0, 1.5) : 0.5,
    ema50Dist: px > 0 && e50 > 0 ? clamp(((px - e50) / px) * 5, -1.5, 1.5) : 0,
    ema200Dist: px > 0 && e200 > 0 ? clamp(((px - e200) / px) * 5, -1.5, 1.5) : 0,
    dayChg: clamp(toNum(sig?.dayChg ?? sig?.chgPct, 0) / 5, -1.5, 1.5),
    volRatio: Number.isFinite(toNum(sig?.volRatio, NaN)) ? clamp((toNum(sig?.volRatio, 1) - 1) / 2, -1, 2) : 0,
    relStrength: clamp((toNum(sig?.dayChg ?? sig?.chgPct, 0) - toNum(sig?.niftyChg, 0)) / 5, -1.5, 1.5),
    gapSigned: clamp(toNum(sig?.gapPct, 0) / 3, -1.5, 1.5),
  };
}


// Multi-timeframe features. Read from the pick at scan time (sig.mtf) or the logged signal (sig.mtfScore /
// mtfGrade / mtfRoomATR). Unknown (older signals logged before this existed, or no timeframe data) is encoded
// as a typical B-grade value, NOT 0 and not C: the trees split on thresholds, and an encoding that sits next
// to the weak grades would make "no data" look like a weak setup (and old history look weak) to the model.
function mtfFeatures(sig) {
  const m = sig?.mtf || null;
  const score = toNum(m?.score ?? sig?.mtfScore, NaN);
  const room = toNum(m?.roomATR ?? sig?.mtfRoomATR, NaN);
  const grade = m?.grade ?? sig?.mtfGrade;
  return {
    mtfScore: Number.isFinite(score) ? clamp(score / 8, -1.5, 1.5) : 3 / 8,
    mtfGrade: grade === 'A' ? 1 : grade === 'B' ? 0.5 : grade === 'C' ? -0.5 : 0.5,
    mtfRoom: Number.isFinite(room) ? clamp(room / 5, 0, 1.5) : 0.4,
  };
}

function getOptionFeatureVector(sig) {
  const ind = getIndicators(sig);
  const { weekday } = safeDateParts(sig);
  const capital = toNum(sig?.amtRequired ?? sig?.capitalReq, 0);
  const spot = toNum(sig?.spot, 0);
  const strike = toNum(sig?.strike, 0);
  const maxPain = toNum(sig?.maxPain, strike);
  // spot / maxPain were not logged on older signals: encode "unknown" as a typical distance, not as
  // "exactly at max pain".
  const maxPainKnown = spot > 0 && toNum(sig?.maxPain, 0) > 0;
  const maxPainDist = maxPainKnown ? Math.abs(strike - maxPain) / spot : 0.02;
  const side = optSide(sig);
  const entryPx = toNum(sig?.entry, 0);
  const ivPct = toNum(sig?.iv, 0);
  const dteRaw = toNum(sig?._dte ?? sig?.dte, NaN);
  const dte = Number.isFinite(dteRaw) ? Math.max(0.5, dteRaw) : 3;
  let otmPct = 0.03, moveRatio = 0.5;          // typical values when spot is unknown (older logs)
  if (spot > 0 && strike > 0 && side) {
    const otm = side === 'CE' ? Math.max(0, strike - spot) : Math.max(0, spot - strike);
    otmPct = otm / spot;
    const breakEven = side === 'CE' ? strike + entryPx : strike - entryPx;
    const need = side === 'CE' ? Math.max(0, breakEven - spot) : Math.max(0, spot - breakEven);
    const expMove = spot * (Math.max(ivPct, 5) / 100) * Math.sqrt(dte / 365);   // 1-sigma move to expiry
    moveRatio = expMove > 0 ? need / expMove : 0.5;
  }
  const oiNow = toNum(sig?.oi, 0);
  return {
    baseConf: clamp(preMlConfidence(sig) / 100, 0, 1),
    rr: clamp(toNum(sig?.rr, 0) / 4, 0, 1.5),
    score: clamp(toNum(sig?.score ?? sig?.numInds, 0) / 12, 0, 1.5),
    composite: clamp(toNum(sig?.compositeScore, 0) / 4, -1.5, 1.5),
    momentum: clamp(toNum(sig?.momentumScore, 0) / 3, -1.5, 1.5),
    bullish: isBullishSignal(sig),
    trendAligned: asBool(sig?.trendAligned ?? ind.trendAligned),
    freshCross: asBool(ind.freshCross),
    momentumFresh: asBool(ind.momentumFresh),
    volSpike: asBool(ind.volSpike),
    oiBuildUp: asBool(ind.oiBuildUp),
    deltaAbs: clamp(Math.abs(toNum(sig?.delta, 0)), 0, 1.5),
    iv: clamp(toNum(sig?.iv, 0) / 100, 0, 2),
    thetaAbs: clamp(Math.abs(toNum(sig?.theta, 0)) / 2, 0, 2),
    atm: asBool(sig?.atm ?? ind.atm),
    capitalLoad: clamp(capital / 200000, 0, 2),
    nearPDH: asBool(ind.nearPDH),
    nearPDL: asBool(ind.nearPDL),
    weekday: weekday / 6,
    phase: getPhaseValue(sig),
    regime: getRegimeValue(sig),
    volRegimeShift: clamp(toNum(sig?.volRegimeShift, 0), 0, 1),
    expiryDay: clamp(toNum(sig?._dte ?? sig?.dte, 3) <= 1 ? 1 : toNum(sig?._dte ?? sig?.dte, 3) <= 3 ? 0.6 : 0.2, 0, 1),
    sectorStrength: getSectorStrength(sig),
    newsSentiment: getNewsSentiment(sig),
    maxPainDist: clamp(maxPainDist * 20, 0, 2),
    counterTrend: asBool(sig?.trendAligned === false),
    ...mtfFeatures(sig),
    spread: Number.isFinite(toNum(sig?.spreadPct, NaN)) ? clamp(toNum(sig?.spreadPct, 0) / 5, 0, 2) : 0,
    otmPct: clamp(otmPct * 10, 0, 2),
    moveRatio: clamp(moveRatio / 3, 0, 1.5),
    dteNorm: clamp(dte / 30, 0, 1.5),
    oiLiq: oiNow > 0 ? clamp(Math.log10(oiNow) / 6, 0, 1.2) : 0.4,
    oiChgPct: clamp(toNum(sig?.oiChg, 0) / 100, -1.5, 1.5),
  };
}

function getFeatureVector(sig, type) {
  return type === 'STOCK' ? getStockFeatureVector(sig) : getOptionFeatureVector(sig);
}

function vectorize(features, names) {
  return names.map((name) => {
    const v = features[name];
    return Number.isFinite(v) ? v : 0;
  });
}

function collectLeafStats(rows, indices) {
  let grad = 0;
  let hess = 0;
  for (const idx of indices) {
    grad += rows[idx].grad;
    hess += rows[idx].hess;
  }
  return { grad, hess };
}

function leafValue(stats, lambdaL2) {
  return stats.grad / (stats.hess + lambdaL2 + 1e-9);
}

function splitGain(left, right, parent, lambdaL2) {
  return (
    (left.grad * left.grad) / (left.hess + lambdaL2 + 1e-9) +
    (right.grad * right.grad) / (right.hess + lambdaL2 + 1e-9) -
    (parent.grad * parent.grad) / (parent.hess + lambdaL2 + 1e-9)
  );
}

function buildLeafNode(rows, indices, lambdaL2) {
  const stats = collectLeafStats(rows, indices);
  return {
    indices,
    value: leafValue(stats, lambdaL2),
    stats,
    gain: -Infinity,
    split: null,
    left: null,
    right: null,
  };
}

function findBestSplit(rows, indices, featureNames, minDataInLeaf, lambdaL2, minGainToSplit) {
  if (indices.length < minDataInLeaf * 2) return null;
  const parent = collectLeafStats(rows, indices);
  let best = null;

  for (let f = 0; f < featureNames.length; f++) {
    const sorted = indices
      .map((idx) => ({ idx, v: rows[idx].x[f] }))
      .filter((item) => Number.isFinite(item.v))
      .sort((a, b) => a.v - b.v);
    if (sorted.length < minDataInLeaf * 2) continue;

    let leftGrad = 0;
    let leftHess = 0;
    let leftCount = 0;
    for (let i = 0; i < sorted.length - 1; i++) {
      const row = rows[sorted[i].idx];
      leftGrad += row.grad;
      leftHess += row.hess;
      leftCount++;
      const rightCount = sorted.length - leftCount;
      if (leftCount < minDataInLeaf || rightCount < minDataInLeaf) continue;
      if (sorted[i].v === sorted[i + 1].v) continue;

      const left = { grad: leftGrad, hess: leftHess };
      const right = { grad: parent.grad - leftGrad, hess: parent.hess - leftHess };
      const gain = splitGain(left, right, parent, lambdaL2);
      if (gain <= minGainToSplit) continue;
      if (!best || gain > best.gain) {
        best = { feature: f, threshold: (sorted[i].v + sorted[i + 1].v) / 2, gain };
      }
    }
  }
  if (!best) return null;

  const leftIndices = [];
  const rightIndices = [];
  for (const idx of indices) {
    const v = rows[idx].x[best.feature];
    if (v <= best.threshold) leftIndices.push(idx);
    else rightIndices.push(idx);
  }
  if (leftIndices.length < minDataInLeaf || rightIndices.length < minDataInLeaf) return null;
  return { ...best, leftIndices, rightIndices };
}

function flattenTree(node) {
  if (!node.left || !node.right || !node.split) return { value: node.value };
  return {
    feature: node.split.feature,
    threshold: node.split.threshold,
    gain: node.gain,
    left: flattenTree(node.left),
    right: flattenTree(node.right),
  };
}

function predictTree(tree, vector) {
  let node = tree;
  while (node && node.feature != null) {
    node = vector[node.feature] <= node.threshold ? node.left : node.right;
  }
  return node?.value || 0;
}

function buildLeafWiseTree(rows, featureNames, options) {
  const root = buildLeafNode(rows, rows.map((_, idx) => idx), options.lambdaL2);
  const leaves = [root];
  while (leaves.length < options.maxLeaves) {
    let bestLeaf = null;
    let bestLeafIdx = -1;
    let bestSplit = null;
    for (let i = 0; i < leaves.length; i++) {
      const split = findBestSplit(rows, leaves[i].indices, featureNames, options.minDataInLeaf, options.lambdaL2, options.minGainToSplit);
      if (!split) continue;
      if (!bestSplit || split.gain > bestSplit.gain) {
        bestSplit = split;
        bestLeaf = leaves[i];
        bestLeafIdx = i;
      }
    }
    if (!bestLeaf || !bestSplit) break;
    bestLeaf.split = bestSplit;
    bestLeaf.gain = bestSplit.gain;
    bestLeaf.left = buildLeafNode(rows, bestSplit.leftIndices, options.lambdaL2);
    bestLeaf.right = buildLeafNode(rows, bestSplit.rightIndices, options.lambdaL2);
    leaves.splice(bestLeafIdx, 1, bestLeaf.left, bestLeaf.right);
  }
  return flattenTree(root);
}

function predictScore(model, vector) {
  let score = model.baseScore;
  for (const tree of model.trees) score += model.learningRate * predictTree(tree, vector);
  return score;
}

// Bins predictions by probability and records the hit rate seen in each bin.
function buildCalibrationBins(pairs, nBins = 10) {
  if (!pairs.length) return null;
  const bins = Array.from({ length: nBins }, (_, i) => ({ min: i / nBins, max: (i + 1) / nBins, total: 0, hits: 0, avgPred: 0 }));
  for (const { p, y } of pairs) {
    const idx = Math.min(nBins - 1, Math.floor(clamp(p, 0, 0.9999) * nBins));
    bins[idx].total++;
    bins[idx].hits += y;
    bins[idx].avgPred += p;
  }
  return bins.map((bin) => ({
    ...bin,
    avgPred: bin.total ? bin.avgPred / bin.total : (bin.min + bin.max) / 2,
    actual: bin.total ? bin.hits / bin.total : null,
  }));
}

function fitCalibrator(dataset, model) {
  if (!dataset.length) return null;
  return buildCalibrationBins(dataset.map((row) => ({ p: sigmoid(predictScore(model, row.x)), y: row.y })), 10);
}

// Reliability: for each probability band, what the model said vs what really happened.
function reliabilityBins(pairs, nBins) {
  const bins = buildCalibrationBins(pairs, nBins) || [];
  return bins.filter((b) => b.total > 0).map((b) => ({
    lo: +b.min.toFixed(2), hi: +b.max.toFixed(2), n: b.total,
    pred: +b.avgPred.toFixed(3), actual: +(b.actual ?? 0).toFixed(3),
  }));
}

function calibrateProbability(prob, calibrator) {
  if (!calibrator?.length) return prob;
  const idx = Math.min(calibrator.length - 1, Math.floor(clamp(prob, 0, 0.9999) * calibrator.length));
  const bin = calibrator[idx];
  if (!bin || bin.actual == null) return prob;
  // Was a hard cliff: bins with >=3 samples got trusted at a flat 70% weight,
  // bins with 0-2 fell back to raw probability entirely. With typical early
  // dataset sizes most of the 10 bins sit near that cliff, so calibration was
  // either overconfident on a 3-sample bin or a no-op on a 2-sample one.
  // Shrink continuously toward the bin's observed rate as its sample size
  // grows instead, so a 3-sample bin barely moves the estimate and a
  // 50-sample bin is trusted almost fully.
  const weight = clamp(bin.total / (bin.total + 15), 0, 0.85);
  return clamp(bin.actual * weight + prob * (1 - weight), 0.01, 0.99);
}

function summarizeCostAdjusted(rows, type) {
  if (!rows.length) return null;
  const total = rows.length;
  const hits = rows.filter((r) => r.y === 1).length;
  const wr = Math.round((hits / total) * 100);
  const avgNet = rows.reduce((sum, row) => sum + (toNum(row.pnlPct, 0) - estimateCostPct(row, type)), 0) / total;
  return { total, wr, avgNet: +avgNet.toFixed(2) };
}

function buildBacktestRows(signals, model, type) {
  return signals
    .filter((sig) => sig?.type === type)
    .map((sig) => {
      const features = getFeatureVector(sig, type);
      const vector = vectorize(features, model.featureNames);
      const rawProb = sigmoid(predictScore(model, vector));
      const mlProb = calibrateProbability(rawProb, model.calibrator);
      return {
        signal: sig,
        mlProb,
        baseConf: clamp(preMlConfidence(sig) / 100, 0, 1),
        y: signalWin(sig) ? 1 : 0,
        pnlPct: toNum(sig.pnlPct, 0),
      };
    });
}

// Same rows as buildBacktestRows, but from walk-forward predictions made WITHOUT seeing the signal.
function buildBacktestRowsFromOof(preds, model, type) {
  return preds.map((p) => ({
    signal: p.signal,
    mlProb: calibrateProbability(p.raw, model.calibrator),
    baseConf: clamp(preMlConfidence(p.signal) / 100, 0, 1),
    y: p.y,
    pnlPct: toNum(p.signal?.pnlPct, 0),
  })).filter(() => type);
}

function summarizeBacktest(rows, type, thresholds) {
  if (!rows.length) return null;
  const sorted = [...rows].sort((a, b) => b.mlProb - a.mlProb);
  const topN = Math.max(1, Math.floor(sorted.length * 0.25));
  const top = sorted.slice(0, topN);
  const bottom = sorted.slice(-topN);
  const avg = (arr, fn) => arr.reduce((s, x) => s + fn(x), 0) / (arr.length || 1);
  const wr = (arr) => Math.round(avg(arr, (x) => x.y) * 100);
  const overallWr = wr(rows);
  const topQuartileWr = wr(top);
  const bottomQuartileWr = wr(bottom);
  const threshold = thresholds?.probability ?? 0.62;
  const filtered = rows.filter((r) => r.mlProb >= threshold);
  const costSummary = summarizeCostAdjusted(filtered, type);
  return {
    total: rows.length,
    overallWr,
    topQuartileWr,
    bottomQuartileWr,
    upliftTopVsAll: topQuartileWr - overallWr,
    spreadTopVsBottom: topQuartileWr - bottomQuartileWr,
    filtered: costSummary,
  };
}

// Learns the actual confidence adjustment per market regime from logged
// outcomes — replaces the static -18/-8/+4 guesses in applyRegimeAdjustment
// with real observed win-rate deltas, once a regime bucket has enough
// samples (≥15) to trust. Buckets below that stay on the static default
// (returned as null so the caller knows to fall back).
function calibrateRegimePenalties(closedSignals) {
  const buckets = { CHOPPY_HIGH_VOL: [], CHOPPY: [], TRENDING_CALM: [], TRENDING: [], NEUTRAL: [] };
  for (const s of closedSignals) {
    const r = s.regime;
    if (r && buckets[r]) buckets[r].push(signalWin(s) ? 1 : 0);
  }
  const overall = closedSignals.length
    ? closedSignals.filter((s) => signalWin(s)).length / closedSignals.length
    : 0.5;

  const out = {};
  for (const [regime, results] of Object.entries(buckets)) {
    if (results.length < 15) continue; // not enough data — caller keeps static default
    const wr = results.reduce((a, b) => a + b, 0) / results.length;
    // Scale the win-rate delta vs overall into a confidence-point adjustment,
    // same rough magnitude as the original hand-tuned constants (-18..+4).
    out[regime] = Math.round(clamp((wr - overall) * 60, -20, 8));
  }
  return out;
}

// Learns the actual win rate per `rec` bucket (STRONG BUY / BUY / MODERATE /
// WATCH / other) from closed-signal outcomes — replaces the static guess
// table in technical.js's calcPotential with a measured one once a bucket has
// enough samples (>=20) to trust. Buckets below that are omitted so the
// caller falls back to the static table for those specific recs only.
function calibrateExpectedWR(closedSignals) {
  const buckets = {};
  for (const s of closedSignals) {
    const rec = s?.rec;
    if (!rec) continue;
    (buckets[rec] || (buckets[rec] = [])).push(signalWin(s) ? 1 : 0);
  }
  const out = {};
  for (const [rec, results] of Object.entries(buckets)) {
    if (results.length < 20) continue;
    const wr = Math.round((results.reduce((a, b) => a + b, 0) / results.length) * 100);
    out[rec] = clamp(wr, 35, 80);
  }
  return Object.keys(out).length ? out : null;
}

function optimizeThresholds(dataset, model, type, oofRows = null) {
  // Prefer honest out-of-fold probabilities; the in-sample ones flatter every threshold.
  const rows = oofRows && oofRows.length >= 40 ? oofRows : buildBacktestRows(dataset.map((d) => d.signal || d), model, type);
  // minRR floor raised from 1.2/1.3 to 1.6 for both types: at ~55-60% win
  // rate and real transaction costs (BASE_COST_PCT above), a sub-1.5 RR
  // barely clears breakeven after costs — see avgNet in summarizeBacktest.
  const SAFE_DEFAULTS = { probability: 0.62, minConfidence: 65, maxRisk: 55, minRR: 1.6, maxCapital: 0, deltaGate: 0.40, ivGate: 15, sampleSize: rows.length };
  // Hard floor: below 40 closed signals, learned thresholds are too easily
  // overfit to noise (this exact failure mode silently starved all option
  // picks in production once already) — stay on safe defaults entirely.
  if (rows.length < 40) return SAFE_DEFAULTS;

  // Dropped 0.55 from the sweep — that floor let too many marginal signals
  // through once combined with the (now-tightened) RR floor above.
  const candidates = [0.58, 0.6, 0.62, 0.65, 0.68, 0.7, 0.74];
  let best = { probability: 0.62, score: -Infinity };
  for (const p of candidates) {
    const filtered = rows.filter((r) => r.mlProb >= p);
    if (filtered.length < Math.max(10, rows.length * 0.1)) continue;
    const wr = filtered.filter((r) => r.y === 1).length / filtered.length;
    const avgNet = filtered.reduce((sum, r) => sum + (r.pnlPct - estimateCostPct(r, type)), 0) / filtered.length;
    const score = wr * 0.7 + (avgNet / 100) * 0.3;
    if (score > best.score) best = { probability: p, score };
  }

  // Same sweep, but for the raw delta/IV signal gates (calcOptConfidenceFull's
  // hardcoded 0.40 / 15) — only meaningful for options, needs the signal's
  // own delta/iv, not present on stock rows.
  let deltaGate = 0.40, ivGate = 15;
  if (type === 'OPTION') {
    const withGreeks = dataset.map((d) => d.signal || d).filter((s) => s.delta != null || s.iv != null);
    if (withGreeks.length >= 40) {
      const sweepGate = (field, candidates) => {
        let bestG = { v: candidates[0], score: -Infinity };
        for (const v of candidates) {
          const f = withGreeks.filter((s) => Math.abs(s[field] ?? 0) >= v);
          if (f.length < Math.max(10, withGreeks.length * 0.1)) continue;
          const wr = f.filter((s) => signalWin(s)).length / f.length;
          if (wr > bestG.score) bestG = { v, score: wr };
        }
        return bestG.v;
      };
      deltaGate = clamp(sweepGate('delta', [0.25, 0.30, 0.35, 0.40, 0.45, 0.50, 0.55]), 0.25, 0.45);
      ivGate = clamp(sweepGate('iv', [8, 10, 12, 15, 18, 22, 26]), 8, 18);
    }
  }

  return {
    probability: clamp(best.probability, 0.58, 0.7),
    minConfidence: Math.round(clamp(best.probability, 0.58, 0.7) * 100),
    maxRisk: type === 'STOCK' ? 48 : 58,
    minRR: 1.6,
    maxCapital: type === 'OPTION' ? 120000 : 0,
    deltaGate, ivGate,
    sampleSize: rows.length,
  };
}

function collectFeatureImportance(model) {
  if (!model?.trees?.length) return [];
  const acc = {};
  const walk = (tree) => {
    if (!tree || tree.feature == null) return;
    const cur = acc[tree.feature] || { gain: 0, splits: 0 };
    cur.gain += tree.gain || 0;
    cur.splits += 1;
    acc[tree.feature] = cur;
    walk(tree.left);
    walk(tree.right);
  };
  model.trees.forEach(walk);
  const totalGain = Object.values(acc).reduce((sum, item) => sum + item.gain, 0) || 1;
  return Object.entries(acc).map(([featureIdx, item]) => ({
    feature: model.featureNames[Number(featureIdx)] || featureIdx,
    gain: +item.gain.toFixed(4),
    splits: item.splits,
    importance: +((item.gain / totalGain) * 100).toFixed(1),
  })).sort((a, b) => b.gain - a.gain);
}

function evaluateModel(model, dataset) {
  let correct = 0;
  let brier = 0;
  for (const row of dataset) {
    const raw = sigmoid(predictScore(model, row.x));
    const p = calibrateProbability(raw, model.calibrator);
    if ((p >= 0.5 ? 1 : 0) === row.y) correct++;
    brier += Math.pow(p - row.y, 2);
  }
  return {
    accuracy: dataset.length ? +(correct / dataset.length).toFixed(3) : 0,
    brier: dataset.length ? +(brier / dataset.length).toFixed(4) : 1,
  };
}

// `gain` only matters while training (collectFeatureImportance sums it into
// topFeatures, which is stored separately) — once that's done, keeping gain
// on every persisted node is dead weight repeated across every tree, and
// this hand-rolled GBM's JSON has no way to compress repeated key names.
// Stripped here, after topFeatures is computed but before the model is
// returned for storage.
function stripTrainingOnlyFields(node) {
  if (!node) return node;
  if (node.feature == null) return { value: node.value };
  return {
    feature: node.feature,
    threshold: node.threshold,
    left: stripTrainingOnlyFields(node.left),
    right: stripTrainingOnlyFields(node.right),
  };
}

function trainLightGbmStyleModel(dataset, featureNames, type, label, fast = false) {
  if (dataset.length < 30) return null;
  const positives = dataset.filter((row) => row.y === 1).length;
  const negatives = dataset.length - positives;
  if (positives < 6 || negatives < 6) return null;
  const params = {
    // `fast`: used by trainWalkForward, which retrains a model up to
    // MAX_RETRAINS times just to get a relative accuracy/brier estimate for
    // the overfitting gate — it doesn't need full training-quality depth,
    // so cap iterations/leaves hard to keep the repeated retraining cheap.
    numIterations: fast ? 15 : (dataset.length >= 150 ? 42 : dataset.length >= 90 ? 32 : 24),
    learningRate: dataset.length >= 150 ? 0.07 : 0.09,
    maxLeaves: fast ? 6 : (dataset.length >= 150 ? 10 : 8),
    minDataInLeaf: dataset.length >= 150 ? 10 : 6,
    lambdaL2: 1.5,
    minGainToSplit: 0.0001,
  };
  const baseRate = positives / dataset.length;
  const model = {
    kind: 'lightgbm_style_gbdt_v2',
    type,
    label,
    featureNames,
    baseScore: logit(baseRate),
    learningRate: params.learningRate,
    trees: [],
    trainedOn: dataset.length,
    wins: positives,
    losses: negatives,
    baseRate: +baseRate.toFixed(3),
    computedAt: new Date().toISOString(),
    params,
  };
  const scores = dataset.map(() => model.baseScore);
  for (let iter = 0; iter < params.numIterations; iter++) {
    const rows = dataset.map((row, idx) => {
      const p = sigmoid(scores[idx]);
      const w = row.weight ?? 1;
      return { x: row.x, grad: (row.y - p) * w, hess: Math.max(p * (1 - p), 1e-5) * w };
    });
    const tree = buildLeafWiseTree(rows, featureNames, params);
    model.trees.push(tree);
    for (let i = 0; i < dataset.length; i++) {
      scores[i] += params.learningRate * predictTree(tree, dataset[i].x);
    }
  }
  model.calibrator = fitCalibrator(dataset, model);
  const metrics = evaluateModel(model, dataset);
  const baseBrier = +(baseRate * (1 - baseRate)).toFixed(4);
  const topFeatures = collectFeatureImportance(model).slice(0, 8);
  return {
    ...model,
    trees: model.trees.map(stripTrainingOnlyFields),
    accuracy: metrics.accuracy,
    brier: metrics.brier,
    baseBrier,
    edge: +(baseBrier - metrics.brier).toFixed(4),
    topFeatures,
  };
}

function getSegmentLabel(sig, type) {
  if (type === 'STOCK') {
    const phase = getPhaseValue(sig);
    return phase <= 0.25 ? 'stock_opening' : phase >= 0.65 ? 'stock_midday' : 'stock_late';
  }
  const subtype = getOptionSubtype(sig);
  const dir = (sig?.type === 'OPTION' || LIVE_PICK_SEGMENTS) ? optSide(sig) : String(sig?.optType || '').toUpperCase();
  return `${subtype}_${dir || 'OPTION'}`.toLowerCase();
}

function buildDataset(signals, type, featureNames, label = null) {
  const rows = signals
    .filter((sig) => sig?.type === type)
    .filter((sig) => !label || getSegmentLabel(sig, type) === label)
    .map((sig) => {
      const features = getFeatureVector(sig, type);
      return {
        signal: sig,
        y: signalWin(sig) ? 1 : 0,
        x: vectorize(features, featureNames),
      };
    });
  // Multiple signals on the same underlying on the same day are usually one
  // real market move counted several times (e.g. 5 option strikes on NIFTY
  // all riding the same intraday swing). Without down-weighting, the split
  // search treats them as 5 independent confirmations of whatever pattern
  // that one day happened to have, inflating the model's apparent edge on
  // patterns that are really just "that one day". Weight each row by
  // 1/(group size) so a clustered day counts once in total, not N times.
  const groups = {};
  for (const row of rows) {
    const key = `${row.signal?.date || ''}|${(row.signal?.stock || row.signal?.und || 'IDX').toUpperCase()}`;
    (groups[key] || (groups[key] = [])).push(row);
  }
  for (const group of Object.values(groups)) {
    const weight = 1 / group.length;
    for (const row of group) row.weight = weight;
  }
  // Recency + provenance weights. Nothing is cut off by age; newer signals count more, older ones
  // fade toward RECENCY_FLOOR. Shadow rows count SHADOW_WEIGHT.
  const stamps = rows.map((r) => Date.parse(r.signal?.date || '')).filter(Number.isFinite);
  const latest = stamps.length ? Math.max(...stamps) : NaN;
  for (const row of rows) {
    const t = Date.parse(row.signal?.date || '');
    const ageDays = Number.isFinite(latest) && Number.isFinite(t) ? Math.max(0, (latest - t) / 86400000) : 0;
    row.weight *= RECENCY_FLOOR + (1 - RECENCY_FLOOR) * Math.pow(0.5, ageDays / RECENCY_HALF_LIFE_DAYS);
    if (row.signal?.shadow) row.weight *= SHADOW_WEIGHT;
  }
  return rows;
}

// Purge + embargo helpers: a training row is only usable for test row `t` if its
// trade had already closed before `t` was entered (purge), and it is not among the
// last few rows right before `t` (embargo) — otherwise outcome windows overlap and leak.
const WF_EMBARGO_FRAC = 0.01;
const entryKey = (s) => `${s?.date || ''} ${s?.time || '00:00'}`;
const exitKey = (s) => `${s?.exitDate || s?.date || ''} ${s?.exitDate ? (s?.exitTime || '23:59') : '23:59'}`;

function trainWalkForward(dataset, featureNames, type, label, { maxRetrains = 60, budgetMs = 90000 } = {}) {
  if (dataset.length < 40) return null;
  const sorted = [...dataset].sort((a, b) => `${a.signal.date}${a.signal.time || ''}`.localeCompare(`${b.signal.date}${b.signal.time || ''}`));
  const minTrain = Math.max(25, Math.floor(sorted.length * 0.5));
  // Cap the number of retrains by striding through the test window so runtime stays bounded as the
  // log grows. Each fold now trains with the SAME settings as the model that is actually served
  // (it used to be a lighter model), so the accuracy measured is the accuracy of what ships.
  const testPoints = sorted.length - minTrain;
  const stride = Math.max(1, Math.ceil(testPoints / maxRetrains));
  const startedAt = Date.now();
  let correct = 0;
  let brier = 0;
  const preds = [];
  for (let i = minTrain; i < sorted.length; i += stride) {
    // Runtime guard: stop adding folds once the time budget is spent (keeps the nightly job bounded
    // as the log grows); the folds already done are still a valid out-of-fold sample.
    if (Date.now() - startedAt > budgetMs && preds.length >= 25) break;
    const embargo = Math.max(1, Math.floor(sorted.length * WF_EMBARGO_FRAC));
    const testEntry = entryKey(sorted[i].signal);
    const train = sorted.slice(0, Math.max(0, i - embargo))
      .filter((r) => exitKey(r.signal) < testEntry);
    if (train.length < 25) continue;
    const model = trainLightGbmStyleModel(train, featureNames, type, label, false);
    if (!model) continue;
    const raw = sigmoid(predictScore(model, sorted[i].x));
    const prob = calibrateProbability(raw, model.calibrator);
    if ((prob >= 0.5 ? 1 : 0) === sorted[i].y) correct++;
    brier += Math.pow(prob - sorted[i].y, 2);
    preds.push({ raw, prob, y: sorted[i].y, signal: sorted[i].signal });
  }
  const tested = preds.length;
  if (!tested) return null;
  const accuracy = +(correct / tested).toFixed(3);
  const brierAvg = +(brier / tested).toFixed(4);
  const baseRate = preds.reduce((s, p) => s + p.y, 0) / tested;
  const baseBrier = +(baseRate * (1 - baseRate)).toFixed(4);
  // Drift check: how the newest slice of out-of-fold predictions did vs the whole window.
  const k = Math.min(40, Math.max(15, Math.floor(tested * 0.3)));
  const recent = preds.slice(-k);
  const recentAcc = recent.filter((p) => (p.prob >= 0.5 ? 1 : 0) === p.y).length / recent.length;
  const recentBrier = recent.reduce((s, p) => s + Math.pow(p.prob - p.y, 2), 0) / recent.length;
  return {
    tested,
    accuracy,
    brier: brierAvg,
    baseRate: +baseRate.toFixed(3),
    baseBrier,
    edge: +(baseBrier - brierAvg).toFixed(4),
    recent: { n: recent.length, accuracy: +recentAcc.toFixed(3), brier: +recentBrier.toFixed(4) },
    degraded: tested >= 40 && recentAcc < accuracy - 0.12,
    preds,   // stripped before the model is stored
  };
}

// Segment models train on a fraction of the global dataset, so at the old
// floor (trainedOn >= 25, no walk-forward check) a segment could win this
// selection purely by overfitting a small slice — in-sample edge/accuracy
// looks great, live performance doesn't. Require a real sample size AND
// walk-forward accuracy that actually matches or beats the global model
// before trusting a segment over it.
const MIN_SEGMENT_SAMPLES = 40;
const SEGMENT_WF_TOLERANCE = 0.02;

function chooseRollback(globalModel, segmentModels) {
  const globalWF = globalModel?.walkForward?.accuracy ?? globalModel?.accuracy ?? 0;
  const qualified = segmentModels.filter((m) => {
    if (!m || m.trainedOn < MIN_SEGMENT_SAMPLES) return false;
    if (m.walkForward?.accuracy == null) return false;
    return m.walkForward.accuracy >= globalWF - SEGMENT_WF_TOLERANCE;
  });
  if (!qualified.length) return globalModel;
  return qualified.sort((a, b) => {
    const ea = ((a.oof?.edge ?? a.edge) || 0) + (a.walkForward?.accuracy || 0) * 0.2;
    const eb = ((b.oof?.edge ?? b.edge) || 0) + (b.walkForward?.accuracy || 0) * 0.2;
    return eb - ea;
  })[0];
}

// Walk-forward result without the heavy prediction list (that is only needed while training).
function wfSummary(wf) {
  if (!wf) return null;
  const { preds, ...rest } = wf; // eslint-disable-line no-unused-vars
  return rest;
}

// Replaces the in-sample calibrator with one fitted on out-of-fold predictions (what the model said
// about signals it had NOT seen), and records the honest out-of-fold numbers on the model.
function applyOutOfFold(model, ds, wf) {
  model.calibrationSource = 'in-sample';
  model.walkForward = wfSummary(wf);
  model.oof = wf ? { n: wf.tested, accuracy: wf.accuracy, brier: wf.brier, baseBrier: wf.baseBrier, edge: wf.edge } : null;
  if (!wf?.preds || wf.preds.length < WF_MIN_OOF) return;
  // Final untouched check: the newest ~15% of out-of-fold predictions are NOT used to fit the
  // calibrator or the thresholds, only to report how the finished model does.
  const holdoutN = wf.preds.length >= WF_MIN_OOF + 20 ? Math.max(15, Math.floor(wf.preds.length * 0.15)) : 0;
  const fitPreds = holdoutN ? wf.preds.slice(0, -holdoutN) : wf.preds;
  const pairs = fitPreds.map((p) => ({ p: p.raw, y: p.y }));
  const nBins = pairs.length >= 150 ? 10 : 5;
  model.calibrator = buildCalibrationBins(pairs, nBins);
  model.calibrationSource = 'walk-forward';
  const m = evaluateModel(model, ds);           // in-sample figures, now with the honest calibrator
  model.accuracy = m.accuracy;
  model.brier = m.brier;
  model.edge = +((model.baseBrier ?? 0) - m.brier).toFixed(4);
  model.reliability = reliabilityBins(fitPreds.map((p) => ({ p: calibrateProbability(p.raw, model.calibrator), y: p.y })), nBins);
  if (holdoutN) {
    const ho = wf.preds.slice(-holdoutN).map((p) => ({ p: calibrateProbability(p.raw, model.calibrator), y: p.y }));
    const hAcc = ho.filter((x) => (x.p >= 0.5 ? 1 : 0) === x.y).length / ho.length;
    const hBrier = ho.reduce((a, x) => a + Math.pow(x.p - x.y, 2), 0) / ho.length;
    const hRate = ho.reduce((a, x) => a + x.y, 0) / ho.length;
    model.holdout = { n: ho.length, accuracy: +hAcc.toFixed(3), brier: +hBrier.toFixed(4), edge: +(hRate * (1 - hRate) - hBrier).toFixed(4) };
  }
  model.holdoutN = holdoutN;
}

function trainFamily(signals, type, featureNames) {
  const baseDataset = buildDataset(signals, type, featureNames);
  const globalModel = trainLightGbmStyleModel(baseDataset, featureNames, type, `${type.toLowerCase()}_global`);
  if (!globalModel) return null;
  const oofByLabel = {};
  const globalWf = trainWalkForward(baseDataset, featureNames, type, globalModel.label, { maxRetrains: 90, budgetMs: 150000 });
  oofByLabel[globalModel.label] = globalWf?.preds || null;
  applyOutOfFold(globalModel, baseDataset, globalWf);

  const labelSet = [...new Set(signals.filter((s) => s.type === type).map((s) => getSegmentLabel(s, type)))];
  const segmentModels = labelSet.map((label) => {
    const ds = buildDataset(signals, type, featureNames, label);
    const model = trainLightGbmStyleModel(ds, featureNames, type, label);
    if (!model) return null;
    const wf = trainWalkForward(ds, featureNames, type, label, { maxRetrains: 40, budgetMs: 60000 });
    oofByLabel[label] = wf?.preds || null;
    applyOutOfFold(model, ds, wf);
    return model;
  }).filter(Boolean);

  const servingModel = chooseRollback(globalModel, segmentModels);
  // Thresholds are tuned on out-of-fold probabilities (the serving model's if it has enough, else the
  // global model's), not on predictions for signals the model was trained on.
  const thrModel = (oofByLabel[servingModel.label]?.length >= 40) ? servingModel : globalModel;
  const thrAll = oofByLabel[thrModel.label];
  const thrPreds = thrAll ? thrAll.slice(0, thrAll.length - (thrModel.holdoutN || 0)) : null;
  const thresholds = optimizeThresholds(baseDataset, servingModel, type, thrPreds ? buildBacktestRowsFromOof(thrPreds, thrModel, type) : null);
  // Index options (NIFTY/BANKNIFTY) and individual-stock options behave differently (liquidity, IV,
  // win-rate curve). Compute a subtype-specific threshold where there is enough data to trust one;
  // resolveThresholds() falls back to the blended thresholds above elsewhere.
  if (type === 'OPTION') {
    thresholds.bySubtype = {};
    const gPreds = oofByLabel[globalModel.label];
    for (const subtype of ['index', 'stock']) {
      const subsetSignals = signals.filter((s) => s.type === 'OPTION' && getOptionSubtype(s) === subtype);
      const subsetDataset = buildDataset(subsetSignals, type, featureNames);
      if (subsetDataset.length < 40) continue; // same trust floor as optimizeThresholds itself
      const gFit = gPreds ? gPreds.slice(0, gPreds.length - (globalModel.holdoutN || 0)) : null;
      const subRows = gFit ? buildBacktestRowsFromOof(gFit.filter((p) => getOptionSubtype(p.signal) === subtype), globalModel, type) : null;
      thresholds.bySubtype[subtype] = optimizeThresholds(subsetDataset, globalModel, type, subRows);
    }
  }
  // Must exclude OPEN signals — calibrateRegimePenalties treats anything that isn't TARGET_HIT as a loss.
  const resolvedSignals = signals.filter((s) => s.type === type && s.status !== 'OPEN');
  thresholds.regimePenalties = calibrateRegimePenalties(resolvedSignals);
  if (type === 'STOCK') thresholds.wrByRec = calibrateExpectedWR(resolvedSignals);
  const servingWf = servingModel.walkForward;
  return {
    global: globalModel,
    segments: Object.fromEntries(segmentModels.map((m) => [m.label, m])),
    servingLabel: servingModel.label,
    thresholds,
    drift: {
      walkForwardAccuracy: servingWf?.accuracy ?? globalModel.accuracy,
      stable: (servingWf?.accuracy ?? globalModel.accuracy) >= (globalModel.accuracy - 0.08),
      rollbackTo: servingModel.label !== globalModel.label ? servingModel.label : null,
      recent: servingWf?.recent || null,
      degraded: !!servingWf?.degraded,
    },
    topFeatures: collectFeatureImportance(servingModel).slice(0, 8),
  };
}

export function trainSignalMlModels(closedSignals = []) {
  const closed = closedSignals.filter((sig) => !sig.planned && (isClosed(sig)));
  // One sample per idea, not per logged copy (see dedupeIdeas).
  const usable = dedupeIdeas(closed);
  const stockFamily = trainFamily(usable, 'STOCK', STOCK_FEATURES);
  const optionFamily = trainFamily(usable, 'OPTION', OPTION_FEATURES);
  if (!stockFamily && !optionFamily) return null;
  return {
    modelName: 'AI Ensemble Brain',
    version: 'ai-ensemble-v2',
    computedAt: new Date().toISOString(),
    stock: stockFamily?.global || null,
    option: optionFamily?.global || null,
    families: {
      stock: stockFamily,
      option: optionFamily,
    },
    thresholds: {
      stock: stockFamily?.thresholds || null,
      option: optionFamily?.thresholds || null,
    },
    drift: {
      stock: stockFamily?.drift || null,
      option: optionFamily?.drift || null,
    },
  };
}

function selectServingModel(models, sigLike) {
  if (!models || !sigLike) return null;
  const fam = sigLike.type === 'STOCK' ? models.families?.stock : models.families?.option;
  if (!fam) return sigLike.type === 'STOCK' ? models.stock : models.option;
  const label = getSegmentLabel(sigLike, sigLike.type);
  const seg = fam.segments?.[label];
  // Same overfitting gate as chooseRollback (training time): a segment only
  // serves live traffic once it has enough samples AND its walk-forward
  // accuracy actually holds up against the global model.
  const globalWF = fam.global?.walkForward?.accuracy ?? fam.global?.accuracy ?? 0;
  if (seg && seg.trainedOn >= MIN_SEGMENT_SAMPLES
    && seg.walkForward?.accuracy != null
    && seg.walkForward.accuracy >= globalWF - SEGMENT_WF_TOLERANCE) return seg;
  if (fam.drift?.rollbackTo && fam.segments?.[fam.drift.rollbackTo]) return fam.segments[fam.drift.rollbackTo];
  return fam.global;
}

function portfolioPenalty(sigLike) {
  const capital = toNum(sigLike?.amtRequired ?? sigLike?.capitalReq, 0);
  const risk = toNum(sigLike?.risk, 45);
  let penalty = 0;
  if (capital > 150000) penalty += 4;
  if (risk > 60) penalty += 5;
  if (sigLike?.type === 'OPTION' && sigLike?.trendAligned === false) penalty += 3;
  return penalty;
}

// `regime` is already a model feature (getRegimeValue feeds getStockFeatureVector
// /getOptionFeatureVector), so the model itself learns whatever weight a high-regime
// reading deserves. The old flat "regime > 0.75 -> +0.03" bonus here boosted the
// output a second time on top of that — double-counting the same signal. Dropped;
// kept is the composite/direction divergence check below, which flags a genuine
// disagreement the leaf splits don't reliably isolate at the sample sizes this
// system trains on.
function regimeAdjustment(sigLike, prob) {
  const bullish = isBullishSignal(sigLike);
  const composite = toNum(sigLike?.compositeScore, 0);
  if (bullish && composite < -1) return clamp(prob - 0.06, 0.01, 0.99);
  if (!bullish && composite > 1) return clamp(prob - 0.06, 0.01, 0.99);
  return prob;
}

// RR and risk are already model features (rr/riskInv) AND already hard-filtered
// at the scan level (stockScan.js's `pot.rr >= minRR` / `risk < maxRisk`, and
// optionScan.js's matching RR filter) — the penalties that used to live here for
// those two conditions applied the same signal a third time. Only the modelProb
// floor and the option IV/counter-trend interaction (not something the model
// reliably isolates on its own) remain as a genuine backstop.
function suppressionPenalty(sigLike, modelProb, thresholds) {
  let penalty = 0;
  if (modelProb < (thresholds?.probability || 0.62) - 0.08) penalty += 6;
  if (sigLike?.type === 'OPTION' && toNum(sigLike?.iv, 0) > 45 && sigLike?.trendAligned === false) penalty += 5;
  return penalty;
}

export function explainMlPrediction(sigLike, models) {
  const model = selectServingModel(models, sigLike);
  if (!model) return [];
  const features = getFeatureVector(sigLike, sigLike.type);
  const featureNames = model.featureNames;
  const fullVector = vectorize(features, featureNames);
  const fullProb = calibrateProbability(sigmoid(predictScore(model, fullVector)), model.calibrator);
  return featureNames.map((name, idx) => {
    const partial = [...fullVector];
    partial[idx] = 0;
    const prob = calibrateProbability(sigmoid(predictScore(model, partial)), model.calibrator);
    return {
      feature: name,
      impact: +((fullProb - prob) * 100).toFixed(1),
      value: fullVector[idx],
    };
  }).sort((a, b) => Math.abs(b.impact) - Math.abs(a.impact)).slice(0, 5);
}

// ── Storage split ──────────────────────────────────────────────────
// The combined single model file grows with every segment that crosses its
// training-sample floor and every boosting iteration added as data
// accumulates — measured this hitting several hundred KB well before a
// mature dataset, against GitHub Contents API's 1MB per-file cap. Splitting
// stock/option into their own files (github.js additionally partitions each
// by month, so a new period always starts a fresh pair instead of growing
// one file forever) keeps this bounded. These two helpers are the single
// source of truth for that split/merge shape so github.js (client) and
// train-ai-model.mjs (offline script) can't drift apart on it.
export function splitModelForStorage(models) {
  if (!models) return { stock: null, option: null };
  const meta = { modelName: models.modelName, version: models.version, computedAt: models.computedAt };
  return {
    stock: models.families?.stock ? { ...meta, family: models.families.stock } : null,
    option: models.families?.option ? { ...meta, family: models.families.option } : null,
  };
}

export function mergeModelFromStorage(stockFile, optionFile) {
  if (!stockFile && !optionFile) return null;
  const meta = stockFile || optionFile;
  // The NEWER of the two models' timestamps. Taking the stock file's alone made an option-only update look
  // like the old stock date, so the history row was mislabelled and replaced an older row with the same key.
  const newest = [stockFile?.computedAt, optionFile?.computedAt].filter(Boolean).sort().pop() || meta.computedAt;
  return {
    modelName: meta.modelName,
    version: meta.version,
    computedAt: newest,
    stock: stockFile?.family?.global || null,
    option: optionFile?.family?.global || null,
    families: {
      stock: stockFile?.family || null,
      option: optionFile?.family || null,
    },
    thresholds: {
      stock: stockFile?.family?.thresholds || null,
      option: optionFile?.family?.thresholds || null,
    },
    drift: {
      stock: stockFile?.family?.drift || null,
      option: optionFile?.family?.drift || null,
    },
  };
}

export function buildModelSnapshot(models) {
  if (!models) return null;
  return {
    version: models.version,
    modelName: models.modelName,
    computedAt: models.computedAt,
    stock: models.families?.stock ? {
      trainedOn: models.families.stock.global?.trainedOn || 0,
      accuracy: models.families.stock.global?.accuracy || 0,
      edge: models.families.stock.global?.edge || 0,
      walkForward: models.families.stock.global?.walkForward?.accuracy || 0,
      topFeatures: models.families.stock.topFeatures || [],
      servingLabel: models.families.stock.servingLabel || 'stock_global',
      oofEdge: models.families.stock.global?.oof?.edge ?? null,
      holdoutEdge: models.families.stock.global?.holdout?.edge ?? null,
      calibration: models.families.stock.global?.calibrationSource || 'in-sample',
      degraded: !!models.families.stock.drift?.degraded,
    } : null,
    option: models.families?.option ? {
      trainedOn: models.families.option.global?.trainedOn || 0,
      accuracy: models.families.option.global?.accuracy || 0,
      edge: models.families.option.global?.edge || 0,
      walkForward: models.families.option.global?.walkForward?.accuracy || 0,
      topFeatures: models.families.option.topFeatures || [],
      servingLabel: models.families.option.servingLabel || 'option_global',
      oofEdge: models.families.option.global?.oof?.edge ?? null,
      holdoutEdge: models.families.option.global?.holdout?.edge ?? null,
      calibration: models.families.option.global?.calibrationSource || 'in-sample',
      degraded: !!models.families.option.drift?.degraded,
    } : null,
  };
}

export function runMlBacktest(signals, models) {
  if (!signals?.length || !models) return null;
  const stockModel = selectServingModel(models, { type: 'STOCK', date: signals[0]?.date, time: signals[0]?.time });
  const optionModel = selectServingModel(models, { type: 'OPTION', date: signals[0]?.date, time: signals[0]?.time, stock: 'NIFTY', optType: 'CE' });
  const out = {};
  if (stockModel) out.stock = summarizeBacktest(buildBacktestRows(signals, stockModel, 'STOCK'), 'STOCK', models.thresholds?.stock);
  if (optionModel) out.option = summarizeBacktest(buildBacktestRows(signals, optionModel, 'OPTION'), 'OPTION', models.thresholds?.option);
  return Object.keys(out).length ? out : null;
}

export function getPortfolioAiGuidance(openSignals = [], candidateSignals = [], models) {
  const typeCounts = {};
  const underlyingCounts = {};
  openSignals.forEach((s) => {
    typeCounts[s.type] = (typeCounts[s.type] || 0) + 1;
    const u = s.stock || s.und || s.name;
    if (u) underlyingCounts[u] = (underlyingCounts[u] || 0) + 1;
  });

  const suggestions = candidateSignals.slice(0, 10).map((sig) => {
    const explain = explainMlPrediction(sig, models);
    const penalty = portfolioPenalty(sig) + ((underlyingCounts[sig.stock || sig.und] || 0) >= 2 ? 5 : 0);
    const sizePct = clamp(2.2 - penalty * 0.12, 0.4, 2.2);
    const dailyStopPct = sig.type === 'OPTION' ? 2.8 : 1.8;
    const baseLabel = sig.stock || sig.und || sig.name;
    const symbol = sig.type === 'OPTION' && sig.strike != null
      ? `${baseLabel} ${sig.strike}${sig.optType || ''}`
      : baseLabel;
    return {
      id: sig.id || `${baseLabel}_${sig.strike || ''}_${sig.optType || ''}_${sig.time}`,
      symbol,
      suggestedRiskPct: +sizePct.toFixed(2),
      dailyStopPct,
      clusterPenalty: penalty,
      topReasons: explain,
    };
  });

  return {
    maxConcurrent: openSignals.length >= 8 ? 8 : 6,
    typeExposure: typeCounts,
    underlyingExposure: underlyingCounts,
    suggestions,
  };
}

// Same selection logic as selectServingModel, but returns which label served
// the prediction (for logging/analysis) instead of the model object itself.
function describeServingLabel(models, sigLike) {
  if (!models || !sigLike) return 'none';
  const fam = sigLike.type === 'STOCK' ? models.families?.stock : models.families?.option;
  if (!fam) return 'global';
  const label = getSegmentLabel(sigLike, sigLike.type);
  const seg = fam.segments?.[label];
  const globalWF = fam.global?.walkForward?.accuracy ?? fam.global?.accuracy ?? 0;
  if (seg && seg.trainedOn >= MIN_SEGMENT_SAMPLES
    && seg.walkForward?.accuracy != null
    && seg.walkForward.accuracy >= globalWF - SEGMENT_WF_TOLERANCE) return label;
  if (fam.drift?.rollbackTo && fam.segments?.[fam.drift.rollbackTo]) return `rollback:${fam.drift.rollbackTo}`;
  return 'global';
}

// Single source of truth for which threshold set applies to a given signal —
// used here, and by optionScan.js/lookupService.js's hard filters, so the
// index-vs-stock split (see trainFamily) can't drift out of sync between
// where the probability is scored and where it's filtered, the way the
// un-segmented thresholds used to drift between pages.
export function resolveThresholds(models, sig) {
  const base = sig?.type === 'STOCK' ? models?.thresholds?.stock : models?.thresholds?.option;
  if (sig?.type === 'OPTION' && base?.bySubtype) {
    const subtype = getOptionSubtype(sig);
    return base.bySubtype[subtype] || base;
  }
  return base;
}

// ── Shared signal gate ──────────────────────────────────────────
// The pass/fail decision (learned-vs-manual confidence floor, RR floor, risk/
// capital ceiling, hard aiBlock veto) was being hand-rewritten at every call
// site — stockScan.js's main pipeline, stockScan.js's breakout pipeline,
// optionScan.js, and lookupService.js (twice, stock + option) — and had
// already drifted apart more than once: a missing RR floor, a looser capital
// fallback, a missing aiBlock check, incomplete breakout parity. One function,
// called everywhere a signal is accepted or rejected, so the gate itself
// can't diverge from itself again — fixing it once now fixes it everywhere.
// Callers pass flat, already-extracted values (not nested pot/sig shapes) so
// a shape mismatch between pipelines can't silently change behavior; for
// OPTION, sigForThresholds is the pick itself, needed only so resolveThresholds
// can read its underlying for the index-vs-stock subtype split.
export function evaluateSignalGate({ type, aiBlock, conf, rr, potBase = null, risk = null, rec = null, amtRequired = null, mlModels, cfg, sigForThresholds }) {
  if (aiBlock) return { passes: false, reason: 'aiBlock' };

  if (type === 'STOCK') {
    const t = mlModels?.thresholds?.stock || null;
    const effMinConf = Math.min(t?.minConfidence ?? 999, cfg.minStockConf || 65);
    if (conf < effMinConf) return { passes: false, reason: 'minConfidence' };
    if (potBase != null && potBase < (cfg.pot || 3)) return { passes: false, reason: 'potential' };
    if (risk != null && risk >= (t?.maxRisk || cfg.risk || 55)) return { passes: false, reason: 'maxRisk' };
    if ((rr ?? 0) < (t?.minRR || cfg.rr || 1.2)) return { passes: false, reason: 'minRR' };
    if (rec === 'WATCH' || rec === 'AVOID') return { passes: false, reason: 'rec' };
    return { passes: true };
  }

  // OPTION
  const t = resolveThresholds(mlModels, sigForThresholds);
  const effMinConf = Math.min(t?.minConfidence ?? 999, cfg.minOptConf);
  if (conf < effMinConf) return { passes: false, reason: 'minConfidence' };
  if ((rr || 0) < (t?.minRR || cfg.optRR || 1.5)) return { passes: false, reason: 'minRR' };
  const learnedCap = t?.maxCapital;
  const capLimit = Math.min(learnedCap > 0 ? learnedCap : Infinity, cfg.maxOptCapital > 0 ? cfg.maxOptCapital : Infinity);
  if (Number.isFinite(capLimit) && amtRequired > capLimit) return { passes: false, reason: 'maxCapital' };
  return { passes: true };
}

// Same clock buildStockSignal/buildOptionSignal (github.js) stamp onto a signal
// when it is logged. Scoring happens BEFORE a signal exists, so sigLike has no
// date/time — which silently pinned weekday to Monday and phase to 0.5 for every
// live score while the model trained on the real values, and (because the STOCK
// segment label is derived from phase) meant stock_opening / stock_midday models
// could never be selected live.
function istClock() {
  const d = new Date();
  return {
    date: d.toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }),
    time: d.toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }),
  };
}

export function applyMlRanking(confidence, models, sigLikeIn) {
  const clock = sigLikeIn ? istClock() : null;
  const sigLike = sigLikeIn ? { ...sigLikeIn, date: sigLikeIn.date || clock.date, time: sigLikeIn.time || clock.time } : sigLikeIn;
  const model = models?.featureNames ? models : selectServingModel(models, sigLike);
  if (!model || !sigLike) return { confidence, mlProbability: null, mlAdj: 0, aiBlock: false, explanation: [] };
  const familyThresholds = resolveThresholds(models, sigLike);
  const features = getFeatureVector(sigLike, sigLike.type);
  const vector = vectorize(features, model.featureNames);
  const rawProb = sigmoid(predictScore(model, vector));
  let probability = calibrateProbability(rawProb, model.calibrator);
  probability = regimeAdjustment(sigLike, probability);

  const baseProb = clamp(toNum(confidence, 50) / 100, 0.01, 0.99);
  const sampleFactor = clamp(model.trainedOn / 180, 0.2, 1);
  // Honest (out-of-fold) edge when the model has one; the in-sample edge only as a fallback.
  const edgeFactor = clamp(((model.oof?.edge ?? model.edge) || 0) / 0.06, 0, 1);
  const walkForwardFactor = clamp((model.walkForward?.accuracy || model.accuracy || 0.5), 0.35, 0.8);
  // If the newest out-of-fold predictions have fallen well below the model's long-run accuracy, the
  // market has probably shifted: halve the model's say until the next retrain proves itself again.
  const driftInfo = models?.featureNames ? null : models?.drift?.[sigLike.type === 'STOCK' ? 'stock' : 'option'];
  const driftMult = driftInfo?.degraded ? 0.5 : 1;
  // No demonstrated skill: out-of-fold results are no better than guessing the average win rate.
  const skillMult = model.oof && model.oof.n >= 40 && model.oof.edge <= 0 ? 0.5 : 1;
  const famGlobal = models?.featureNames ? model : (models?.[sigLike.type === 'STOCK' ? 'stock' : 'option'] || model);
  const learnedFrom = famGlobal?.trainedOn ?? model.trainedOn ?? 0;
  const rampMult = clamp((learnedFrom - ML_RAMP_START) / (ML_RAMP_FULL - ML_RAMP_START), 0, 1);
  const trust = (0.18 + (0.28 * sampleFactor) + (0.18 * edgeFactor) + (0.18 * walkForwardFactor)) * driftMult * skillMult * rampMult;
  let adj = clamp((probability - baseProb) * 100 * trust, -18, 18);
  // portfolioPenalty (capital load / cluster risk) is intentionally NOT applied
  // here anymore — it's a position-sizing concern (see getPortfolioAiGuidance),
  // not a probability-of-winning concern, and capitalLoad/trendAligned are
  // already model features. Folding it into confidence conflated "how likely
  // is this to win" with "how much should I risk on it".
  adj -= suppressionPenalty(sigLike, probability, familyThresholds);

  const nextConfidence = clamp(Math.round(confidence + adj), 1, 99);
  const explanation = explainMlPrediction(sigLike, { ...models, featureNames: model.featureNames });
  // Same stale-threshold lockout risk as minConfidence (see stockScan.js/
  // optionScan.js): familyThresholds.probability is learned from historical
  // signals logged under whatever scoring formula was live at the time. If
  // the formula changes (e.g. removing fixed indicator bonuses) the model's
  // probability output shifts too, but the block floor doesn't move until a
  // fresh retrain happens — and since blocked signals never get logged, that
  // retrain can't happen. Capping the floor at 0.5 (a genuine "worse than a
  // coinflip" line, not a tuned magic number) keeps the block meaningful
  // without letting a stale threshold lock signal flow out entirely.
  const aiBlock = probability < Math.min((familyThresholds?.probability || 0.62) - 0.1, 0.5);
  return {
    confidence: nextConfidence,
    mlProbability: Math.round(probability * 100),
    mlAdj: +adj.toFixed(1),
    aiBlock,
    mlSegment: models?.featureNames ? 'external' : describeServingLabel(models, sigLike),
    explanation,
    servingLabel: model.label,
    calibrationSource: model.calibrationSource || 'in-sample',
    driftDegraded: !!driftInfo?.degraded,
    mlTrust: +trust.toFixed(3),
  };
}


// ── Champion / challenger ─────────────────────────────────────────
// Decides whether a freshly trained family (stock or option) should replace the one currently live.
// Uses the HONEST numbers (walk-forward / out-of-fold), never the in-sample ones.
//   - nothing new to learn from  -> keep the live model (no pointless daily commits)
//   - candidate lost a lot of its data (e.g. a bad load) -> keep the live model
//   - candidate's out-of-fold edge dropped clearly below the live model's and is itself weak -> keep
//   - candidate is worse than just guessing your average win rate while the live one is not -> keep
export function decidePromotion(candidate, incumbent, { force = false } = {}) {
  if (!candidate) return { promote: false, reason: 'no candidate model' };
  if (force) return { promote: true, reason: 'forced (AI_FORCE_PROMOTE)' };
  if (!incumbent) return { promote: true, reason: 'no live model yet' };
  const pick = (fam) => fam?.segments?.[fam.servingLabel] || fam?.global || null;
  const c = pick(candidate), i = pick(incumbent);
  if (!c) return { promote: false, reason: 'candidate has no serving model' };
  if (!i) return { promote: true, reason: 'live model unreadable' };
  const cg = candidate.global || c, ig = incumbent.global || i;
  if (cg.trainedOn === ig.trainedOn && cg.wins === ig.wins) return { promote: false, reason: 'no new closed signals since the live model' };
  if ((cg.trainedOn || 0) < (ig.trainedOn || 0) * 0.5) return { promote: false, reason: `candidate trained on far less data (${cg.trainedOn} vs ${ig.trainedOn})` };
  const cEdge = c.oof?.edge ?? null, iEdge = i.oof?.edge ?? null;
  if (cEdge != null && iEdge != null) {
    if (cEdge < iEdge - 0.015 && cEdge < 0.01) return { promote: false, reason: `out-of-fold edge fell ${iEdge} -> ${cEdge}` };
    if (cEdge < -0.005 && iEdge >= 0.005) return { promote: false, reason: `candidate is below the base rate (edge ${cEdge}) while the live model is not (${iEdge})` };
    // A big fall in honest edge is a regression even when the new edge is still positive. Not applied when the
    // candidate saw far more data than the live model (>30% more), because the two numbers are then measured
    // on different history and are not directly comparable.
    const comparable = (cg.trainedOn || 0) <= (ig.trainedOn || 0) * 1.3;
    if (comparable && cEdge < iEdge - 0.03) return { promote: false, reason: `out-of-fold edge dropped too much ${iEdge} -> ${cEdge}` };
  }
  return { promote: true, reason: cEdge != null ? `out-of-fold edge ${cEdge}${iEdge != null ? ` (live ${iEdge})` : ''}` : 'candidate accepted' };
}
