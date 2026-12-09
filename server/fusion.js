// Fusion: independent engines each give P(UP); combined in logit space with fixed prior weights
// P = sigmoid( sum_i w_i * logit(P_i) ). Unavailable engines are dropped (never treated as neutral evidence).
// Weights are untuned priors - fit them from the ledger once enough settled contracts exist.
import {Phi} from './model.js';
const logit=p=>Math.log(p/(1-p)),sig=x=>1/(1+Math.exp(-x)),clamp=(x,a=-1,b=1)=>Math.max(a,Math.min(b,x));
export const WEIGHTS={price:1,flow:.45,sentiment:.2};
export const MODEL_VERSION='fusion-v1';
const pc=p=>clamp(p,.02,.98);

// Price engine: pure distance-vs-volatility probability (no flow tilt, so flow isn't counted twice).
export const priceEngine=base=>base?.z==null?null:pc(Phi(base.z));
// Flow engine: executed trades (aggressive buy ratio) + order-book imbalance + candle volume delta. Deliberately weak alone.
export function flowEngine(I,tf){
  const parts=[[.5*I.obi,1],[.5*clamp(I.volDelta*3),1]];
  const s=tf?.score;
  const sc=s!=null?clamp(.5*s+.25*I.obi+.25*clamp(I.volDelta*3)):clamp(.5*I.obi+.5*clamp(I.volDelta*3));
  return{p:pc(sig(1.1*sc)),score:sc,usedTrades:s!=null};
}
// Sentiment engine: only when the learned/baseline forecast is at least "moderate".
export const sentimentEngine=fc=>!fc||fc.strength==='weak'?null:pc(sig(.9*fc.f));

export function fuse({price,flow,sentiment,timeFrac=1}){
  const E={price,flow,sentiment},w={price:WEIGHTS.price,flow:WEIGHTS.flow*Math.max(.25,timeFrac),sentiment:WEIGHTS.sentiment*Math.max(.25,timeFrac)};
  const used=Object.keys(E).filter(k=>E[k]!=null);
  if(!used.length||E.price==null)return{pUp:null,engines:E,used,weights:w,agreement:null,conflict:false};
  const z=used.reduce((t,k)=>t+w[k]*logit(E[k]),0),pUp=pc(sig(z));
  const dirs=used.filter(k=>Math.abs(E[k]-.5)>.05).map(k=>Math.sign(E[k]-.5)),vs=dirs.filter(d=>d===Math.sign(pUp-.5)).length;
  // Conflict: any engine with a clear lean (>8 pts) opposing the fused direction.
  const conflict=used.some(k=>Math.abs(E[k]-.5)>.08&&Math.sign(E[k]-.5)!==Math.sign(pUp-.5));
  return{pUp,engines:E,used,weights:w,agreement:dirs.length?vs/dirs.length:1,conflict};
}
