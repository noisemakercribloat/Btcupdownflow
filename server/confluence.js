// BTC Directional Confluence: will BTC be higher or lower in 5 / 15 minutes? Separate from the Polymarket contract signals and scored separately.
// Only categories that carry a DIRECTION are weighted. Volatility/regime gate the signal; Monte Carlo with no drift is ~50/50, so it has no vote.
import fs from 'node:fs';import path from 'node:path';
import {ema,rsi,macdHist} from './model.js';
const clamp=(x,a=-1,b=1)=>Math.max(a,Math.min(b,x)),sum=a=>a.reduce((s,v)=>s+v,0),avg=a=>sum(a)/a.length;
export const WEIGHTS={5:{trend:.15,momentum:.3,flow:.4,kalman:.15},15:{trend:.35,momentum:.25,flow:.2,kalman:.2}}; // untested priors

export function adx(K,n=14){
  let tr=0,p=0,m=0,dx=[];
  for(let i=1;i<K.length;i++){
    const u=K[i].h-K[i-1].h,d=K[i-1].l-K[i].l,t=Math.max(K[i].h-K[i].l,Math.abs(K[i].h-K[i-1].c),Math.abs(K[i].l-K[i-1].c));
    tr+=t-tr/n;p+=(u>d&&u>0?u:0)-p/n;m+=(d>u&&d>0?d:0)-m/n;
    if(i>=n)dx.push(tr&&p+m?100*Math.abs(p-m)/(p+m):0);
  }
  return dx.length?avg(dx.slice(-n)):0;
}
export function categories({K,px,I,flow,kalman}){
  const c=[...K.slice(0,-1).map(k=>k.c),px],sd=(I.sigma||1e-4)*px,sign=x=>Math.sign(x)||0;
  const vwap=I.vwap??px,a=K.slice(-20,-10),b=K.slice(-10);
  const structure=(sign(Math.max(...b.map(k=>k.h))-Math.max(...a.map(k=>k.h)))+sign(Math.min(...b.map(k=>k.l))-Math.min(...a.map(k=>k.l))))/2;
  const strength=clamp(adx(K)/25,.3,1);
  const trend=clamp(strength*avg([clamp((ema(c,9).at(-1)-ema(c,21).at(-1))/sd),clamp((ema(c,21).at(-1)-ema(c,50).at(-1))/(2*sd)),clamp((px-vwap)/(3*sd)),structure]));
  const rs=Array.from({length:14},(_,i)=>rsi(c.slice(0,c.length-13+i))),lo=Math.min(...rs),hi=Math.max(...rs),stoch=hi>lo?(rs.at(-1)-lo)/(hi-lo):.5;
  const roc=n=>(px-c.at(-1-n))/(sd*Math.sqrt(n));
  // RSI is centred on 50: a high reading is momentum, not an automatic DOWN.
  const momentum=clamp(avg([clamp((rsi(c,7)-50)/25),clamp((rsi(c,14)-50)/25),clamp(macdHist(c)/sd),clamp(roc(5)),clamp(roc(2)-roc(5)),2*stoch-1]));
  const f=clamp(flow!=null?.5*flow+.25*I.obi+.25*clamp(I.volDelta*3):.5*I.obi+.5*clamp(I.volDelta*3));
  return{trend,momentum,flow:f,kalman:clamp(kalman/2)};
}
const label=s=>s>=70?'STRONG UP':s>=40?'UP':s>=20?'WEAK UP':s>-20?'NEUTRAL':s>-40?'WEAK DOWN':s>-70?'DOWN':'STRONG DOWN';
export function score(h,cats,{panic=0,stale=false}={}){
  const w=WEIGHTS[h],S=Math.round(100*sum(Object.keys(w).map(k=>w[k]*cats[k])));
  const lean=Object.values(cats).filter(v=>Math.abs(v)>.15),agree=lean.filter(v=>Math.sign(v)===Math.sign(S)).length,against=lean.length-agree;
  const blocked=stale?'DATA_STALE':panic>.6?'PANIC_VOLATILITY':against>=2?'CATEGORIES_DISAGREE':null;
  const confidence=blocked||Math.abs(S)<20?'Low':against===0&&agree>=3&&Math.abs(S)>=40?'High':'Medium';
  return{score:S,signal:blocked?'NO SIGNAL':label(S),blocked,agree,against,confidence,categories:Object.fromEntries(Object.entries(cats).map(([k,v])=>[k,+v.toFixed(2)]))};
}
// ---- own ledger: one record per h-minute window, settled h minutes later ----
const DIR=process.env.DATA_DIR||new URL('../data',import.meta.url).pathname;fs.mkdirSync(DIR,{recursive:true});
const F=path.join(DIR,'confluence.json');
let R=[];try{R=JSON.parse(fs.readFileSync(F))}catch{}
const save=()=>{fs.writeFileSync(F+'.tmp',JSON.stringify(R));fs.renameSync(F+'.tmp',F)};
export function track(h,view,price,now,prev){
  let changed=false;
  for(const r of R)if(r.h===h&&r.out==null&&now>=r.t+h*60e3){r.out=now-r.t-h*60e3<30e3?Math.sign(price-r.px):'MISSED';changed=true}
  const w=Math.floor(now/(h*60e3));
  if(now%(h*60e3)<20e3&&!R.some(r=>r.h===h&&r.w===w)){R.push({h,w,t:now,px:price,s:view.score,sig:view.signal,cats:view.categories,prev});changed=true}
  if(R.length>6000)R=R.slice(-5000);
  if(changed)save();
}
export function stats(h,rows=R){
  const all=rows.filter(r=>r.h===h&&(r.out===1||r.out===-1)),used=all.filter(r=>r.sig!=='NO SIGNAL'&&r.sig!=='NEUTRAL');
  const acc=a=>a.length?a.filter(r=>Math.sign(r.s)===r.out).length/a.length:null,base=all.filter(r=>r.prev);
  return{n:all.length,signals:used.length,accuracy:acc(used),lastMoveBaseline:base.length?base.filter(r=>Math.sign(r.prev)===r.out).length/base.length:null};
}
// A probability is shown only once 100+ past signals of similar strength have settled.
export function probability(h,s,rows=R){
  const a=rows.filter(r=>r.h===h&&(r.out===1||r.out===-1)&&Math.sign(r.s)===Math.sign(s)&&Math.abs(Math.abs(r.s)-Math.abs(s))<=15);
  return a.length>=100?a.filter(r=>r.out===Math.sign(s)).length/a.length:null;
}
