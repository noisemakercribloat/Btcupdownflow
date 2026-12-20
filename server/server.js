import http from 'node:http';import fs from 'node:fs';import path from 'node:path';
import {feed,refresh} from './data.js';import {scan,settleFromGamma,sentiment,errs as pmErrs} from './polymarket.js';
import {indicators,predict,whipsaw} from './model.js';import * as ledger from './ledger.js';import * as qwen from './qwen.js';import * as SM from './sentiment.js';
import * as TF from './tradeflow.js';import * as FU from './fusion.js';import * as CAL from './calibration.js';import * as RISK from './risk.js';
import * as SG from './signal.js';import * as HEALTH from './health.js';import {chart,RANGES} from './chart.js';
import * as Q from './quant.js';
import * as CF from './confluence.js';
import * as TR from './touch.js';
const tried=new Map();
const ROOT=path.resolve(new URL('..',import.meta.url).pathname),state={markets:[],t:0,health:null,analyses:{}};
const kl=(t)=>feed.k.find(x=>x.t===t*1000);
const clamp=(x,a=-1,b=1)=>Math.max(a,Math.min(b,x));
let lastCal=0;

async function tick(){
  await Promise.all([refresh(),TF.refreshFlow()]);
  const now=Date.now(),cs=scan(now);
  const H=HEALTH.check({feed,flow:TF.flow,errs:pmErrs,now});state.health=H;
  if(!H.ok){SG.step(now,{},false);return}   // critical feed problem: published signals drop to NO_SIGNAL immediately
  const I=indicators(feed),V=SM.view(now),flowM=TF.metrics(now);
  if(now-lastCal>600e3){lastCal=now;for(const h of[5,15]){CAL.train(h,ledger.calibrationPairs(h));Q.train(h,ledger.quantRows(h))}}
  const QM=Q.models(feed);
  const analyses={};
  state.markets=cs.filter(c=>c.start*1000>now-c.h*60e3&&c.start*1000<now+2*c.h*60e3).map(c=>{
    const live=now>=c.start*1000&&now<c.end*1000;
    if(live&&c.ref==null){const o=kl(c.start-60);if(o)c.ref=(o.o+o.c)/2}  // proxy: Binance mean of the 60s before start (Chainlink TWAP-60s)
    const secLeft=Math.round((c.end*1000-now)/1000),upcoming=now<c.start*1000;
    const mkt=c.midUp!=null&&now-c.midT<15000?c.midUp:null;
    const p=predict({ref:upcoming?null:c.ref,I,secLeft:upcoming?c.h*60:secLeft,windowSec:c.h*60,marketUp:mkt,candleOpen:kl(c.end-60)?.o,dataAgeMs:now-feed.t});
    const sent=live?sentiment(c):null,fc=c.h===5?V.fc5:V.fc15;
    const w=live?whipsaw({I,ref:c.ref,secLeft,midUp:mkt,drift:V.now??sent?.score??0,drift2:fc?.f??0}):null;
    let A=null;
    if(live){
      // Multi-engine fusion -> calibration -> risk governor. The baseline `p` stays untouched as the benchmark.
      const fl=FU.flowEngine(I,flowM),F=FU.fuse({price:FU.priceEngine(p),flow:fl.p,sentiment:FU.sentimentEngine(fc),timeFrac:clamp(secLeft/(c.h*60),0,1)});
      const cal=CAL.apply(c.h,F.pUp),pCal=cal.p;
      const R=RISK.evaluate({fused:F.pUp==null?null:{...F,pUp:pCal},calibrated:cal.calibrated,ref:c.ref,secLeft,dataAgeMs:now-feed.t,marketUp:mkt,
        spread:c.spread??null,depth:sent?.depth??null,regime:I.regime,both:w?.both??null,feedOk:H.ok});
      A={slug:c.slug,h:c.h,end:c.end,secLeft,pUp:pCal,pRaw:F.pUp,engines:Object.fromEntries(Object.entries(F.engines).filter(([,v])=>v!=null).map(([k,v])=>[k,+v.toFixed(4)])),
        agreement:F.agreement,conflict:F.conflict,risk:R,calibrationVersion:cal.version,modelVersion:FU.MODEL_VERSION,flowUsedTrades:fl.usedTrades};
      analyses[c.h]=A;
      const q=c.ref==null||secLeft<5?null:Q.analyse({m:QM,h:c.h,price:I.px,ref:c.ref,secLeft,candleOpen:kl(c.end-60)?.o,flow:fl.score,sentiment:fc?.f});
      A.quant=q;
      ledger.record(c,{...p,w,pRaw:A.pRaw,pFused:pCal,q,engines:A.engines,modelVersion:A.modelVersion});
    }
    return{slug:c.slug,h:c.h,start:c.start,end:c.end,status:live?'LIVE':'UPCOMING',found:c.found,question:c.question,
      resolutionSource:c.resolutionSource,rules:c.rules,w,sent,smooth:V.now,gap:mkt!=null&&p.pUp!=null?p.pUp-mkt:null,fused:A,...p};
  }).sort((a,b)=>a.start-b.start||a.h-b.h);
  state.analyses=analyses;
  state.terminalMarkets=cs.filter(c=>c.up&&c.dn&&c.end*1000>now-5000&&c.start*1000<now+2*c.h*60e3).map(c=>({slug:c.slug,h:c.h,start:c.start,end:c.end,ref:c.ref??null,up:c.up,dn:c.dn}));  // token ids for terminal.html websockets
  // Published signals: change only when checks hold (or at once on rollover / stale data) and are frozen into the ledger.
  for(const s of SG.step(now,analyses,true)){const c=cs.find(x=>x.slug===s.slug);if(c)ledger.recordSignal(c,s)}
  state.indicators={price:I.px,rsi:I.rsi,macd:I.macd,ema9:I.ema9,ema21:I.ema21,vwap:I.vwap,volDelta:I.volDelta,obi:I.obi,sigma1m:I.sigma,regime:I.regime,
    flow:flowM?{score:flowM.score,abr30:flowM.w30.abr,abr60:flowM.w60.abr,cvd30:flowM.w30.cvd,volAccel:flowM.volAccel,tradesPerSec:flowM.tradesPerSec,coverageSec:flowM.coverageSec}:null};
  const ls=state.markets.filter(m=>m.status==='LIVE'&&m.sent);
  SM.feed(ls.length?ls.reduce((t,m)=>t+m.sent.score,0)/ls.length:null,I.px,now);state.sentiment=SM.view(now);
  const cv={},K=feed.k;
  for(const h of[5,15]){
    const v=CF.score(h,CF.categories({K,px:I.px,I,flow:flowM?.score,kalman:QM.kalman.strength}),{panic:QM.regime.p.panic,stale:now-feed.t>15000});
    CF.track(h,v,I.px,now,Math.sign(I.px-K.at(-1-h).c));
    cv[h+'m']={...v,probability:CF.probability(h,v.score),expectedMovePct:Math.sqrt(QM.garch.avg(h)*h)*100,record:CF.stats(h)};
  }
  state.confluence=cv;
  const touch={},rho=TR.persistence(QM.closes);
  for(const c of cs)if(now>=c.start*1000&&now<c.end*1000){
    const var1m=QM.garch.avg(c.h),p=QM.regime.p,k=QM.kalman;
    const rec=TR.forecast({c,now,sigmaMkt:I.sigma,var1m,drift:Math.abs(k.strength)>1?k.trend*.5:0,healthy:H.ok,
      regime:{...QM.regime,label:p.panic>.5?'PANIC':rho>.1?'TRENDING':rho<-.1?'CHOPPY':'MIXED'}});
    TR.observe(c,now);
    touch[c.h+'m']={forecast:rec,end:c.end,live:{upAsk:c.upAsk??null,upBid:c.upBid??null,dnAsk:c.dnAsk??null,dnBid:c.dnBid??null,ageMs:c.bookT?now-c.bookT:null},record:TR.stats(c.h)};
  }
  TR.close(now);state.touch=touch;
  state.t=now;qwen.maybeRun(state);
  // Settle from Polymarket, retrying for an hour. Only then fall back to the Binance PROXY.
  for(const e of ledger.pending()){
    const age=now-e.end*1000;if(age<20000||age>864e5||now-(tried.get(e.slug)||0)<15000)continue;
    tried.set(e.slug,now);
    let o=await settleFromGamma(e),src='polymarket';
    if(!o&&age>36e5){const x=kl(e.start),y=kl(e.end-60);if(x&&y){o=y.c>=x.o?'UP':'DOWN';src='PROXY'}}
    if(o){const c=cs.find(v=>v.slug===e.slug);if(c)e.touch={up:(c.minUp??1)<=.30,dn:(c.maxUp??0)>=.70};ledger.settleDue(e,o,now,src);tried.delete(e.slug)}
  }
}
setInterval(()=>tick().catch(e=>{state.tickError=e.message}),2000);tick().catch(e=>{state.tickError=e.message});

