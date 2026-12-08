import RiskBanner from '../components/RiskBanner.jsx';
import React, { useState, useEffect, useMemo } from 'react';
import { useApp } from '../context/AppContext';
import { Spinner, ErrorBanner, MarketClosedBanner, LastUpdated, StatCard, EmptyState } from '../components/common.jsx';
import ScanProgress from '../components/ScanProgress';
import { resolveAccessToken } from '../services/api';
import { fmt, fmtC, interpVIX } from '../utils/formatters';
import { getIST, getISTDate } from '../utils/marketTime';
import { isWeeklyExpiryDay } from '../constants/config';
import { useMarketFeed } from '../hooks/useMarketFeed';
import { AccentCard, CardHeader, LevelsStrip, ProgressStat, MetricGrid, MetricMini, SignalTags, FooterNote, Banner, contextTags, KpiStrip, MtfTags } from '../components/cardKit';
import Icon from '../components/Icon.jsx';
import { ConfidenceBreakdown } from '../components/ConfidenceBreakdown';
import { optionsStore, useScanStore, isFresh } from '../services/scanStore';
import { StaleBadge, SortBar, StatusBadges, CompactBody, useLevelHits, markNew } from '../components/scanKit.jsx';
import { sendNotification } from '../services/stockScan';
import { runOptionsScan, getOptionKey, withLiveOI, calcStructure, VIX_KEY } from '../services/optionScan';

const OPT_FILTERS = [
  { id:'all',label:'All' },{ id:'nifty',label:'Nifty' },{ id:'banknifty',label:'BankNifty' },
  { id:'sensex',label:'Sensex' },{ id:'finnifty',label:'FinNifty' },{ id:'stocks',label:'📊 Stocks' },
  { id:'buy',label:'📈 BUY' },{ id:'sell',label:'📉 SELL' },
  { id:'aligned',label:'✅ With-Trend' },{ id:'counter',label:'⚠ Counter-Trend' },
];

import { OptionsTable, useIsDesktop } from '../components/DataTables.jsx';

const OPT_SORTS = [['default', 'Default'], ['conf', 'Confidence'], ['rr', 'R:R'], ['delta', 'Delta'], ['ai', 'AI win']];
const SORT_FN = {
  conf:  (a, b) => (b.confidence || 0) - (a.confidence || 0),
  rr:    (a, b) => (b.rr || 0) - (a.rr || 0),
  delta: (a, b) => Math.abs(b.delta || 0) - Math.abs(a.delta || 0),
  ai:    (a, b) => (b.mlProbability ?? -1) - (a.mlProbability ?? -1),
};
const pickId  = (p) => `${p.und}|${p.strike}|${p.type}|${p.expiry}`;
const INDEX_NAMES = ['NIFTY', 'BANKNIFTY', 'SENSEX', 'FINNIFTY'];

