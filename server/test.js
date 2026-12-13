// Deterministic tests (no network). `npm test`
import os from 'node:os';import fs from 'node:fs';import path from 'node:path';import assert from 'node:assert';
process.env.DATA_DIR=fs.mkdtempSync(path.join(os.tmpdir(),'btcflow-'));       // isolate ledger/sentiment files
const {predict,Phi}=await import('./model.js');
const FU=await import('./fusion.js'),CAL=await import('./calibration.js'),RISK=await import('./risk.js'),SG=await import('./signal.js');
const TF=await import('./tradeflow.js'),HE=await import('./health.js'),LG=await import('./ledger.js');
let n=0;const t=(name,fn)=>{fn();n++;console.log('  ok',name)};

// ---- baseline model (unchanged behaviour) ----
const I={px:90120,sigma:.0006,regime:'normal',obi:0,volDelta:0,ema9:90120,ema21:90120,vwap:90120};
const mk=(secLeft,px)=>predict({ref:90080,I:{...I,px},secLeft,windowSec:300,marketUp:.68,dataAgeMs:0,candleOpen:px});
t('Phi(0)=.5',()=>assert(Math.abs(Phi(0)-.5)<1e-6));
t('same gap matters more with less time left',()=>assert(mk(10,90110).pUp>mk(240,90110).pUp));
t('on-the-line price is ~50/50',()=>assert(mk(100,90080).pUp>.45&&mk(100,90080).pUp<.55));
t('stale data -> NO SIGNAL',()=>assert.equal(predict({ref:90080,I,secLeft:100,windowSec:300,dataAgeMs:99999}).state,'NO SIGNAL'));

// ---- fusion ----
t('unavailable engines are dropped, not counted',()=>{
  const a=FU.fuse({price:.7,flow:null,sentiment:null}),b=FU.fuse({price:.7,flow:.4,sentiment:null});
  assert(a.used.length===1&&Math.abs(a.pUp-.7)<1e-9);assert(b.used.length===2&&b.pUp<a.pUp);   // an opposing engine pulls it down; a missing one does nothing
});
t('no price engine -> no prediction',()=>assert.equal(FU.fuse({price:null,flow:.7,sentiment:.7}).pUp,null));
t('conflicting engine flagged',()=>{assert(FU.fuse({price:.75,flow:.3,sentiment:null}).conflict);assert(!FU.fuse({price:.75,flow:.7,sentiment:null}).conflict)});
t('strong agreeing evidence raises probability',()=>assert(FU.fuse({price:.7,flow:.7,sentiment:.7}).pUp>.7));
t('weak sentiment engine ignored',()=>assert.equal(FU.sentimentEngine({f:.9,strength:'weak'}),null));

// ---- risk governor ----
const ok={fused:{pUp:.78,agreement:1,conflict:false},calibrated:true,ref:90000,secLeft:150,dataAgeMs:500,marketUp:.6,spread:.02,depth:900,regime:'normal',both:.05};
t('strong clean UP evidence is approved',()=>{const r=RISK.evaluate(ok);assert(r.approved&&r.state==='FAVORABLE')});
t('strong clean DOWN evidence is approved',()=>assert(RISK.evaluate({...ok,fused:{pUp:.22,agreement:1,conflict:false},marketUp:.4}).approved));
t('stale data rejects',()=>assert(RISK.evaluate({...ok,dataAgeMs:60000}).reasons.includes('DATA_STALE')));
t('no reference rejects',()=>assert(!RISK.evaluate({...ok,ref:null}).approved));
t('near 50/50 rejects',()=>assert(RISK.evaluate({...ok,fused:{pUp:.54},marketUp:.4}).reasons.includes('LOW_PROBABILITY')));
t('low liquidity rejects',()=>assert(RISK.evaluate({...ok,depth:20}).reasons.includes('LOW_LIQUIDITY')));
t('wide spread rejects, mid spread cautions',()=>{assert(RISK.evaluate({...ok,spread:.2}).state==='NO_SIGNAL');assert.equal(RISK.evaluate({...ok,spread:.07}).state,'CAUTION')});
t('engine conflict -> CAUTION and lower confidence',()=>{const a=RISK.evaluate(ok),b=RISK.evaluate({...ok,fused:{...ok.fused,conflict:true,agreement:.5}});assert.equal(b.state,'CAUTION');assert(b.confidence<a.confidence)});
t('no edge vs market rejects',()=>assert(RISK.evaluate({...ok,marketUp:.77}).reasons.includes('NO_EDGE')));
t('too close to expiry rejects',()=>assert(RISK.evaluate({...ok,secLeft:5}).reasons.includes('TOO_CLOSE_TO_EXPIRY')));
t('uncalibrated lowers confidence but does not reject',()=>{const a=RISK.evaluate(ok),b=RISK.evaluate({...ok,calibrated:false});assert(b.approved&&b.confidence<a.confidence)});

