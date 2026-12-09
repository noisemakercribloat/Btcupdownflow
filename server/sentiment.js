// Sentiment memory + forecast. Raw money-lean scores arrive every tick; they are averaged into one sample per 30s
// (the "prevalent sentiment"), and every ~3.5 min the next-5m and next-15m sentiment is forecast from that history.
// Forecasts are scored against what actually happened, so the layer has to earn its place.
import fs from 'node:fs';import path from 'node:path';
const DIR=process.env.DATA_DIR||new URL('../data',import.meta.url).pathname;fs.mkdirSync(DIR,{recursive:true});
const F=path.join(DIR,'sentiment.json'),SAMPLE_MS=30e3,FC_MS=240e3;
let D={samples:[],pending:[],results:[],fc:{}};
try{D=JSON.parse(fs.readFileSync(F));D.samples=(D.samples||[]).filter(x=>Date.now()-x.t<6*3600e3)}catch{}
const save=()=>{try{fs.writeFileSync(F+'.tmp',JSON.stringify(D));fs.renameSync(F+'.tmp',F)}catch{}};
let raw=[],lastS=0,lastF=0,lastSave=0;
const clamp=(x,a=-1,b=1)=>Math.max(a,Math.min(b,x)),mean=a=>a.reduce((s,v)=>s+v,0)/a.length;
const smooth=()=>D.samples.length?D.samples.slice(-10).map(x=>x.s).reduce((e,v,i)=>i?e+.3*(v-e):v):null; // EWMA, ~5 min memory

// How strongly does sentiment now predict sentiment `lag` samples later? (autocorrelation from our own history)
function phi(lag){
  const s=D.samples.map(x=>x.s);if(s.length<lag+40)return null;
  const m=mean(s);let c=0,v=0;for(let i=0;i+lag<s.length;i++){c+=(s[i]-m)*(s[i+lag]-m);v+=(s[i]-m)**2}
  return v?clamp(c/v,0,.95):null;
}
// Features at sample i: fast sentiment (~5 min), slow sentiment (~30 min), short momentum, BTC return over ~5 min.
const ew=(v,i,n,al)=>{let e=v[Math.max(0,i-n+1)];for(let j=Math.max(0,i-n+2);j<=i;j++)e+=al*(v[j]-e);return e};
const feats=(s,b,i)=>[ew(s,i,10,.3),ew(s,i,60,.05),s[i]-s[Math.max(0,i-5)],b[i]/b[Math.max(0,i-10)]-1];
function solve(A,y){const n=y.length,M=A.map((r,i)=>[...r,y[i]]);              // Gauss-Jordan
  for(let c=0;c<n;c++){let p=c;for(let r=c+1;r<n;r++)if(Math.abs(M[r][c])>Math.abs(M[p][c]))p=r;[M[c],M[p]]=[M[p],M[c]];
    for(let r=0;r<n;r++)if(r!==c){const f=M[r][c]/M[c][c];for(let k=c;k<=n;k++)M[r][k]-=f*M[c][k]}}
  return M.map((r,i)=>r[n]/r[i]);}
function ridge(X,Y){const k=X[0].length,mx=Array(k).fill(0),sx=Array(k).fill(0),my=mean(Y);
  for(let j=0;j<k;j++){mx[j]=mean(X.map(r=>r[j]));sx[j]=Math.sqrt(mean(X.map(r=>(r[j]-mx[j])**2)))||1}
  const Z=X.map(r=>r.map((v,j)=>(v-mx[j])/sx[j])),A=Array.from({length:k},(_,a)=>Array.from({length:k},(_,c)=>Z.reduce((t,r)=>t+r[a]*r[c],0)+(a===c?X.length*.5:0)));
  const beta=solve(A,Array.from({length:k},(_,a)=>Z.reduce((t,r,i)=>t+r[a]*(Y[i]-my),0)));
  return x=>my+x.reduce((t,v,j)=>t+beta[j]*(v-mx[j])/sx[j],0);}
