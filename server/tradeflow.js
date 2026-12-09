// Executed buying/selling pressure from Binance aggregate trades (REST poll, rolling buffer, deduped by trade id).
// Aggressive buy = taker bought (buyer is NOT the maker). Displayed liquidity can vanish; executed trades can't.
import {jget} from './data.js';
export const flow={t:0,err:null,trades:new Map()}; // id -> {t,q,buy}
const KEEP_MS=130e3;
export async function refreshFlow(now=Date.now()){
  try{
    const a=await jget('/api/v3/aggTrades?symbol=BTCUSDT&limit=1000');
    for(const x of a)flow.trades.set(x.a,{t:x.T,q:+x.q,buy:!x.m});
    for(const [id,x] of flow.trades)if(x.t<now-KEEP_MS)flow.trades.delete(id);
    flow.t=now;flow.err=null;
  }catch(e){flow.err=e.message}
}
const clamp=(x,a=-1,b=1)=>Math.max(a,Math.min(b,x));
// Metrics over the last 10/30/60s. `coverageSec` says how much history the buffer really holds (cold start).
export function metrics(now=Date.now(),trades=flow.trades){
  const all=[...trades.values()];if(!all.length)return null;
  const oldest=Math.min(...all.map(x=>x.t)),coverageSec=(now-oldest)/1000;
  const win=s=>{
    const r=all.filter(x=>x.t>now-s*1000),buy=r.filter(x=>x.buy).reduce((t,x)=>t+x.q,0),sell=r.reduce((t,x)=>t+x.q,0)-buy,v=buy+sell;
    return{buy,sell,vol:v,cvd:buy-sell,abr:v?buy/v:.5,n:r.length,avgSize:r.length?v/r.length:0,large:r.filter(x=>x.q>=1).length,covered:coverageSec>=s*.9};
  };
  const w10=win(10),w30=win(30),w60=win(60);
  const prev30=all.filter(x=>x.t>now-60e3&&x.t<=now-30e3).reduce((t,x)=>t+x.q,0);
  const volAccel=prev30>0?(w30.vol-prev30)/prev30:null; // (V_now - V_prev)/V_prev
  // Score in [-1,1]: + = aggressive buyers dominate. Uses only windows the buffer actually covers.
  const parts=[[w30,.4],[w60,.6]].filter(([w])=>w.covered&&w.n>=20);
  const score=parts.length?clamp(parts.reduce((t,[w,k])=>t+k*2*(w.abr-.5),0)/parts.reduce((t,[,k])=>t+k,0)*2):null;
  return{w10,w30,w60,volAccel,score,coverageSec,tradesPerSec:w30.n/30};
}
