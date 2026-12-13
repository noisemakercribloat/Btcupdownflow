// Prediction ledger: freezes an early + final prediction per contract, records every published signal, settles it,
// scores accuracy and Brier vs Polymarket's price. Settlements carry provenance: 'polymarket' (authoritative) or
// 'PROXY' (Binance candle fallback) - proxy results are kept but excluded from the performance statistics.
import fs from 'node:fs';
import path from 'node:path';
// On Railway, mount a volume and set DATA_DIR to its mount path (e.g. /data) so the ledger survives deploys.
const DIR=process.env.DATA_DIR||new URL('../data',import.meta.url).pathname;fs.mkdirSync(DIR,{recursive:true});
const F=path.join(DIR,'ledger.json');
let L={};try{L=JSON.parse(fs.readFileSync(F))}catch{}
const save=()=>{fs.writeFileSync(F+'.tmp',JSON.stringify(L));fs.renameSync(F+'.tmp',F)};
const entry=c=>L[c.slug]||(L[c.slug]={slug:c.slug,h:c.h,start:c.start,end:c.end,ref:c.ref});
export function record(c,p){
  if(p.pUp==null||c.ref==null)return;
  const e=entry(c);
  const snap={t:Date.now(),secLeft:p.secLeft,pUp:p.pUp,pick:p.pick,state:p.state,marketUp:p.marketUp,
    pRaw:p.pRaw??null,pFused:p.pFused??null,engines:p.engines??null,q:p.q?{pUp:p.q.pUp,x:p.q.x}:null,modelVersion:p.modelVersion??null,
    w:p.w?{adj:{up:p.w.upLiq,dn:p.w.downLiq,both:p.w.both},base:{up:p.w.base.upLiq,dn:p.w.base.downLiq,both:p.w.base.both}}:null};
  if(!e.mid&&p.secLeft<=c.h*30&&p.secLeft>90){e.mid=snap;save()}       // halfway checkpoint, used for training
  if(!e.early&&p.state!=='PRE-MARKET'){e.early=snap;save()}
  if(p.secLeft>=20&&p.secLeft<=90&&!e.late){e.late=snap;save()}      // checkpoint ~1 min before expiry
}
// Frozen audit record of each published signal (deduped by signal id).
export function recordSignal(c,s){
  if(!c||!s||c.ref==null)return false;
  const e=entry(c),a=e.signals||(e.signals=[]);
  if(a.some(x=>x.id===s.id))return false;
  a.push({id:s.id,t:s.publishedAt,state:s.state,direction:s.direction,pUp:s.probabilityUp,confidence:s.confidence,reasons:s.risk.reasons,
    modelVersion:s.modelVersion,calibrationVersion:s.calibrationVersion,engines:s.engines,referenceSource:s.referenceSource});
  if(a.length>60)a.shift();save();return true;
}
export function settleDue(c,outcome,now=Date.now(),source='polymarket'){
  const e=L[c.slug];if(!e||e.outcome||now<c.end*1000+20000)return false;
  e.outcome=outcome;e.source=source==='polymarket'?'polymarket':'PROXY';e.settledAt=now;save();return true;
}
export const pending=()=>Object.values(L).filter(e=>!e.outcome);
const auth=e=>e.outcome&&e.source!=='PROXY';
export function stats(){
  const out={};
  for(const h of[5,15])for(const k of['early','late']){
    const r=Object.values(L).filter(e=>e.h===h&&auth(e)&&e[k]);
    const y=e=>e.outcome==='UP'?1:0,n=r.length,sig=r.filter(e=>e[k].state==='SIGNAL'),mk=r.filter(e=>e[k].marketUp!=null);
    out[`${h}m_${k}`]={n,accuracy:n?r.filter(e=>e[k].pick===e.outcome).length/n:null,
      brierModel:n?r.reduce((s,e)=>s+(e[k].pUp-y(e))**2,0)/n:null,
      brierMarket:mk.length?mk.reduce((s,e)=>s+(e[k].marketUp-y(e))**2,0)/mk.length:null,
      signals:sig.length,signalAccuracy:sig.length?sig.filter(e=>e[k].pick===e.outcome).length/sig.length:null,
      coverage:n?sig.length/n:null,noSignalRate:n?1-sig.length/n:null};
  }
  return out;
}
export const proxyExcluded=()=>Object.values(L).filter(e=>e.outcome&&e.source==='PROXY').length;
// Performance of what was actually PUBLISHED (the last signal published for each settled contract).
export function publishedStats(){
  const out={};
  for(const h of[5,15]){
    // first ENTER counts, even if it was later withdrawn
    const r=Object.values(L).filter(e=>e.h===h&&auth(e)&&e.signals?.length).map(e=>({e,s:e.signals.find(s=>s.state==='FAVORABLE')||e.signals.at(-1)}));
    const fav=r.filter(x=>x.s.state==='FAVORABLE'),n=r.length;
    out[h+'m']={n,enter:fav.length,coverage:n?fav.length/n:null,
      enterAccuracy:fav.length?fav.filter(x=>x.s.direction===x.e.outcome).length/fav.length:null,
      avoidRate:n?r.filter(x=>x.s.state==='NO_SIGNAL').length/n:null};
  }
  return out;
}
// Raw fused probabilities vs outcomes, for calibration.
export const calibrationPairs=h=>Object.values(L).filter(e=>e.h===h&&auth(e)&&e.mid?.pRaw!=null)
  .map(e=>({p:e.mid.pRaw,y:e.outcome==='UP'?1:0,start:e.start,end:e.end}));
export const recent=(n=40)=>Object.values(L).filter(e=>e.outcome).sort((a,b)=>b.end-a.end).slice(0,n);

// Did the sentiment-adjusted 30c-touch forecast beat the chart-only one? (lower Brier = better)
export function touchStats(){
  const out={};
  for(const h of[5,15]){
    const r=Object.values(L).filter(e=>e.h===h&&e.touch&&e.early?.w);let b=0,a=0,n=0;
    for(const e of r)for(const[k,t]of[['up',e.touch.up],['dn',e.touch.dn]]){b+=(e.early.w.base[k]-t)**2;a+=(e.early.w.adj[k]-t)**2;n++}
    out[h+'m']={n:r.length,brierChartOnly:n?b/n:null,brierWithSentiment:n?a/n:null};
  }
  return out;
}
// Quant engine: training rows and a head-to-head Brier score on the same contracts.
const settled=h=>Object.values(L).filter(e=>e.h===h&&auth(e));
export const quantRows=h=>settled(h).sort((a,b)=>a.end-b.end).slice(-2000).flatMap(e=>[e.mid,e.late].filter(s=>s?.q).map(s=>({x:s.q.x,y:e.outcome==='UP'?1:0})));
export function quantStats(){
  const out={};
  for(const h of[5,15]){
    const r=settled(h).filter(e=>e.mid?.q),y=e=>e.outcome==='UP'?1:0,b=f=>r.length?r.reduce((s,e)=>s+(f(e)-y(e))**2,0)/r.length:null;
    const m=r.filter(e=>e.mid.marketUp!=null);
    out[h+'m']={n:r.length,brierQuant:b(e=>e.mid.q.pUp),brierCurrent:b(e=>e.mid.pUp),brierMarket:m.length?m.reduce((s,e)=>s+(e.mid.marketUp-y(e))**2,0)/m.length:null};
  }
  return out;
}
