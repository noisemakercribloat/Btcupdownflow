// Quant engine: Kalman, GARCH(1,1), HMM, Monte Carlo, Bayesian combiner. Runs in SHADOW: scored in the ledger, does not drive signals.
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x)),sum=a=>a.reduce((s,v)=>s+v,0);
const lg=p=>Math.log(p/(1-p)),sig=x=>1/(1+Math.exp(-x));
export const returns=c=>c.slice(1).map((v,i)=>Math.log(v/c[i]));
export function rng(seed=1){let a=seed>>>0;return()=>{a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296}}

// 1. Kalman, two states: log price and trend per minute. q/r ratios are priors.
export function kalman(prices){
  const z=prices.map(Math.log),r=returns(prices),R=Math.max(sum(r.map(v=>v*v))/r.length,1e-10),q1=.5*R,q2=.02*R;
  let x=z[0],v=0,a=R,b=0,d=R;
  for(let i=1;i<z.length;i++){
    x+=v;const A=a+2*b+d+q1,B=b+d,D=d+q2,S=A+R,k1=A/S,k2=B/S,e=z[i]-x;
    x+=k1*e;v+=k2*e;a=(1-k1)*A;b=(1-k1)*B;d=D-k2*B;
  }
  return{price:Math.exp(x),trend:v,strength:clamp(v/Math.sqrt(d),-3,3)};
}
// 2. GARCH(1,1), variance targeting, grid-search maximum likelihood.
export function garch(r){
  const V=Math.max(sum(r.map(v=>v*v))/r.length,1e-12);let best;
  for(const al of[.02,.05,.08,.12,.18,.25])for(const be of[.6,.7,.8,.85,.9,.93]){
    if(al+be>=.995)continue;const w=V*(1-al-be);let h=V,ll=0;
    for(const x of r){ll-=Math.log(h)+x*x/h;h=w+al*x*x+be*h}
    if(!best||ll>best.ll)best={ll,alpha:al,beta:be,omega:w,next:h};
  }
  // average per-minute variance over the next m minutes
  const avg=m=>{const p=best.alpha+best.beta,n=Math.max(1,Math.ceil(m));let s=0;for(let k=0;k<n;k++)s+=V+p**k*(best.next-V);return s/n};
  return{...best,longRun:V,avg};
}
// 3. HMM, three volatility states (calm, normal, panic), Baum-Welch. Direction comes from the Kalman trend.
export function hmm(r,iter=15){
  const K=3,T=r.length,V=sum(r.map(v=>v*v))/T||1e-10;
  let vr=[.3*V,V,4*V],A=[0,1,2].map(i=>[0,1,2].map(j=>i===j?.9:.05)),alpha,pi=[1/3,1/3,1/3];
  const pdf=(x,s)=>Math.exp(-x*x/(2*s))/Math.sqrt(s)+1e-12,norm=a=>{const s=sum(a);return[a.map(v=>v/s),s]};
  for(let it=0;it<iter;it++){
    const B=r.map(x=>vr.map(s=>pdf(x,s))),sc=[],be=Array(T);alpha=[];
    for(let t=0;t<T;t++){const[a,s]=norm(B[t].map((b,j)=>b*(t?sum(alpha[t-1].map((p,i)=>p*A[i][j])):pi[j])));alpha.push(a);sc.push(s)}
    be[T-1]=[1,1,1];
    for(let t=T-2;t>=0;t--)be[t]=A.map(row=>sum(row.map((p,j)=>p*B[t+1][j]*be[t+1][j]))/sc[t+1]);
    const g=alpha.map((a,t)=>norm(a.map((p,i)=>p*be[t][i]))[0]),X=A.map(()=>[0,0,0]);
    for(let t=0;t<T-1;t++)for(let i=0;i<K;i++)for(let j=0;j<K;j++)X[i][j]+=alpha[t][i]*A[i][j]*B[t+1][j]*be[t+1][j]/sc[t+1];
    A=X.map(row=>norm(row.map(v=>v+1e-3))[0]);pi=g[0];
    vr=vr.map((s,j)=>Math.max(sum(g.map((p,t)=>p[j]*r[t]*r[t]))/(sum(g.map(p=>p[j]))||1),V*.05));
  }
  const ord=[0,1,2].sort((a,b)=>vr[a]-vr[b]),p=ord.map(i=>alpha[T-1][i]);
  return{p:{calm:p[0],normal:p[1],panic:p[2]},probs:p,vars:ord.map(i=>vr[i]),A:ord.map(i=>ord.map(j=>A[i][j])),flip:1-sum(ord.map((i,k)=>p[k]*A[i][i]))};
}
// 4. Monte Carlo of the real settlement: mean of the last 60s vs reference. Fat tails (Student-t, df 5), regime switching.
export function monteCarlo({price,ref,secLeft,var1m,regime,candleOpen,N=3000,rand=Math.random}){
  const step=5,n=Math.max(1,Math.round(secLeft/step)),dt=secLeft/n;
  const g=()=>Math.sqrt(-2*Math.log(1-rand()))*Math.cos(2*Math.PI*rand());
  const t5=()=>{let c=0;for(let i=0;i<5;i++){const z=g();c+=z*z}return g()/Math.sqrt(c/5)*Math.sqrt(3/5)};
  const mean=sum(regime.probs.map((p,i)=>p*regime.vars[i])),mult=regime.vars.map(v=>v/mean);
  const pick=ps=>{let u=rand();for(let i=0;i<ps.length-1;i++){u-=ps[i];if(u<0)return i}return ps.length-1};
  const elapsed=Math.max(0,60-secLeft),seen=((candleOpen??price)+price)/2;
  let up=0,end=0;
  for(let k=0;k<N;k++){
    let x=price,s=pick(regime.probs),acc=elapsed*seen,w=elapsed,clock=0;
    for(let i=0;i<n;i++){
      if(Math.floor((clock+dt)/60)>Math.floor(clock/60))s=pick(regime.A[s]);
      x*=Math.exp(Math.sqrt(var1m*mult[s]*dt/60)*t5()+8e-5*g()/Math.sqrt(n));clock+=dt;
      if(secLeft-clock<60){acc+=x*dt;w+=dt}
    }
    const f=w?acc/w:x;end+=f;if(f>=ref)up++;
  }
  return{pUp:clamp(up/N,.01,.99),expected:end/N,paths:N};
}
// 5. Bayesian logistic regression. Weights start at a prior (trust Monte Carlo, small tilt from flow) and move only as
// settled contracts give evidence. One joint model, so correlated signals are not counted twice.
export const PRIOR=[0,1,.2,0,0]; // bias, logit(MC), flow, kalman, sentiment
const PREC=[50,20,50,50,50];
export const weights={5:[...PRIOR],15:[...PRIOR]};
export const features=(mc,flow,kal,sent)=>[1,lg(clamp(mc,.01,.99)),flow??0,(kal??0)/3,sent??0];
export const posterior=(h,x)=>clamp(sig(sum(x.map((v,i)=>v*weights[h][i]))),.01,.99);
function solve(A,y){const n=y.length,M=A.map((r,i)=>[...r,y[i]]);for(let c=0;c<n;c++)for(let r=0;r<n;r++)if(r!==c){const f=M[r][c]/M[c][c];for(let k=c;k<=n;k++)M[r][k]-=f*M[c][k]}return M.map((r,i)=>r[n]/r[i])}
export function train(h,rows){ // rows: [{x,y}], MAP estimate by Newton steps
  let w=[...PRIOR];
  for(let it=0;it<15&&rows.length;it++){
    const g=w.map((v,i)=>PREC[i]*(v-PRIOR[i])),H=w.map((_,i)=>w.map((_,j)=>i===j?PREC[i]:0));
    for(const{x,y}of rows){const p=sig(sum(x.map((v,i)=>v*w[i])));for(let i=0;i<5;i++){g[i]+=(p-y)*x[i];for(let j=0;j<5;j++)H[i][j]+=p*(1-p)*x[i]*x[j]}}
    const d=solve(H,g);w=w.map((v,i)=>v-d[i]);
  }
  return weights[h]=w;
}
// Fit the slow parts once per new candle.
let cache={t:0};
export function models(feed){
  const t=feed.k.at(-1).t;
  if(cache.t!==t){const c=feed.k.slice(0,-1).map(k=>k.c),r=returns(c);cache={t,garch:garch(r),regime:hmm(r),closes:c}}
  return{...cache,kalman:kalman([...cache.closes,feed.px])};
}
export function analyse({m,h,price,ref,secLeft,candleOpen,flow,sentiment}){
  const var1m=m.garch.avg(secLeft/60);
  const mc=monteCarlo({price,ref,secLeft,var1m,regime:m.regime,candleOpen});
  const x=features(mc.pUp,flow,m.kalman.strength,sentiment),pUp=posterior(h,x);
  const p=m.regime.p,label=p.panic>.5?'PANIC':Math.abs(m.kalman.strength)>1?(m.kalman.trend>0?'TRENDING_UP':'TRENDING_DOWN'):'CHOP';
  return{pUp,x,mc:mc.pUp,kalman:{price:m.kalman.price,strength:m.kalman.strength},sigma:Math.sqrt(var1m),regime:{label,...p,flip:m.regime.flip}};
}