// ---- calibration ----
t('too few samples -> no calibration (identity)',()=>{CAL.train(5,Array.from({length:30},(_,i)=>({p:.6,y:i%2,start:i*300,end:i*300+300})));assert.equal(CAL.apply(5,.7).calibrated,false)});
t('Platt fix improves an over-confident model out of sample',()=>{
  let s=7;const rnd=()=>(s=(s*16807)%2147483647)/2147483647,pairs=[];
  for(let i=0;i<400;i++){const tru=.35+.3*rnd(),raw=Math.min(.97,Math.max(.03,.5+(tru-.5)*2.2)); // raw is over-confident vs truth
    pairs.push({p:raw,y:rnd()<tru?1:0,start:i*300,end:i*300+300})}
  const m=CAL.train(15,pairs);assert(m&&m.validationBrier<m.rawValidationBrier);
  assert(Math.abs(CAL.apply(15,.9).p-.5)<Math.abs(.9-.5));          // pulled toward 50%
});

// ---- trade flow ----
t('aggressive buying vs selling',()=>{
  const now=1e6,mkT=(buy)=>new Map(Array.from({length:200},(_,i)=>[i,{t:now-i*300,q:.1,buy}]));
  assert(TF.metrics(now,mkT(true)).w60.abr===1);assert(TF.metrics(now,mkT(false)).w30.cvd<0);
  assert.equal(TF.metrics(now,new Map()),null);
});
t('score is null until the buffer covers the window',()=>{
  const now=1e6,m=new Map(Array.from({length:50},(_,i)=>[i,{t:now-i*100,q:.1,buy:true}])); // 5s of history only
  assert.equal(TF.metrics(now,m).score,null);
});

// ---- health ----
const feedOk={t:Date.now(),k:Array(200).fill(0),err:null};
t('healthy feed',()=>assert(HE.check({feed:feedOk,flow:{err:null},errs:{}}).ok));
t('binance unavailable -> not ok (no favorable signal)',()=>assert(!HE.check({feed:{...feedOk,err:'down'},flow:{err:null},errs:{}}).ok));
t('stale price feed -> not ok',()=>assert(!HE.check({feed:{...feedOk,t:Date.now()-60000},flow:{err:null},errs:{}}).ok));
t('Polymarket errors surface, not silently neutral',()=>{const h=HE.check({feed:feedOk,flow:{err:null},errs:{book:{t:Date.now(),msg:'timeout'}}});assert(h.ok&&h.status==='DEGRADED')});
t('Chainlink unavailable is stated, not hidden',()=>assert(HE.check({feed:feedOk,flow:{err:null},errs:{}}).issues.some(i=>i.src==='chainlink')));

// ---- signal manager ----
const A=(slug,pUp,end)=>({slug,h:5,end,pUp,engines:{price:pUp},modelVersion:'fusion-v1',risk:RISK.evaluate({...ok,fused:{pUp,agreement:1,conflict:false},marketUp:pUp>.5?.55:.45})});
t('ENTER needs to hold before it shows, and is withdrawn quickly',()=>{
  SG.reset();const T=1e9,end=T/1000+280,go=(ms,p)=>SG.step(T+ms,{5:A('c1',p,end)},true,[5]);
  go(0,.8);assert.equal(SG.current[5].action,'AVOID');go(2e3,.8);go(11e3,.8);assert.equal(SG.current[5].action,'AVOID');
  go(12e3,.8);assert.equal(SG.current[5].action,'ENTER');
  go(20e3,.52);assert.equal(SG.current[5].action,'ENTER');go(27e3,.52);assert.equal(SG.current[5].action,'AVOID');
});
t('stale data and rollover act immediately',()=>{
  SG.reset();const T=1e9;SG.step(T,{5:A('c1',.52,T/1000+100)},true,[5]);
  SG.step(T+1e3,{},false,[5]);assert(SG.current[5].risk.reasons.includes('DATA_STALE'));
  SG.step(T+2e3,{5:A('c2',.2,T/1000+400)},true,[5]);assert.equal(SG.current[5].slug,'c2');
});
t('signal never overstates: NO_SIGNAL has no direction',()=>{SG.reset();SG.step(1e9,{5:A('c1',.52,1e6+300)},true,[5]);assert.equal(SG.current[5].direction,null)});

