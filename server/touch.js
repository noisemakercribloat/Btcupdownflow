// Touch-risk engine. Strategy: enter UP and DOWN near 50c. Good: only ONE side falls to 30c. Bad: BOTH do.
// One frozen forecast per contract window, saved and scored. Both token prices come from the same simulated BTC path.
import fs from 'node:fs';import path from 'node:path';
import {Phi} from './model.js';
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x)),sum=a=>a.reduce((s,v)=>s+v,0);
export const LVL=.30,CUTOFF=10; // touches in the last 10s are ignored: too late to act on
export const CFG={oneMin:.70,bothSafe:.28,bothRisk:.43,noneMin:.5};
const invPhi=p=>{let a=-8,b=8;for(let i=0;i<40;i++){const m=(a+b)/2;Phi(m)<p?a=m:b=m}return(a+b)/2};
// Trend vs chop from 1m returns (variance ratio-1). Only labels records, so results can be compared by market type.
export function persistence(closes){
  const r=closes.slice(-121).map((v,i,a)=>i?Math.log(v/a[i-1]):0).slice(1),v1=sum(r.map(x=>x*x))/r.length;
  const r5=r.slice(4).map((_,i)=>sum(r.slice(i,i+5)));
  return v1&&r5.length?clamp(sum(r5.map(x=>x*x))/r5.length/(5*v1)-1,-.5,.5):0;
}
export function simulate({mid,secLeft,sigmaMkt,var1m,regime,drift=0,spread=.02,N=2000,rand=Math.random}){
  const step=1,n=Math.floor((secLeft-CUTOFF)/step),g=()=>Math.sqrt(-2*Math.log(1-rand()))*Math.cos(2*Math.PI*rand());
  const t5=()=>{let c=0;for(let i=0;i<5;i++){const z=g();c+=z*z}return g()/Math.sqrt(c/5)*Math.sqrt(.6)};
  const mean=sum(regime.probs.map((p,i)=>p*regime.vars[i])),mult=regime.vars.map(v=>v/mean);
  const pick=ps=>{let u=rand();for(let i=0;i<ps.length-1;i++){u-=ps[i];if(u<0)return i}return ps.length-1};
  const x0=invPhi(clamp(mid,.02,.98))*sigmaMkt*Math.sqrt(secLeft/60),c={up:0,dn:0,both:0,none:0},times=[];
  for(let k=0;k<N;k++){
    let x=x0,s=pick(regime.probs),u=0,d=0,first=null;
    for(let i=1;i<=n;i++){
      if(i%60===0)s=pick(regime.A[s]);
      const z=t5(),sd=Math.sqrt(var1m*mult[s]*step/60);
      x+=sd*z+drift*step/60*Math.exp(-i*step/60);
      const p=Phi(x/(sigmaMkt*Math.sqrt((secLeft-i*step)/60))); // how the market would price UP
      if(p-spread/2<=LVL)u=1;if(1-p-spread/2<=LVL)d=1;
      if(first==null&&(u||d))first=i*step;
      if(u&&d)break;
    }
    c[u&&d?'both':u?'up':d?'dn':'none']++;if(first!=null)times.push(first);
  }
  times.sort((a,b)=>a-b);
  return{p:{up:c.up/N,dn:c.dn/N,both:c.both/N,none:c.none/N},medianTouchSec:times[times.length>>1]??null};
}
// Bayesian update (Dirichlet): the simulation is the prior (worth 40 windows); similar settled windows move it.
export function update(sim,rows){
  const near=rows.filter(r=>r.out&&Math.abs(r.sim.both-sim.both)<=.08&&Math.abs(r.sim.up+r.sim.dn-sim.up-sim.dn)<=.08),p={};
  for(const k of['up','dn','both','none'])p[k]=(40*sim[k]+near.filter(r=>r.out===k).length)/(40+near.length);
  return{p,similar:near.length};
}
export function decide(p){
  const one=p.up+p.dn;
  if(p.both>=CFG.bothRisk)return'DOUBLE-TOUCH RISK';
  if(p.none>=CFG.noneMin)return'NO TOUCH';
  return one>=CFG.oneMin&&p.both<=CFG.bothSafe?'ONE-SIDED':'UNCERTAIN';
}
// ---- records ----
const DIR=process.env.DATA_DIR||new URL('../data',import.meta.url).pathname;fs.mkdirSync(DIR,{recursive:true});
const F=path.join(DIR,'touch.json');
let R={};try{R=JSON.parse(fs.readFileSync(F))}catch{}
const save=()=>{fs.writeFileSync(F+'.tmp',JSON.stringify(R));fs.renameSync(F+'.tmp',F)};
export const get=slug=>R[slug]||null;
// First tick of a window freezes the forecast. It is never overwritten.
export function forecast({c,now,sigmaMkt,var1m,regime,drift,healthy}){
  if(R[c.slug])return R[c.slug];
  const age=now/1000-c.start,fresh=c.upBid!=null&&c.dnBid!=null&&now-c.bookT<8000;
  if(age<0||!healthy||!fresh){if(age<30)return null}
  const rec={slug:c.slug,h:c.h,start:c.start,end:c.end,t:now,touch:{},samples:0,out:null};
  const why=age>=30?'No forecast: the window opening was missed':c.midUp<.4||c.midUp>.6?'No entry: prices already far from 50¢':c.spread>.06?'Spread too wide':null;
  if(why)Object.assign(rec,{decision:'UNCERTAIN',why});
  else{
    const s=simulate({mid:c.midUp,secLeft:c.end-now/1000,sigmaMkt,var1m,regime,drift,spread:c.spread}),u=update(s.p,Object.values(R).filter(r=>r.h===c.h&&r.sim));
    Object.assign(rec,{sim:s.p,p:u.p,similar:u.similar,decision:decide(u.p),touchSec:s.medianTouchSec,vulnerable:u.p.up>=u.p.dn?'UP':'DOWN',
      confidence:u.similar>=200?'High':u.similar>=30?'Medium':'Low',regime:regime.label,entry:{up:c.upAsk,dn:c.dnAsk}});
  }
  R[c.slug]=rec;save();return rec;
}
// Watch the real best bids (what you could sell into). Windows with too many gaps are not scored.
export function observe(c,now){
  const r=R[c.slug];if(!r||r.out||now/1000>c.end-CUTOFF||c.bookT===r.seen||c.upBid==null)return;
  r.seen=c.bookT;r.samples++;
  for(const [k,b] of[['up',c.upBid],['dn',c.dnBid]])if(b<=LVL&&!r.touch[k]){r.touch[k]={sec:Math.round(now/1000-c.start),bid:b};save()}
}
export function close(now){
  let changed=false;
  for(const r of Object.values(R))if(!r.out&&now/1000>r.end){
    const u=r.touch.up,d=r.touch.dn;
    r.out=r.samples<(r.end-r.start)/6?'gap':u&&d?'both':u?'up':d?'dn':'none';changed=true;
  }
  const keys=Object.keys(R);if(keys.length>6000)for(const k of keys.slice(0,1000))delete R[k];
  if(changed)save();
}
export function stats(h,rows=Object.values(R)){
  const r=rows.filter(x=>x.h===h&&x.sim&&x.out&&x.out!=='gap'),one=x=>x.out==='up'||x.out==='dn',share=(a,f)=>a.length?a.filter(f).length/a.length:null;
  const calls=d=>r.filter(x=>x.decision===d),safe=calls('ONE-SIDED'),risk=calls('DOUBLE-TOUCH RISK');
  const byRegime={};for(const g of new Set(r.map(x=>x.regime))){const a=r.filter(x=>x.regime===g);byRegime[g]={n:a.length,both:share(a,x=>x.out==='both')}}
  return{windows:r.length,baseOneSided:share(r,one),baseBoth:share(r,x=>x.out==='both'),oneSidedCalls:safe.length,oneSidedCorrect:share(safe,one),
    falseSafe:share(safe,x=>x.out==='both'),riskCalls:risk.length,riskCorrect:share(risk,x=>x.out==='both'),byRegime};
}