function OptionCard({ pick, cfg: cardCfg }) {
  const { openSignalSymbols } = useApp();
  const alreadyOpen = openSignalSymbols?.has(pick.und);
  const dte = (() => {
    if (!pick.expiry) return null;
    const today = new Date(getISTDate());
    const exp = new Date(pick.expiry);
    return Math.round((exp - today) / 86400000);
  })();
  const isBuy   = pick.action === 'BUY';
  const dir     = isBuy ? 'bull' : pick.action === 'SELL' ? 'bear' : 'neutral';
  const dc      = Math.abs(pick.delta || 0) >= 0.5 ? '#16a34a' : Math.abs(pick.delta || 0) >= 0.3 ? '#d97706' : '#dc2626';
  const ivc     = (pick.iv || 0) >= 35 ? '#dc2626' : (pick.iv || 0) >= 20 ? '#d97706' : '#16a34a';
  const minConf = cardCfg?.minOptConf || 65;
  const slPct   = pick.entry > 0 ? ((pick.entry - pick.sl) / pick.entry * 100).toFixed(2) : 0;
  const tgtPct  = pick.entry > 0 ? ((pick.tgt - pick.entry) / pick.entry * 100).toFixed(2) : 0;
  // Signed from the real prices (not from the action): a WATCH pick used to show the stop as + and the target as -.
  const slMove  = pick.entry > 0 ? (pick.sl  - pick.entry) / pick.entry * 100 : 0;
  const tgtMove = pick.entry > 0 ? (pick.tgt - pick.entry) / pick.entry * 100 : 0;
  const vix_    = pick.vix || 15;
  const ivRatio = pick.iv > 0 && vix_ > 0 ? +(pick.iv / vix_).toFixed(2) : null;
  const ivCheap = ivRatio != null && ivRatio < 0.80;
  const ivRich  = ivRatio != null && ivRatio > 1.40;
  const isExpiry = isWeeklyExpiryDay();
  const isOpening = (() => { const d = new Date(new Date().toLocaleString('en-US',{timeZone:'Asia/Kolkata'})); const m = d.getHours()*60+d.getMinutes(); return m>=555&&m<=585; })();
  const portSz = cardCfg?.portSize || 500000, riskPct2 = cardCfg?.riskPct || 2;
  const maxRisk = portSz * riskPct2 / 100;
  const lossPerLot = pick.maxLoss || 0;
  // 0 = even ONE lot would risk more than your per-trade limit (previously forced to at least 1 lot,
  // which recommended trades that broke the risk rule).
  const recLots = lossPerLot > 0 ? Math.floor(maxRisk / lossPerLot) : 0;
  const tooBig = lossPerLot > 0 && recLots < 1;
  const recCapital = recLots > 0 ? recLots * (pick.entry || 0) * (pick.lot || 1) : 0;
  const sizeColor = recLots <= 1 ? '#92400e' : recLots >= 3 ? '#15803d' : '#1d4ed8';
  const sizeBg    = recLots <= 1 ? '#fffbeb' : recLots >= 3 ? '#f0fdf4' : '#eff6ff';
  const delta_ = Math.abs(pick.delta || 0.4), theta_ = Math.abs(pick.theta || 0);
  const spot_  = pick.spot || 0;
  const isCE_  = pick.type === 'CE';
  const beSpot = spot_ > 0 ? (isCE_ ? pick.strike + (pick.entry||0) : pick.strike - (pick.entry||0)) : 0;
  const bePct  = spot_ > 0 ? ((beSpot - spot_) / spot_ * 100).toFixed(2) : '?';
  const oiMap  = { LONG_BUILD:{txt:'📈 Long Build-up',tone:'green'}, SHORT_COVER:{txt:'↩ Short Covering',tone:'green'}, SHORT_BUILD:{txt:'📉 Short Build-up',tone:'red'}, LONG_UNWIND:{txt:'↪ Long Unwinding',tone:'red'} };
  const ivEnvMap = { EXPANDING:{txt:'🔥 IV Expanding',tone:'amber'}, RISING:{txt:'↑ IV Rising',tone:'amber'}, CONTRACTING:{txt:'❄ IV Contracting',tone:'blue'}, FALLING:{txt:'↓ IV Falling',tone:'blue'} };
  const pzoneTone = pick.priceZone === 'abovePDH' || pick.priceZone === 'nearPDH' ? 'green' : pick.priceZone === 'belowPDL' || pick.priceZone === 'nearPDL' ? 'red' : 'amber';
  const pzoneLabel = pick.priceZone === 'abovePDH' ? `📈 Above PDH ₹${pick.pdh||''} — breakout zone (+10 conf)` : pick.priceZone === 'nearPDH' ? `📈 Near PDH ₹${pick.pdh||''} — approaching breakout (+5 conf)` : pick.priceZone === 'belowPDL' ? `📉 Below PDL ₹${pick.pdl||''} — breakdown zone (+10 conf)` : pick.priceZone === 'nearPDL' ? `📉 Near PDL ₹${pick.pdl||''} — approaching breakdown (+5 conf)` : pick.priceZone === 'unknown' ? `ℹ Previous-day high/low not available — no zone adjustment` : `⚠ Mid-range (PDH ₹${pick.pdh||'?'} / PDL ₹${pick.pdl||'?'}) — caution (-6 conf)`;

  const scenarios = [-2,-1,0,1,2].map(pct => {
    const dSpot = spot_ * pct / 100, dPrem = delta_ * dSpot * (isCE_ ? 1 : -1);
    const newPrem = Math.max(0, (pick.entry||0) + dPrem), pnl = newPrem - (pick.entry||0);
    return { pct, newPrem:+newPrem.toFixed(2), pnl:+pnl.toFixed(2), pnlPct:pick.entry>0?(pnl/pick.entry*100).toFixed(0):0 };
  });

  // ── Unified signal tags ──
  const tags = [];
  if (dte != null && dte <= 3) {
    tags.push({ label: dte <= 0 ? '⏰ EXPIRES TODAY' : dte === 1 ? '⏰ 1 DTE' : `⏰ ${dte} DTE`, tone: dte <= 1 ? 'red' : 'amber' });
  }
  tags.push(...contextTags(pick)); // regime · confluence · AI win-probability (shared builder in cardKit)
  if (!pick.trendAligned) tags.push({ label: `⚠ AGAINST TREND (${pick.trendDir})`, tone: 'amber' });
  if (pick.atm) tags.push({ label: 'ATM', tone: 'blue' });
  if (pick.emaCross==='bullish_cross'&&pick.type==='CE') tags.push({ label: `📶 EMA CROSS ↑ ${(pick.emaCrossCandles||0)<=1?'FRESH':pick.emaCrossCandles+'c ago'}`, tone:'green' });
  if (pick.emaCross==='bearish_cross'&&pick.type==='PE') tags.push({ label: `📶 EMA CROSS ↓ ${(pick.emaCrossCandles||0)<=1?'FRESH':pick.emaCrossCandles+'c ago'}`, tone:'red' });
  if (!pick.emaCross&&pick.emaTrendBull===true&&pick.type==='CE') tags.push({ label:'📶 EMA Bull', tone:'green' });
  if (!pick.emaCross&&pick.emaTrendBull===false&&pick.type==='PE') tags.push({ label:'📶 EMA Bear', tone:'red' });
  if ((pick.volRatio||0)>=2.0) tags.push({ label:`📊 VOL ${pick.volRatio}× surge`, tone:'blue' });
  else if ((pick.volRatio||0)>=1.5) tags.push({ label:`📊 VOL ${pick.volRatio}× avg`, tone:'blue' });
  if (pick.momentumFresh) tags.push({ label:'⚡ FRESH momentum', tone:'amber' });
  if (pick.priceZone) tags.push({ label: pzoneLabel, tone: pzoneTone });
  if (pick.oiBuildType && pick.oiBuildType!=='NEUTRAL' && oiMap[pick.oiBuildType]) {
    const b = oiMap[pick.oiBuildType];
    tags.push({ label: `${b.txt}${(pick.oiBuildBonus||0)!==0?' '+(pick.oiBuildBonus>0?'+':'')+pick.oiBuildBonus+' conf':''}`, tone: b.tone });
  }
  if (pick.ivEnv && ivEnvMap[pick.ivEnv]) tags.push({ label: ivEnvMap[pick.ivEnv].txt, tone: ivEnvMap[pick.ivEnv].tone });
  if (isExpiry) tags.push({ label: '⚡ EXPIRY DAY', tone: 'amber' });
  if (isOpening) tags.push({ label: '⏰ OPENING HOUR +5 conf', tone: 'green' });
  (pick.signals||[]).forEach(s => tags.push({ label: s.l, tone: 'green' }));

  return (
    <AccentCard dir={dir}>
      <StatusBadges pick={pick} />
      {pick._fallback && (
        <Banner tone="amber" icon="⚠" title="Below filter threshold" detail={
          pick.aiBlock
            ? `AI model vetoed this pick — its win-probability estimate is ${pick.mlProbability}% (well below its learned threshold), despite the ${pick.confidence}% rule-based score. Not related to your Settings thresholds.`
            : "Showing as fallback — lower ⚙ Settings thresholds for normal picks"
        } />
      )}
      {alreadyOpen && (
        <Banner tone="blue" icon="🎯" title="Already have an open position" detail={`You have an existing open signal for ${pick.und} — check your Log before adding another.`} />
      )}
      <CardHeader
        rank={null}
        symbol={`${pick.und} ${pick.strike} ${pick.type}`}
        sector={pick.type==='CE'?'📈 Call':'📉 Put'}
        name={`Lot ${pick.lot} · Spot ₹${fmt(pick.spot,0)} · Exp ${pick.expiry}`}
        ltp={fmt(pick.entry||0)}
        chgPct={null}
        rec={pick.action}
        dir={dir}
      />
      <MtfTags mtf={pick.mtf} spreadPct={pick.spreadPct} />

      <KpiStrip items={[
        { label: 'CONF', value: `${pick.confidence}%`, color: pick.confidence >= minConf ? '#16a34a' : pick.confidence >= minConf - 15 ? '#d97706' : '#dc2626', sub: `min ${minConf}%` },
        typeof pick.mlProbability === 'number' ? { label: 'AI WIN', value: `${pick.mlProbability}%`, color: pick.mlProbability >= 60 ? '#16a34a' : pick.mlProbability >= 50 ? '#d97706' : '#dc2626', sub: 'model' } : null,
        { label: 'R:R', value: `${pick.rr || 0}:1`, color: (pick.rr || 0) >= 2 ? '#16a34a' : (pick.rr || 0) >= 1.5 ? '#d97706' : '#dc2626' },
        { label: 'EXPIRY', value: dte == null ? '—' : dte === 0 ? 'TODAY' : `${dte}d`, color: dte != null && dte <= 1 ? '#dc2626' : dte != null && dte <= 3 ? '#d97706' : '#0f172a', sub: pick.expiry },
      ]} />

      <LevelsStrip
        entry={fmt(pick.entry||0)}
        sl={fmt(pick.sl||0)}
        target={fmt(pick.tgt||0)}
        entrySub="LTP"
        slSub={`${slMove > 0 ? '+' : ''}${slMove.toFixed(1)}%`}
        tgtSub={`${tgtMove > 0 ? '+' : ''}${tgtMove.toFixed(1)}% · R:R ${(pick.rr||0).toFixed?pick.rr.toFixed(1):pick.rr}`}
      />
      {pick.slTgtMethod && <div style={{fontSize:10,color:'#94a3b8',marginTop:-4,marginBottom:9}}>📐 {pick.slTgtMethod}</div>}

      <CompactBody>
      {/* Capital required */}
      <div style={{background:'#f8fafc',border:'1px solid #e2e8f0',borderRadius:9,padding:'8px 10px',marginBottom:9,display:'flex',justifyContent:'space-between',alignItems:'center'}}>
        <div>
          <div style={{fontSize:10,color:'#64748b',marginBottom:2}}>CAPITAL REQUIRED</div>
          <div style={{fontSize:15,fontWeight:800,color:'#0f172a'}}>₹{fmt(pick.amtRequired||0,0)}</div>
          <div style={{fontSize:10,color:'#64748b'}}>{pick.lot} qty × ₹{fmt(pick.entry)} premium</div>
        </div>
        <div style={{textAlign:'right'}}>
          <div style={{fontSize:10,color:'#64748b',marginBottom:2}}>MAX PROFIT / LOSS</div>
          <div style={{fontSize:12.5,fontWeight:700,color:'#16a34a'}}>+₹{fmt(pick.maxProfit||0,0)}</div>
          <div style={{fontSize:10,color:'#dc2626'}}>−₹{fmt(Math.abs(pick.maxLoss||0),0)}</div>
        </div>
      </div>


      <SignalTags tags={tags} />

      <ProgressStat label="Confidence" pct={pick.confidence||0} color={pick.confidence>=minConf?'#16a34a':pick.confidence>=minConf-15?'#d97706':'#dc2626'} valueLabel={`${pick.confidence}%`} />
      <ConfidenceBreakdown pick={pick} kind="option" />

      {/* Greeks */}
      <details className="fold"><summary>Greeks and open interest</summary>
      <MetricGrid cols={4}>
        <MetricMini label="DELTA Δ" value={(pick.delta||0).toFixed(2)} color={dc} />
        <MetricMini label="IV %" value={(pick.iv||0).toFixed(1)} color={ivc} sub={ivCheap?'💡 Cheap':ivRich?'🔥 Rich':null} />
        <MetricMini label="THETA Θ" value={(pick.theta||0).toFixed(2)} color="#dc2626" />
        <MetricMini label="OI CHG" value={`${(pick.oiChg||0).toFixed(0)}%`} color={(pick.oiChg||0)>=0?'#16a34a':'#dc2626'} />
      </MetricGrid>
      <MetricGrid cols={2}>
        <MetricMini label="Open Interest" value={(pick.oi||0).toLocaleString('en-IN')} color="#374151" sub={(pick.oiChg||0)>10?'Buildup':(pick.oiChg||0)<-10?'Unwinding':'Stable'} />
        <MetricMini label="Signal Score" value={`${pick.score||0}/9`} color="#d97706" sub={`${(pick.signals||[]).length} triggers`} />
      </MetricGrid>

      </details>

      {/* Position sizing */}
      {tooBig && (
        <div style={{background:'#fef2f2',border:'1px solid #fecaca',borderRadius:9,padding:'8px 10px',marginBottom:9}}>
          <div style={{fontSize:10,color:'#b91c1c',fontWeight:700,marginBottom:3}}>POSITION SIZING</div>
          <div style={{fontSize:12,fontWeight:800,color:'#b91c1c'}}>Skip: 1 lot risks {'\u20B9'}{fmt(lossPerLot,0)}</div>
          <div style={{fontSize:10,color:'#64748b',marginTop:2}}>Your limit is {'\u20B9'}{fmt(maxRisk,0)} per trade ({riskPct2}% of {'\u20B9'}{(portSz/100000).toFixed(1)}L). Take it only if you accept the bigger loss.</div>
        </div>
      )}
      {recLots > 0 && (
        <details className="fold" open><summary>Position sizing</summary>
        <div style={{background:sizeBg,border:'1px solid #e2e8f0',borderRadius:9,padding:'8px 10px',marginBottom:9}}>
          <div style={{fontSize:10,color:'#64748b',fontWeight:700,marginBottom:4}}>💰 POSITION SIZING (₹{(portSz/100000).toFixed(1)}L · {riskPct2}% risk = ₹{fmt(maxRisk,0)} max)</div>
          <div style={{display:'flex',justifyContent:'space-between',alignItems:'center'}}>
            <div><span style={{fontSize:17,fontWeight:800,color:sizeColor}}>{recLots} lot{recLots>1?'s':''}</span><span style={{fontSize:10,color:'#64748b',marginLeft:6}}>recommended</span></div>
            <div style={{textAlign:'right',fontSize:10,color:'#64748b'}}>Capital: ₹{fmt(recCapital,0)}<br/>Max loss: ₹{fmt(recLots*lossPerLot,0)}</div>
          </div>
          {recLots>3&&<div style={{fontSize:10,color:'#64748b',marginTop:3}}>⚠ Consider max {Math.min(recLots,3)} lots to diversify</div>}
        </div>
        </details>
      )}

      {/* Payoff calculator */}
      {spot_ > 0 && (pick.entry||0) > 0 && (
        <details className="fold"><summary>Payoff calculator</summary>
        <div style={{background:'#f8fafc',border:'1px solid #e2e8f0',borderRadius:9,padding:'8px 10px',marginBottom:9}}>
          <div style={{fontSize:10,color:'#64748b',fontWeight:700,marginBottom:6}}>📊 PAYOFF CALCULATOR (delta approx)</div>
          {scenarios.map(s=>(
            <div key={s.pct} style={{display:'flex',justifyContent:'space-between',padding:'3px 6px',borderRadius:5,background:s.pnl>0?'#f0fdf4':s.pnl<0?'#fef2f2':'#f8fafc'}}>
              <span style={{fontSize:10,color:'#374151',fontWeight:600}}>{s.pct>0?'+':''}{s.pct}% (₹{fmt(spot_*(1+s.pct/100),0)})</span>
              <span style={{fontSize:10,fontWeight:700,color:s.pnl>0?'#16a34a':s.pnl<0?'#dc2626':'#64748b'}}>₹{fmt(s.newPrem)} {s.pnlPct!=='0'?`(${s.pnlPct>0?'+':''}${s.pnlPct}%)`:''}</span>
            </div>
          ))}
          <div style={{display:'flex',gap:6,marginTop:6,paddingTop:6,borderTop:'1px solid #e2e8f0'}}>
            <div style={{flex:1,textAlign:'center'}}>
              <div style={{fontSize:10,color:'#64748b'}}>BREAK-EVEN</div>
              <div style={{fontSize:10,fontWeight:700,color:'#374151'}}>₹{fmt(beSpot,0)}</div>
              <div style={{fontSize:10,color:parseFloat(bePct)>0?'#dc2626':'#16a34a'}}>{parseFloat(bePct)>0?'+':''}{bePct}% move needed</div>
            </div>
            <div style={{flex:1,textAlign:'center'}}>
              <div style={{fontSize:10,color:'#64748b'}}>THETA DECAY</div>
              <div style={{fontSize:10,color:'#64748b'}}>1d: <b>₹{Math.max(0,(pick.entry||0)-theta_).toFixed(2)}</b> · 3d: <b>₹{Math.max(0,(pick.entry||0)-theta_*3).toFixed(2)}</b></div>
              <div style={{fontSize:10,color:'#dc2626'}}>-₹{theta_.toFixed(2)}/day</div>
            </div>
          </div>
        </div>
        </details>
      )}

      <FooterNote>
        {pick.type==='CE'?'📈 Call':'📉 Put'} on {pick.und} · Strike {pick.strike}. Capital ₹{fmt(pick.amtRequired||0,0)} for {pick.lot} qty. Max profit ₹{fmt(pick.maxProfit||0,0)} if target hit.
      </FooterNote>
      </CompactBody>
    </AccentCard>
  );
}