// ---- ledger ----
const c={slug:'btc-updown-5m-1000',h:5,start:1000,end:1300,ref:90000};
t('duplicate signal record is rejected',()=>{
  const s={id:'x1',publishedAt:1,state:'FAVORABLE',direction:'UP',probabilityUp:.7,confidence:.7,risk:{reasons:[]},engines:{}};
  assert(LG.recordSignal(c,s));assert(!LG.recordSignal(c,s));
});
t('settlement is not double-applied and proxy is excluded from stats',()=>{
  LG.record(c,{pUp:.7,pick:'UP',state:'SIGNAL',secLeft:200,marketUp:.6,pRaw:.7});
  assert(LG.settleDue(c,'UP',1300e3+30e3,'PROXY'));assert(!LG.settleDue(c,'DOWN',1300e3+60e3,'polymarket'));
  assert.equal(LG.stats()['5m_early'].n,0);assert.equal(LG.proxyExcluded(),1);
  const c2={...c,slug:'btc-updown-5m-1300',start:1300,end:1600};LG.record(c2,{pUp:.7,pick:'UP',state:'SIGNAL',secLeft:200,marketUp:.6});
  LG.settleDue(c2,'UP',1600e3+30e3,'polymarket');const s=LG.stats()['5m_early'];assert.equal(s.n,1);assert.equal(s.accuracy,1);assert.equal(s.coverage,1);
});
const Q=await import('./quant.js');
const g=Q.rng(3),px=[90000];for(let i=0;i<239;i++)px.push(px.at(-1)*Math.exp((g()-.5)*.002));
const m=Q.models({k:px.map((c,i)=>({t:i,c})),px:px.at(-1)});
t('GARCH and HMM outputs are sane',()=>{assert(m.garch.alpha+m.garch.beta<1&&m.garch.avg(5)>0);assert(Math.abs(m.regime.probs.reduce((a,b)=>a+b)-1)<1e-6)});
t('Kalman follows a steady uptrend',()=>assert(Q.kalman(Array.from({length:60},(_,i)=>100*1.001**i)).trend>0));
t('Monte Carlo favours the side price is on',()=>{const run=ref=>Q.monteCarlo({price:90000,ref,secLeft:120,var1m:4e-7,regime:m.regime,rand:Q.rng(1)}).pUp;assert(run(89900)>.8&&run(90100)<.2&&Math.abs(run(90000)-.5)<.06)});
t('Bayes stays at the prior without data and learns with it',()=>{assert.deepEqual(Q.train(5,[]),Q.PRIOR);const x=Q.features(.5,1,0,0);assert(Q.train(5,Array(500).fill({x,y:1}))[2]>Q.PRIOR[2])});
const CF=await import('./confluence.js');
t('confluence: agreement scores, disagreement blocks',()=>{
  assert.equal(CF.score(5,{trend:.8,momentum:.8,flow:.8,kalman:.8}).signal,'STRONG UP');
  assert.equal(CF.score(5,{trend:.8,momentum:.8,flow:-.8,kalman:-.8}).signal,'NO SIGNAL');
});
t('confluence: no probability without history',()=>assert.equal(CF.probability(5,50,[]),null));
const TR=await import('./touch.js');
const reg={probs:[0,1,0],vars:[1,1,1],A:[[1,0,0],[0,1,0],[0,0,1]]};
const sm=(vol,seed)=>TR.simulate({mid:.5,secLeft:300,sigmaMkt:6e-4,var1m:(6e-4*vol)**2,regime:reg,spread:0,rand:Q.rng(seed)}).p;
t('touch: four outcomes sum to 1, calmer than the market expects means fewer double touches',()=>{const a=sm(.6,2),b=sm(1.6,2);assert(Math.abs(a.up+a.dn+a.both+a.none-1)<1e-9);assert(a.both<b.both)});
t('touch: forecast is frozen and a double touch is recorded',()=>{
  const c={slug:'t1',h:5,start:1000,end:1300,midUp:.5,spread:.02,upBid:.49,dnBid:.49,upAsk:.51,dnAsk:.51,bookT:1001e3};
  const a={c,now:1001e3,sigmaMkt:6e-4,var1m:3.6e-7,regime:reg,drift:0,healthy:true},f=TR.forecast(a);
  assert.strictEqual(TR.forecast({...a,var1m:1}),f);
  for(let i=1;i<=60;i++){c.bookT=1001e3+i*3e3;c.upBid=i<30?.29:.7;c.dnBid=i<30?.7:.29;TR.observe(c,c.bookT)}
  TR.close(1301e3);assert.equal(f.out,'both');
});
console.log(`\n${n} tests passed`);
