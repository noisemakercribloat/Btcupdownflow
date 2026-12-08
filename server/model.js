// Baseline probability model. Primary signal: distance from reference vs expected move over time left.
// Flow/momentum only tilt the logit slightly (weights are untuned priors; tune from the ledger, not by feel).
export const Phi=x=>{const t=1/(1+.2316419*Math.abs(x)),d=.3989423*Math.exp(-x*x/2),p=d*t*(.3193815+t*(-.3565638+t*(1.781478+t*(-1.821256+t*1.330274))));return x>0?1-p:p};
const logit=p=>Math.log(p/(1-p)),sig=x=>1/(1+Math.exp(-x)),clamp=(x,a=-1,b=1)=>Math.max(a,Math.min(b,x));
const rms=a=>Math.sqrt(a.reduce((s,v)=>s+v*v,0)/Math.max(1,a.length));
export function ema(a,n){const k=2/(n+1);let e=a[0];return a.map(v=>e=v*k+e*(1-k))}
export function rsi(c,n=14){let g=0,l=0;for(let i=c.length-n;i<c.length;i++){const d=c[i]-c[i-1];d>0?g+=d:l-=d}return l===0?100:100-100/(1+g/l)}
export function macdHist(c){const m=ema(c,12).map((v,i)=>v-ema(c,26)[i]),s=ema(m,9);return m.at(-1)-s.at(-1)}

export function indicators(feed){
  const K=feed.k,c=K.map(x=>x.c),px=feed.px??c.at(-1),r=c.slice(1).map((v,i)=>Math.log(v/c[i]));
  const sigma=.6*rms(r.slice(-30))+.4*rms(r.slice(-120)); // per-minute log-vol, blended short/long
  const last=K.slice(-30),vwap=last.reduce((s,x)=>s+x.c*x.v,0)/last.reduce((s,x)=>s+x.v,0);
  const l10=K.slice(-10),vd=l10.reduce((s,x)=>s+2*x.tb-x.v,0)/l10.reduce((s,x)=>s+x.v,0);
  const e9=ema(c,9).at(-1),e21=ema(c,21).at(-1);
  return{px,sigma,rsi:rsi(c),macd:macdHist(c),ema9:e9,ema21:e21,vwap,volDelta:vd,obi:feed.obi,
    regime:sigma>.0012?'high-vol':sigma<.0005?'low-vol':'normal'};
}
// Tilt in logit units, bounded to ±0.6.
export function tilt(I){
  return .6*clamp(.35*I.obi+.35*clamp(I.volDelta*3)+.15*clamp((I.ema9-I.ema21)/I.px*2000)+.15*clamp((I.px-I.vwap)/I.px*2000));
}
// Polymarket resolves on Chainlink's 60s TWAP at end vs 60s TWAP at start, not spot vs open.
// Forecast the final TWAP: mean + log-variance, using the part of the last minute already elapsed.
const BASIS_FLOOR=8e-5; // ~0.008% log noise for Binance-vs-Chainlink basis; stops overconfidence near expiry
export function twapForecast(S,sigma1m,secLeft,candleOpen){
  const vs=sigma1m*sigma1m/60;                      // log-variance per second
  if(secLeft>60)return{mean:S,sd:Math.sqrt(vs*((secLeft-60)+20))};
  const r=Math.max(secLeft,0),e=60-r,obs=e*((candleOpen??S)+S)/2;
  return{mean:(obs+r*S)/60,sd:Math.sqrt(vs*r**3/10800)};
}
export function predict({ref,I,secLeft,windowSec,marketUp,dataAgeMs,candleOpen}){
  const tau=Math.max(secLeft,0)/60,base={secLeft,ref,price:I.px,sigma:I.sigma,regime:I.regime,marketUp:marketUp??null};
  if(dataAgeMs>15000)return{...base,state:'NO SIGNAL',reason:'Live data stale'};
  const T=tilt(I),w=clamp(secLeft/windowSec,0,1); // flow matters less as time runs out
  let p,z=null;
  if(ref==null){p=sig(.5*T);}                       // pre-market: no reference yet, near coin-flip
  else{
    const f=twapForecast(I.px,I.sigma,secLeft,candleOpen),sd=Math.max(f.sd,BASIS_FLOOR);z=Math.log(f.mean/ref)/sd;
    p=sig(logit(clamp(Phi(z),.001,.999))+T*w);
  }
  p=clamp(p,.01,.99);
  const edge=marketUp!=null?p-marketUp:null,m=Math.max(p,1-p),conf=m>=.75?'High':m>=.65?'Medium':'Low';
  let state='NO SIGNAL',reason='';
  if(ref==null){state='PRE-MARKET';reason='Reference price not set yet'}
  else if(secLeft<10)reason='Too close to expiry';
  else if(m<.6)reason='Probability too close to 50/50';
  else if(edge!=null&&Math.abs(edge)<.05)reason='No meaningful edge vs Polymarket price';
  else if(edge!=null&&Math.sign(edge)!==Math.sign(p-.5))reason='Model disagrees with market direction';
  else state='SIGNAL';
  return{...base,z,tilt:T,pUp:p,pDown:1-p,pick:p>=.5?'UP':'DOWN',confidence:conf,edge,state,reason};
}

// 30¢ watch: Monte Carlo of the contract's own price path from now to expiry.
// The 30c question is about the MARKET price, so when Polymarket's price is known the path starts from it.
// Sentiment adds a short-lived drift (decays over ~60s). KAPPA is an untuned prior; the ledger scores it against chart-only.
const KAPPA=.3;
const gauss=()=>Math.sqrt(-2*Math.log(1-Math.random()))*Math.cos(2*Math.PI*Math.random());
const invPhi=p=>{let a=-8,b=8;for(let i=0;i<40;i++){const m=(a+b)/2;Phi(m)<p?a=m:b=m}return(a+b)/2};
function sim({I,secLeft,x0,drift,drift2=0,N,lvl}){
  const step=5,n=Math.floor(secLeft/step),ss=I.sigma/Math.sqrt(60)*Math.sqrt(step);let up=0,dn=0,both=0;
  for(let i=0;i<N;i++){
    let x=x0,l=0,h=0;
    for(let k=0;k<=n;k++){
      if(k>0){const e=Math.exp(-k*step/60);x+=ss*(gauss()+KAPPA*(drift*e+drift2*.5*(1-e)))} // current sentiment fades; forecast sentiment takes over
      const tau=Math.max(secLeft-k*step,0)/60,p=Phi(x/Math.max(I.sigma*Math.sqrt(tau),BASIS_FLOOR));
      if(p<=lvl)l=1;if(p>=1-lvl)h=1;if(l&&h)break;
    }
    up+=l;dn+=h;both+=l&h;
  }
  return{upLiq:up/N,downLiq:dn/N,both:both/N};
}
export function whipsaw({I,ref,secLeft,midUp,drift=0,drift2=0,N=400,lvl=.30}){
  if(ref==null||secLeft<5)return null;
  const sd0=Math.max(I.sigma*Math.sqrt(secLeft/60),BASIS_FLOOR);
  const x0=midUp!=null?invPhi(clamp(midUp,.02,.98))*sd0:Math.log(I.px/ref);   // start from the market's own price
  return{...sim({I,secLeft,x0,drift,drift2,N,lvl}),base:sim({I,secLeft,x0,drift:0,drift2:0,N,lvl}),startedFromMarket:midUp!=null};
}