// ---- Dashboard payload: the frontend only displays decisions made here; it never calculates predictions. ----
function signalsView(now=Date.now()){
  const H=state.health||{ok:false,status:'OFFLINE',issues:[]},sigs={};
  for(const h of[5,15]){
    let s=SG.current[h]||null;
    if(s&&now>=s.expiresAt&&!s.invalidated)s={...s,state:'NO_SIGNAL',action:'AVOID',direction:null,risk:{...s.risk,approved:false,reasons:['EXPIRED']}};
    sigs[h+'m']=s;
  }
  const arr=Object.values(sigs).filter(Boolean),best=arr.slice().sort((a,b)=>b.confidence-a.confidence)[0];
  const sc=state.sentiment?.now,fl=state.indicators?.flow?.score,lean=sc!=null?sc:fl;
  const sentiment=lean==null?null:lean>=.15?'Bullish':lean<=-.15?'Bearish':'Neutral';
  const order={Low:0,Moderate:1,High:2},risk=arr.length?arr.reduce((m,s)=>order[s.risk.level]>order[m]?s.risk.level:m,'Low'):null;
  const quant=Object.fromEntries(Object.entries(state.analyses).map(([h,a])=>[h+'m',a.quant]));
  return{touch:state.touch||{},quant,confluence:H.ok?state.confluence:null,now,updatedAt:state.t,nextUpdateAt:sigs['5m']?.expiresAt??null,
    health:{ok:H.ok,status:H.status,feedAgeMs:H.feedAgeMs},price:state.indicators?.price??null,signals:sigs,
    summary:{confidence:best?best.confidence:null,sentiment,sentimentScore:lean??null,risk}};
}
const MIME={'.html':'text/html','.js':'text/javascript','.css':'text/css'};
let ARB=null;
if(process.env.ARB_PAPER==='1')import('../arb/paper.js').then(m=>m.start({base:'http://127.0.0.1:'+(process.env.PORT||3000)})).then(a=>{ARB=a}).catch(e=>console.error('[arb] not started:',e.message));
const server=http.createServer(async(q,r)=>{
  const u=new URL(q.url,'http://x');r.setHeader('Access-Control-Allow-Origin','*');
  const json=(o,code=200)=>{r.statusCode=code;r.setHeader('Content-Type','application/json');r.setHeader('Cache-Control','no-store');r.end(JSON.stringify(o))};
  const P=u.pathname;
  // Existing endpoints (kept for compatibility)
  if(P==='/api/state')return json({...state,insight:qwen.insight,feedAgeMs:Date.now()-feed.t,feedError:feed.err});
  if(P==='/api/ledger')return json({stats:ledger.stats(),touch:ledger.touchStats(),recent:ledger.recent(60)});
  // New endpoints
  if(P==='/api/arb/status')return json(ARB?ARB.status():{off:true});
  if(P==='/api/arb/ledger')return json(ARB?ARB.ledger(Number(u.searchParams.get('n'))||60):[]);
  if(P==='/api/arb/control')return(q.method==='POST'&&ARB&&process.env.ARB_TOKEN&&u.searchParams.get('token')===process.env.ARB_TOKEN)?json(ARB.control(u.searchParams.get('action'))):json({error:'forbidden'},403);
  if(P==='/api/terminal/markets')return json({markets:state.terminalMarkets||[]});
  if(P==='/api/signals')return json(signalsView());
  if(P==='/api/signals/history')return json({signals:SG.history.slice(0,Number(u.searchParams.get('n'))||50)});
  if(P==='/api/health')return json({...(state.health||{ok:false,status:'OFFLINE',issues:[]}),polymarketErrors:pmErrs,tradeflowAgeMs:TF.flow.t?Date.now()-TF.flow.t:null});
  if(P==='/api/engines')return json({weights:FU.WEIGHTS,modelVersion:FU.MODEL_VERSION,live:state.analyses,flow:state.indicators?.flow??null,calibration:CAL.models});
  if(P==='/api/performance')return json({stats:ledger.stats(),published:ledger.publishedStats(),proxyExcluded:ledger.proxyExcluded(),touch:ledger.touchStats(),calibration:CAL.models});
  if(P==='/api/markets')return json({markets:state.markets.map(m=>({slug:m.slug,h:m.h,start:m.start,end:m.end,status:m.status,found:m.found,question:m.question,resolutionSource:m.resolutionSource,marketUp:m.marketUp,pUp:m.pUp}))});
  if(P==='/api/touch')return json({current:state.touch||{},stats:{'5m':TR.stats(5),'15m':TR.stats(15)}});
  if(P==='/api/confluence')return json(state.confluence||{});
  if(P==='/api/quant')return json({live:Object.fromEntries(Object.entries(state.analyses).map(([h,a])=>[h+'m',a.quant])),weights:Q.weights,score:ledger.quantStats(),mode:'shadow'});
  if(P==='/api/models')return json({baseline:{id:'baseline-v1',status:'baseline'},production:{id:FU.MODEL_VERSION,status:'production',note:'Candidate/promotion workflow and backtesting are not implemented yet.'}});
  if(P==='/api/chart'){const c=await chart(u.searchParams.get('range')||'1h');return c?json(c):json({error:'range must be one of '+Object.keys(RANGES).join(', ')},400)}
  const f=path.join(ROOT,P==='/'?'index.html':P);
  if(!f.startsWith(ROOT)||f.includes('/server/')||f.includes('/data/')||!fs.existsSync(f)||fs.statSync(f).isDirectory()){r.statusCode=404;return r.end('Not found')}
  r.setHeader('Content-Type',MIME[path.extname(f)]||'text/plain');fs.createReadStream(f).pipe(r);
});
server.listen(process.env.PORT||3000,()=>console.log('Listening on',process.env.PORT||3000));
