import http from 'node:http';import fs from 'node:fs';import path from 'node:path';
import {feed,refresh} from './data.js';import {scan,settleFromGamma,sentiment} from './polymarket.js';
import {indicators,predict,whipsaw} from './model.js';import * as ledger from './ledger.js';import * as qwen from './qwen.js';import * as SM from './sentiment.js';
const ROOT=path.resolve(new URL('..',import.meta.url).pathname),state={markets:[],t:0};
const kl=(t)=>feed.k.find(x=>x.t===t*1000);

async function tick(){
  await refresh();
  const now=Date.now(),cs=scan(now);
  if(feed.err||feed.k.length<130)return;
  const I=indicators(feed);
  const V=SM.view(now);
  state.markets=cs.filter(c=>c.start*1000>now-c.h*60e3&&c.start*1000<now+2*c.h*60e3).map(c=>{
    const live=now>=c.start*1000&&now<c.end*1000;
    if(live&&c.ref==null){const o=kl(c.start-60);if(o)c.ref=(o.o+o.c)/2}  // proxy: Binance mean of the 60s before start (Chainlink TWAP-60s)
    const secLeft=Math.round((c.end*1000-now)/1000),upcoming=now<c.start*1000;
    const mkt=c.midUp!=null&&now-c.midT<15000?c.midUp:null;
    const p=predict({ref:upcoming?null:c.ref,I,secLeft:upcoming?c.h*60:secLeft,windowSec:c.h*60,marketUp:mkt,candleOpen:kl(c.end-60)?.o,dataAgeMs:now-feed.t});
    const sent=live?sentiment(c):null,w=live?whipsaw({I,ref:c.ref,secLeft,midUp:mkt,drift:V.now??sent?.score??0,drift2:(c.h===5?V.fc5:V.fc15)?.f??0}):null;
    if(live)ledger.record(c,{...p,w});
    return{slug:c.slug,h:c.h,start:c.start,end:c.end,status:live?'LIVE':'UPCOMING',found:c.found,question:c.question,
      resolutionSource:c.resolutionSource,rules:c.rules,w,sent,smooth:V.now,gap:mkt!=null&&p.pUp!=null?p.pUp-mkt:null,...p};
  }).sort((a,b)=>a.start-b.start||a.h-b.h);
  state.indicators={price:I.px,rsi:I.rsi,macd:I.macd,ema9:I.ema9,ema21:I.ema21,vwap:I.vwap,volDelta:I.volDelta,obi:I.obi,sigma1m:I.sigma,regime:I.regime};
  const ls=state.markets.filter(m=>m.status==='LIVE'&&m.sent);
  SM.feed(ls.length?ls.reduce((t,m)=>t+m.sent.score,0)/ls.length:null,I.px,now);state.sentiment=SM.view(now);
  state.t=now;qwen.maybeRun(state);
  // Settle finished contracts: prefer Polymarket's own result, fall back to Binance candle open vs close.
  for(const c of cs)if(c.end*1000<now-20000){
    const e=ledger.pending().find(x=>x.slug===c.slug);if(!e)continue;
    let o=await settleFromGamma(c),src='polymarket';
    if(!o){const a=kl(c.start),b=kl(c.end-60);if(a&&b){o=b.c>=a.o?'UP':'DOWN';src='binance-proxy'}}
    if(o){e.touch={up:(c.minUp??1)<=.30,dn:(c.maxUp??0)>=.70};ledger.settleDue(c,o,now)}
  }
}
setInterval(()=>tick().catch(()=>{}),2000);tick();

const MIME={'.html':'text/html','.js':'text/javascript','.css':'text/css'};
http.createServer((q,r)=>{
  const u=new URL(q.url,'http://x');r.setHeader('Access-Control-Allow-Origin','*');
  const json=o=>{r.setHeader('Content-Type','application/json');r.end(JSON.stringify(o))};
  if(u.pathname==='/api/state')return json({...state,insight:qwen.insight,feedAgeMs:Date.now()-feed.t,feedError:feed.err});
  if(u.pathname==='/api/ledger')return json({stats:ledger.stats(),touch:ledger.touchStats(),recent:ledger.recent(60)});
  const f=path.join(ROOT,u.pathname==='/'?'index.html':u.pathname);
  if(!f.startsWith(ROOT)||f.includes('/server/')||f.includes('/data/')||!fs.existsSync(f)||fs.statSync(f).isDirectory()){r.statusCode=404;return r.end('Not found')}
  r.setHeader('Content-Type',MIME[path.extname(f)]||'text/plain');fs.createReadStream(f).pipe(r);
}).listen(process.env.PORT||3000,()=>console.log('Listening on',process.env.PORT||3000));
