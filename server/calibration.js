// Probability calibration (Platt scaling) per horizon, fitted from the settled ledger.
// Time-ordered split with a purge gap, accepted only if it beats raw Brier on the later, unseen block.
const sig=x=>1/(1+Math.exp(-x)),lg=p=>{p=Math.max(.001,Math.min(.999,p));return Math.log(p/(1-p))};
export const MIN_SAMPLES=100;
export function fitPlatt(xs,ys,iter=30,lam=1e-2){ // regularised toward identity (a=1,b=0); Newton's method on log-loss
  let a=1,b=0;
  for(let it=0;it<iter;it++){
    let ga=lam*(a-1),gb=lam*b,haa=lam,hab=0,hbb=lam;
    for(let i=0;i<xs.length;i++){const p=sig(a*xs[i]+b),d=p-ys[i],w=p*(1-p);ga+=d*xs[i];gb+=d;haa+=w*xs[i]*xs[i];hab+=w*xs[i];hbb+=w}
    const det=haa*hbb-hab*hab;if(Math.abs(det)<1e-12)break;
    a-=(hbb*ga-hab*gb)/det;b-=(-hab*ga+haa*gb)/det;
  }
  return{a,b};
}
const brier=(ps,ys)=>ps.reduce((t,p,i)=>t+(p-ys[i])**2,0)/ps.length;
export const models={};
// pairs: [{p, y, start, end}] (p = raw fused P(UP), y = 1 if UP). h = horizon in minutes.
export function train(h,pairs,now=Date.now()){
  const r=[...pairs].sort((a,b)=>a.end-b.end);
  if(r.length<MIN_SAMPLES){delete models[h];return null}
  const cut=Math.floor(r.length*.7),tEnd=r[cut-1].end,tr=r.slice(0,cut),va=r.slice(cut).filter(x=>x.start>=tEnd); // purge overlap
  if(va.length<20){delete models[h];return null}
  const f=fitPlatt(tr.map(x=>lg(x.p)),tr.map(x=>x.y)),cal=x=>sig(f.a*lg(x)+f.b);
  const vb=brier(va.map(x=>cal(x.p)),va.map(x=>x.y)),rb=brier(va.map(x=>x.p),va.map(x=>x.y));
  if(!(vb<rb)){delete models[h];return null}                      // not proven better out-of-sample -> don't use
  const g=fitPlatt(r.map(x=>lg(x.p)),r.map(x=>x.y));
  return models[h]={horizon:h,method:'platt',a:g.a,b:g.b,sampleCount:r.length,calibrationVersion:'platt-'+r.length,trainedAt:now,validationBrier:vb,rawValidationBrier:rb};
}
export function apply(h,p){
  const m=models[h];if(!m||p==null)return{p,calibrated:false,version:null};
  return{p:Math.max(.01,Math.min(.99,sig(m.a*lg(p)+m.b))),calibrated:true,version:m.calibrationVersion};
}