// Survive page switches: IV/PCR trend caches live at module level.
const prevAvgIVCache = { current: {} }, prevPCRCache = { current: {} };

export default function OptionsPane() {
  const isDesktop = useIsDesktop();
  const {
    token, cfg, marketStatus, lg, onTokenExpired, updateBadge, fiiInterp, fiiData, gh, adaptWeights, mlModels, confCalibration,
    activeTab, setScanning, setStatusDot, setStatusTxt, stocks, vixHistorySeries,
  } = useApp();
  const accessToken = resolveAccessToken(token);
  // Scan state lives in optionsStore (not component state) so the scan keeps
  // running and keeps its results when the user opens another page.
  const { loading, error, groups, vix, progress, updTime, scanId: optionsScanId, marketCtxMap, lastScanAt, startedAt, hits } = useScanStore(optionsStore);
  const [filter, setFilter]     = useState('all');
  const [sortBy, setSortBy]     = useState('default');
  const setVix = (v) => optionsStore.set({ vix: v });
  const setUpdTime = (v) => optionsStore.set({ updTime: v });
  const setProgress = (v) => optionsStore.set({ progress: v });
  const setMarketCtxMap = (v) => optionsStore.set({ marketCtxMap: v });
  // Index spot cards (Nifty/BankNifty/Sensex/FinNifty) were removed below —
  // the global Ticker header now covers that. VIX still needs its own live
  // feed here since Ticker doesn't show it, but the 4 index keys no longer
  // have any consumer in this file, so dropping them from the subscription
  // reduces WS/API load on this page instead of just hiding the display.
  const liveKeys = useMemo(() => [VIX_KEY], []);

  const { lastPrices: liveIndexPrices } = useMarketFeed(
    accessToken, liveKeys, liveKeys.length > 0, { pollFallback: true }
  );
  const optionLiveKeys = useMemo(() => {
    if (loading) return []; // don't re-subscribe on every streamed group; subscribe once the scan ends
    const keys = [];
    for (const g of groups) {
      for (const p of g.picks || []) if (p.instrKey) keys.push(p.instrKey);
      for (const row of g.chain || []) {
        const callKey = getOptionKey(row.call_options);
        const putKey = getOptionKey(row.put_options);
        if (callKey) keys.push(callKey);
        if (putKey) keys.push(putKey);
      }
    }
    return [...new Set(keys)].slice(0, 1200);
  }, [groups, loading]);
  const { lastPrices: liveOptionPrices } = useMarketFeed(
    accessToken, optionLiveKeys, optionLiveKeys.length > 0, { pollFallback: false, mode: 'full' }
  );
  const liveGroups = useMemo(() => groups.map((g) => {
    const picks = g.picks.map((p) => (hits[pickId(p)] ? { ...p, _hit: hits[pickId(p)] } : p));
    if (!g.chain?.length || Object.keys(liveOptionPrices).length === 0) return { ...g, picks };
    const chain = withLiveOI(g.chain, liveOptionPrices);
    return { ...g, picks, chain, ...calcStructure(chain) };
  }), [groups, liveOptionPrices, hits]);

  // Watch live premiums: flag a signal once it reaches its stop-loss or target.
  const levelItems = useMemo(() => groups.flatMap((g) => g.picks.map((p) => ({
    id: pickId(p), price: liveOptionPrices[p.instrKey]?.ltp, ref: p.entry, sl: p.sl, target: p.tgt,
  }))).filter((it) => it.price > 0), [groups, liveOptionPrices]);
  useLevelHits(optionsStore, levelItems, !loading);

  useEffect(() => { if (accessToken && marketStatus.open) loadOptions(false); }, [accessToken, marketStatus.open]); // eslint-disable-line
  useEffect(() => {
    const onScan = () => {
      if (activeTab === 'options') loadOptions(true);
    };
    document.addEventListener('scanner:scan', onScan);
    return () => document.removeEventListener('scanner:scan', onScan);
  }, [activeTab, accessToken]); // eslint-disable-line
  useEffect(() => {
    const liveVix = liveIndexPrices[VIX_KEY]?.ltp;
    if (liveVix > 0) setVix(liveVix);
    if (Object.keys(liveIndexPrices).length > 0) {
      setUpdTime('Live: ' + getIST());
    }
  }, [liveIndexPrices]);

  // ── OPTIONS SCAN — thin wrapper around services/optionScan.runOptionsScan ──
  async function loadOptions(force = true) {
    if (optionsStore.running) return;                       // already scanning (even if started from another page)
    if (!force && isFresh(optionsStore.get().lastScanAt)) return; // auto-open: reuse recent results
    optionsStore.running = true;
    setScanning(true); setStatusDot('scan'); setStatusTxt('Scanning options...');
    const prevSeen = optionsStore.get().seenKeys; // picks of the previous scan → NEW badge
    optionsStore.set({ loading: true, error: '', groups: [], updTime: '', hits: {}, startedAt: Date.now() });
    try {
      const ctx = { accessToken, cfg, stocks, fiiData, adaptWeights, mlModels, confCalibration, gh, onTokenExpired, lg, vixHistorySeries };
      const caches = { prevAvgIVCache, prevPCRCache };
      const callbacks = {
        setProgress, setMarketCtxMap, setVix,
        // Show each index / stock as soon as it is analysed.
        onGroup: (g) => optionsStore.set((st) => ({ groups: [...st.groups, { ...g, picks: markNew(g.picks, prevSeen, pickId) }] })),
      };
      const { groups: nextGroups, scanId, withTrend } = await runOptionsScan(ctx, caches, callbacks);
      const markedGroups = nextGroups.map((g) => ({ ...g, picks: markNew(g.picks, prevSeen, pickId) }));
      optionsStore.set({
        scanId, groups: markedGroups, updTime: 'Updated: ' + getIST(), lastScanAt: Date.now(),
        seenKeys: new Set(markedGroups.flatMap((g) => g.picks.map(pickId))),
      });
      // Notify only for signals that were not in the previous scan.
      const fresh = markedGroups.flatMap((g) => g.picks).filter((p) => p._isNew && p.action !== 'WATCH').sort((a, b) => (b.confidence || 0) - (a.confidence || 0));
      if (fresh.length) {
        const top = fresh.slice(0, 3).map((p) => `${p.und} ${p.strike} ${p.type} ${p.action} (${p.confidence}%)`).join(' · ');
        sendNotification(`🆕 ${fresh.length} new F&O signal${fresh.length > 1 ? 's' : ''}`, top, 'opt_new_' + scanId);
      }
      updateBadge('options', withTrend > 0 ? withTrend + ' signals' : '—');
      setStatusDot('live'); setStatusTxt('Live');
    } catch (e) {
      optionsStore.set({ error: e.message }); setStatusDot('err'); setStatusTxt('Error'); lg('Options error: ' + e.message, 'e');
    } finally { optionsStore.set({ loading: false }); setScanning(false); optionsStore.running = false; }
  }

  // Per-index / per-stock ticks inside the progress card.
  const stepNo = +(progress.match(/Step\s+(\d+)/i)?.[1] || 0);
  const doneCounts = new Map(groups.map((g) => [g.name, g.picks.length]));
  const stockDone = groups.filter((g) => g.type === 'stock');
  const scanItems = [
    ...INDEX_NAMES.map((n) => ({ label: n, count: doneCounts.get(n), state: doneCounts.has(n) || stepNo >= 3 ? 'done' : 'todo' })),
    ...stockDone.slice(-10).map((g) => ({ label: g.name, count: g.picks.length, state: 'done' })),
    ...(stockDone.length > 10 ? [{ label: `+${stockDone.length - 10} more`, count: null, state: 'todo' }] : []),
  ];

  const { txt: vixTxt } = interpVIX(vix);
  // Tab scoping (index/action/trend) — shared by the strict pass below AND
  // the fallback, so every tab gets the SAME fallback behavior instead of
  // only 'all' having one. Previously a tab like Sensex/BankNifty/FinNifty
  // would go completely blank if nothing for that index cleared the
  // confidence gate, while All kept showing whatever won the global top-8 —
  // that inconsistency (All shows something, other tabs show nothing) was
  // the actual bug, not the tab routing itself.
  function matchesTab(p, g) {
    if (filter === 'nifty')     return g.name === 'NIFTY';
    if (filter === 'banknifty') return g.name === 'BANKNIFTY';
    if (filter === 'sensex')    return g.name === 'SENSEX';
    if (filter === 'finnifty')  return g.name === 'FINNIFTY';
    if (filter === 'stocks')    return g.type === 'stock';
    if (filter === 'buy')       return p.action === 'BUY';
    if (filter === 'sell')      return p.action === 'SELL';
    if (filter === 'aligned')   return p.trendAligned;
    if (filter === 'counter')   return !p.trendAligned;
    return true; // 'all'
  }

  const sortPicks = (arr) => (sortBy === 'default' ? arr : [...arr].sort(SORT_FN[sortBy]));
  const filtered = useMemo(() => liveGroups.map(g => ({
    ...g,
    picks: sortPicks(g.picks.filter(p => {
      // Always re-apply capital + confidence from current cfg (reactive to settings changes).
      // Must match the SAME effective threshold used at scan/log time (scoreAndFilterPicks in
      // optionScan.js), i.e. the ML model threshold takes precedence over cfg when set — otherwise
      // a pick that passed the scan filter (and got logged to GitHub / shown on Log page) gets
      // silently dropped here and never renders on this page.
      // Same fixes as scoreAndFilterPicks in optionScan.js: minConfidence
      // uses Math.min against Settings (learned threshold can only loosen,
      // preventing the lockout bug), maxCapital uses Math.min the OTHER
      // way — capital is a hard budget ceiling, so a learned threshold may
      // only tighten it, never loosen it past what Settings says.
      const effMinConf = Math.min(mlModels?.thresholds?.option?.minConfidence ?? 999, cfg.minOptConf || 65);
      const learnedCap = mlModels?.thresholds?.option?.maxCapital;
      const effCapLimit = Math.min(learnedCap > 0 ? learnedCap : Infinity, cfg.maxOptCapital > 0 ? cfg.maxOptCapital : Infinity);
      if (Number.isFinite(effCapLimit) && p.amtRequired > effCapLimit) return false;
      if (p.confidence < effMinConf) return false;
      return matchesTab(p, g);
    })),
  })).filter(g => g.picks.length > 0), [liveGroups, filter, sortBy, cfg.maxOptCapital, cfg.minOptConf, mlModels]);

  // Safety net: if the confidence/capital gate empties every group for the
  // CURRENT tab (e.g. a learned threshold overshoots on a small/noisy
  // sample), fall back to the top picks by confidence scoped to that same
  // tab — instead of only doing this for 'all' and leaving every other tab
  // silently blank.
  const displayGroups = useMemo(() => {
    if (filtered.length > 0) return filtered;
    const scopedRaw = liveGroups.flatMap(g => g.picks.filter(p => matchesTab(p, g)).map(p => ({ ...p, _group: g })));
    if (!scopedRaw.length) return [];
    const top = scopedRaw.sort((a, b) => b.confidence - a.confidence).slice(0, 8);
    const byGroup = new Map();
    for (const p of top) {
      const key = p._group.name;
      if (!byGroup.has(key)) byGroup.set(key, { ...p._group, picks: [] });
      byGroup.get(key).picks.push({ ...p, _fallback: true });
    }
    return [...byGroup.values()];
  }, [filtered, liveGroups, filter]);

  return (
    <div>
      <RiskBanner />
      {!marketStatus.open && <MarketClosedBanner msg={marketStatus.msg || '🔔 NSE Market Closed'} />}
      {error && <ErrorBanner title="⚠ Options Error" message={error} onRetry={() => loadOptions(true)} />}
      {loading && (
        <ScanProgress title="Scanning F&O options" startedAt={startedAt} items={scanItems} message={progress} accent="#f59e0b" accentDark="#b45309"
          steps={{ 3: ['Market', 'Indices', 'Signals'], 4: ['Market', 'Indices', 'F&O stocks', 'Signals'] }}
          weights={{ 3: [0.15, 0.55, 0.30], 4: [0.10, 0.30, 0.50, 0.10] }}
          subRules={[
            { re: /expiry \d+\/\d+/i, ignore: true },               // step 2: expiry counter is not index progress
            { re: /Ranking F&O universe/i, from: 0, to: 0.12 },      // step 3, first slice: ranking batches
            { re: /options (?:done )?\(\d+\/\d+\)/i, from: 0.12, to: 1 },     // step 3, rest: scanning each stock
          ]}
          hint="5-min intraday · EMA 9/21 · Composite Score · PCR trend · IV trend · Max Pain · OI Walls · Smart SL/Target" />
      )}
      {(!loading || groups.length > 0) && (
        <div>
          {updTime && <LastUpdated time={updTime} />}
          {!loading && <StaleBadge ts={lastScanAt} marketOpen={marketStatus.open} />}

          <div className="stats-g" style={{ display:'none' }}>
            {groups.map(g => (
              <StatCard key={g.name} label={g.name} value={`₹${fmt(g.spot)}`} sub={fmtC(g.spotChg)} valClass={g.spotChg >= 0 ? 'up' : 'dn'} />
            ))}
            {vix > 0 && <StatCard label="INDIA VIX" value={vix.toFixed(2)} sub={vixTxt} valClass={vix < 16 ? 'up' : vix > 22 ? 'dn' : 'am'} />}
          </div>

          {/* Max Pain + OI Walls */}
          {groups.filter(g => g.maxPain < 0).map(g => (
            <div key={g.name+'-mp'} style={{ background:'#fff', border:'1px solid #e2e8f0', borderRadius:8, padding:'8px 12px', marginBottom:8, display:'flex', gap:16, flexWrap:'wrap', fontSize:10, alignItems:'center' }}>
              <span style={{ fontWeight:700 }}>{g.name}</span>
              <span>🎯 Max Pain: <b style={{ color:'#7c3aed' }}>₹{fmt(g.maxPain)}</b></span>
              {g.oiWalls?.callWall > 0 && <span>📉 Call Wall: <b style={{ color:'#dc2626' }}>₹{fmt(g.oiWalls.callWall)}</b></span>}
              {g.oiWalls?.putWall  > 0 && <span>📈 Put Wall: <b style={{ color:'#16a34a' }}>₹{fmt(g.oiWalls.putWall)}</b></span>}
              <span style={{ color:'#64748b' }}>PCR: {g.pcr?.toFixed(2)} {g.pcrTrend > 0 ? '↑' : g.pcrTrend < 0 ? '↓' : '—'}</span>
              {g.ivTrend !== 0 && <span style={{ color: g.ivTrend > 0 ? '#dc2626' : '#16a34a' }}>IV Trend: {g.ivTrend > 0 ? '+' : ''}{g.ivTrend}</span>}
            </div>
          ))}

          {/* Filters */}
          <div style={{ display:'flex', gap:6, marginBottom:12, overflowX:'auto', paddingBottom:4 }}>
            {OPT_FILTERS.map(f => (
              <button key={f.id} onClick={() => setFilter(f.id)} style={{
                whiteSpace:'nowrap', padding:'6px 12px', borderRadius:20,
                border: filter===f.id ? 'none' : '1px solid #e2e8f0',
                fontSize:11, fontWeight:700, cursor:'pointer',
                background: filter===f.id ? '#16a34a' : '#fff',
                color:      filter===f.id ? '#fff' : '#374151',
              }}>{f.label}</button>
            ))}
          </div>

          <SortBar value={sortBy} onChange={setSortBy} options={OPT_SORTS} />

          {displayGroups.length === 0
            ? <EmptyState>{marketStatus.open ? '🔄 No signals meet confidence ≥' + cfg.minOptConf + '% · Try lowering in ⚙ Settings' : '📅 NSE Market Closed · Mon–Fri 9:15–15:30 IST'}</EmptyState>
            : <>
              {filtered.length === 0 && (
                <div style={{ background: '#fffbeb', border: '1px solid #fde68a', borderRadius: 8, padding: '8px 12px', marginBottom: 10, fontSize: 10, color: '#92400e', fontWeight: 700 }}>
                  ⚠ 0 picks met the confidence threshold — showing top picks by confidence instead. Try lowering Min Confidence in ⚙ Settings.
                </div>
              )}
              {displayGroups.map(g => (
              <div key={g.name}>
                <div className="opt-group-hdr">{g.fullName||g.name}{g.type==='stock'?' 📊':''} — ₹{fmt(g.spot)} ({fmtC(g.spotChg)}) · Exp: {g.expiries?.length > 1 ? `${g.expiries.length} expiries (${g.expiries[0]} → ${g.expiries[g.expiries.length-1]})` : g.expiry} · {g.picks.filter(p=>p.trendAligned).length} with-trend · {g.picks.length} total</div>
                {isDesktop ? (
                  <OptionsTable picks={g.picks} cfg={cfg}
                    keyOf={(p,i)=>`${g._scanId||optionsScanId}-${p.und}-${p.strike}-${p.type}-${p.expiry}-${p._scanIndex??i}`}
                    renderCard={p=><OptionCard pick={p} cfg={cfg} />} />
                ) : (<>
                {/* With-trend first */}
                {g.picks.filter(p=>p.trendAligned).length > 0 && (
                  <div style={{ background:'#f0fdf4', border:'1px solid #bbf7d0', borderRadius:6, padding:'6px 10px', marginBottom:8, fontSize:10, fontWeight:700, color:'#15803d' }}>
                    ✅ {g.picks.filter(p=>p.trendAligned).length} WITH-TREND signals
                  </div>
                )}
                <div className="cards-g" style={{ marginBottom:8 }}>
                  {g.picks.filter(p=>p.trendAligned).map((p,i) => <OptionCard key={`${g._scanId||optionsScanId}-${p.und}-${p.strike}-${p.type}-${p.expiry}-${p._scanIndex??i}`} pick={p} cfg={cfg} />)}
                </div>
                {/* Counter-trend */}
                {g.picks.filter(p=>!p.trendAligned).length > 0 && (
                  <>
                    <div style={{ background:'#fffbeb', border:'1px solid #fde68a', borderRadius:6, padding:'6px 10px', marginBottom:8, fontSize:10, fontWeight:700, color:'#92400e' }}>
                      ⚠ {g.picks.filter(p=>!p.trendAligned).length} COUNTER-TREND — against market direction
                    </div>
                    <div className="cards-g" style={{ marginBottom:16 }}>
                      {g.picks.filter(p=>!p.trendAligned).map((p,i) => <OptionCard key={`${g._scanId||optionsScanId}-${p.und}-${p.strike}-${p.type}-${p.expiry}-${p._scanIndex??i}`} pick={p} cfg={cfg} />)}
                    </div>
                  </>
                )}
                </>)}
              </div>
            ))}
            </>
          }
          <div className="disc">⚠ SL/Target: IV+DTE+Delta model · Confidence: EMA 9/21 cross + VWAP + Momentum + PCR trend + IV trend + Zone + OI build · Not SEBI advice · Always DYODD.</div>
        </div>
      )}
    </div>
  );
}