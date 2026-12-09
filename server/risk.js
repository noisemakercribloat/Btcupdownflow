// Risk governor: it never picks a direction, it only decides whether a prediction may be shown as ENTER.
// Thresholds are untuned priors in one place (CFG); tune them from backtests/the ledger, not to make the page look busy.
export const CFG={staleMs:15000,minSecLeft:20,minEdgeProb:.60,minEdge:.05,spreadCaution:.05,spreadReject:.10,minDepthUsd:150,conflictLean:.08};
const clamp=(x,a=0,b=1)=>Math.max(a,Math.min(b,x));
export function evaluate({fused,pRaw,calibrated,ref,secLeft,dataAgeMs,marketUp,spread,depth,regime,both,feedOk=true,cfg=CFG}){
  const reject=[],caution=[],info=[];
  if(!feedOk||dataAgeMs==null||dataAgeMs>cfg.staleMs)reject.push('DATA_STALE');
  if(ref==null)reject.push('NO_REFERENCE');
  if(fused==null)reject.push('NO_PREDICTION');
  if(secLeft!=null&&secLeft<cfg.minSecLeft)reject.push('TOO_CLOSE_TO_EXPIRY');
  const p=fused?.pUp,m=p==null?null:Math.max(p,1-p);
  if(m!=null&&m<cfg.minEdgeProb)reject.push('LOW_PROBABILITY');
  if(marketUp!=null&&p!=null){
    const edge=p-marketUp;
    if(Math.abs(edge)<cfg.minEdge)reject.push('NO_EDGE');
    else if(Math.sign(edge)!==Math.sign(p-.5))reject.push('MARKET_DISAGREES');
  }
  if(spread!=null){if(spread>cfg.spreadReject)reject.push('WIDE_SPREAD');else if(spread>cfg.spreadCaution)caution.push('WIDE_SPREAD')}
  if(depth!=null&&depth<cfg.minDepthUsd)reject.push('LOW_LIQUIDITY');
  if(fused?.conflict)caution.push('ENGINE_CONFLICT');
  if(!calibrated)info.push('UNCALIBRATED');       // not enough settled history yet: confidence is capped, not rejected
  info.push('PROXY_REFERENCE');                    // reference is Binance, not the Chainlink 60s TWAP
  // Confidence in [0,1]: distance from 50/50, scaled down for disagreement, stale-ish data and missing calibration.
  let conf=m==null?0:clamp((m-.5)/.25);
  if(fused?.agreement!=null)conf*=.6+.4*fused.agreement;
  if(fused?.conflict)conf*=.8;
  if(!calibrated)conf*=.85;
  if(reject.length)conf*=.5;
  // Risk level from regime, double-liquidation chance, conflicts, spread.
  let pts=0;
  if(regime==='high-vol')pts++;
  if(both!=null)pts+=both>=.35?2:both>=.2?1:0;
  pts+=caution.length;if(reject.includes('DATA_STALE'))pts+=3;if(reject.includes('LOW_LIQUIDITY')||reject.includes('WIDE_SPREAD'))pts++;
  const riskLevel=pts>=3?'High':pts>=1?'Moderate':'Low';
  const state=reject.length?'NO_SIGNAL':caution.length?'CAUTION':'FAVORABLE';
  return{approved:state==='FAVORABLE',state,reasons:[...reject,...caution],info,confidence:+conf.toFixed(3),riskLevel};
}
