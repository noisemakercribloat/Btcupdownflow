// Prediction ledger: freezes an early + final prediction per contract, settles it, scores vs market.
import fs from 'node:fs';
import path from 'node:path';
// On Railway, mount a volume and set DATA_DIR to its mount path (e.g. /data) so the ledger survives deploys.
const DIR=process.env.DATA_DIR||new URL('../data',import.meta.url).pathname;fs.mkdirSync(DIR,{recursive:true});
const F=path.join(DIR,'ledger.json');
let L={};try{L=JSON.parse(fs.readFileSync(F))}catch{}
const save=()=>{fs.writeFileSync(F+'.tmp',JSON.stringify(L));fs.renameSync(F+'.tmp',F)};
export function record(c,p){
  if(p.pUp==null||c.ref==null)return;
  const e=L[c.slug]||(L[c.slug]={slug:c.slug,h:c.h,start:c.start,end:c.end,ref:c.ref});
  const snap={t:Date.now(),secLeft:p.secLeft,pUp:p.pUp,pick:p.pick,state:p.state,marketUp:p.marketUp,w:p.w?{adj:{up:p.w.upLiq,dn:p.w.downLiq,both:p.w.both},base:{up:p.w.base.upLiq,dn:p.w.base.downLiq,both:p.w.base.both}}:null};
  if(!e.early&&p.state!=='PRE-MARKET'){e.early=snap;save()}
  if(p.secLeft>=20&&p.secLeft<=90&&!e.late){e.late=snap;save()}      // checkpoint ~1 min before expiry
}
export function settleDue(c,outcome,now=Date.now()){
  const e=L[c.slug];if(!e||e.outcome||now<c.end*1000+20000)return false;
  e.outcome=outcome;e.settledAt=now;save();return true;
}
export const pending=()=>Object.values(L).filter(e=>!e.outcome);
export function stats(){
  const out={};
  for(const h of[5,15])for(const k of['early','late']){
    const r=Object.values(L).filter(e=>e.h===h&&e.outcome&&e[k]);
    const y=e=>e.outcome==='UP'?1:0,n=r.length,sig=r.filter(e=>e[k].state==='SIGNAL'),mk=r.filter(e=>e[k].marketUp!=null);
    out[`${h}m_${k}`]={n,accuracy:n?r.filter(e=>e[k].pick===e.outcome).length/n:null,
      brierModel:n?r.reduce((s,e)=>s+(e[k].pUp-y(e))**2,0)/n:null,
      brierMarket:mk.length?mk.reduce((s,e)=>s+(e[k].marketUp-y(e))**2,0)/mk.length:null,
      signals:sig.length,signalAccuracy:sig.length?sig.filter(e=>e[k].pick===e.outcome).length/sig.length:null};
  }
  return out;
}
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