// Learned forecast: ridge regression on our own history, accepted ONLY if it beats naive baselines on held-out data.
function regress(lag){
  if(process.env.SENT_NOREG)return null;
  const s=D.samples.map(x=>x.s),b=D.samples.map(x=>x.btc),n=s.length,rows=[];
  for(let i=10;i+lag<n;i++)rows.push({x:feats(s,b,i),y:mean(s.slice(i+1,i+1+lag)),fast:ew(s,i,10,.3)});
  if(rows.length<80+lag)return null;
  const cut=Math.floor(rows.length*.75),tr=rows.slice(0,cut),va=rows.slice(Math.min(rows.length-1,cut+lag)),  // purge gap: targets overlap `lag` samples ahead
    mu=mean(tr.map(r=>r.y)),fit=ridge(tr.map(r=>r.x),tr.map(r=>r.y));
  const mae=g=>mean(va.map(r=>Math.abs(g(r)-r.y))),mr=mae(r=>fit(r.x)),mb=Math.min(mae(r=>mu),mae(r=>r.fast));  // best naive baseline
  if(!(mr<.95*mb))return null;                                                      // no proven gain -> don't use it
  const f=ridge(rows.map(r=>r.x),rows.map(r=>r.y));
  return{pred:clamp(f(feats(s,b,n-1))),gain:1-mr/mb};
}
// Fallback: long-run mean + learned persistence * (current - mean). A short-term trend term was tested and removed (it added noise).
function forecast(hMin){
  const lag=hMin*2,s=D.samples.map(x=>x.s),cur=smooth(),mu=mean(s),sd=Math.sqrt(mean(s.map(v=>(v-mu)**2)))||.2,fit=phi(lag),ph=fit??(hMin===5?.55:.3);
  const reg=regress(lag),f=reg?reg.pred:clamp(mu+ph*(cur-mu)),z=(f-mu)/sd,az=Math.abs(z);
  return{f,cur,mu,phi:ph,fitted:fit!=null,method:reg?'learned':'baseline',gain:reg?reg.gain:0,z,
    strength:az>=1.5?'strong':az>=.75?'moderate':'weak',conf:Math.min(1,s.length/(lag+120))*Math.min(1,az/1.5)*(reg?1:.7)};
}
export function feed(score,btc,now=Date.now()){
  if(score!=null)raw.push(score);
  if(now-lastS>=SAMPLE_MS&&raw.length){
    D.samples.push({t:now,s:mean(raw),btc});if(D.samples.length>720)D.samples.shift();raw=[];lastS=now;
    D.pending=D.pending.filter(p=>{                       // score forecasts whose horizon has passed
      if(now<p.t+p.h*60e3)return true;
      const w=D.samples.filter(x=>x.t>p.t&&x.t<=p.t+p.h*60e3+SAMPLE_MS);
      if(w.length)D.results.push({h:p.h,f:p.f,cur:p.cur,m:p.m,real:mean(w.map(x=>x.s)),d:btc-p.btc});
      return false;
    });
    if(D.results.length>300)D.results.splice(0,D.results.length-300);
    if(D.pending.length>100)D.pending.splice(0,D.pending.length-100);
  }
  if(now-lastF>=FC_MS&&D.samples.length>=6){
    lastF=now;for(const h of[5,15]){const f=forecast(h);D.fc['fc'+h]={...f,t:now};D.pending.push({t:now,h,f:f.f,cur:f.cur,btc,m:f.method})}
  }
  if(now-lastSave>300e3){lastSave=now;save()}
}
export function view(now=Date.now()){
  const skill={};
  for(const h of[5,15]){
    const r=D.results.filter(x=>x.h===h),dir=r.filter(x=>Math.abs(x.f)>.15&&x.d!==0);
    skill[h+'m']={n:r.length,learned:r.filter(x=>x.m==='learned').length,maeForecast:r.length?mean(r.map(x=>Math.abs(x.f-x.real))):null,
      maePersistence:r.length?mean(r.map(x=>Math.abs(x.cur-x.real))):null,   // naive baseline: "sentiment stays where it is"
      dirN:dir.length,dirHit:dir.length?dir.filter(x=>Math.sign(x.f)===Math.sign(x.d)).length/dir.length:null}; // did sentiment call BTC's direction?
  }
  return{now:smooth(),n:D.samples.length,fc5:D.fc.fc5||null,fc15:D.fc.fc15||null,
    nextForecastIn:Math.max(0,Math.round((lastF+FC_MS-now)/1000)),skill};
}
