// Market scanner + contract intelligence for Polymarket BTC Up/Down 5m / 15m.
const GAMMA='https://gamma-api.polymarket.com',CLOB='https://clob.polymarket.com';
const pj=x=>typeof x==='string'?JSON.parse(x):x;
export const HORIZONS=[5,15];
export const contracts=new Map(); // slug -> contract
export const errs={lookup:null,book:null,mid:null,settle:null}; // last structured error per call type
const fail=(k,c,e)=>{errs[k]={t:Date.now(),slug:c?.slug,msg:String(e?.message||e)}};

export function slug(h,start){return `btc-updown-${h}m-${start}`}

async function lookup(c){
  c.tried=Date.now();
  try{
    const j=await(await fetch(`${GAMMA}/events?slug=${c.slug}`,{signal:AbortSignal.timeout(5000)})).json();
    const m=j?.[0]?.markets?.[0];if(!m)return;
    const ids=pj(m.clobTokenIds),outs=pj(m.outcomes),ui=outs.findIndex(o=>/up/i.test(o));
    c.up=ids[ui<0?0:ui];c.dn=ids[ui===1?0:1];
    // Contract intelligence: keep the rules text and flag the resolution source.
    c.question=m.question;c.rules=(m.description||j[0].description||'').slice(0,600);
    c.resolutionSource=m.resolutionSource||(/chainlink/i.test(c.rules)?'Chainlink BTC/USD':/binance/i.test(c.rules)?'Binance BTC/USDT':'unknown');
    c.endISO=m.endDate;c.found=true;
  }catch(e){fail('lookup',c,e)}
}
const cl=(x,a=-1,b=1)=>Math.max(a,Math.min(b,x));
function track(c,mid){ // remember the extremes the UP price actually touched (30c check) + short history
  c.midUp=mid;c.midT=Date.now();c.minUp=Math.min(c.minUp??1,mid);c.maxUp=Math.max(c.maxUp??0,mid);
  (c.hist||(c.hist=[])).push({t:c.midT,mid});if(c.hist.length>150)c.hist.shift();
}
// Real money on the books: $ resting within 10c of each book's mid. Money leaning UP = bids on UP + asks on DOWN.
const dep=(a,m)=>a.filter(x=>Math.abs(+x.price-m)<=.10).reduce((t,x)=>t+ +x.price*+x.size,0);
async function pollBook(c){
  try{
    const [u,d]=await Promise.all([c.up,c.dn].map(t=>fetch(`${CLOB}/book?token_id=${t}`,{signal:AbortSignal.timeout(3000)}).then(r=>r.json())));
    const bb=Math.max(...u.bids.map(x=>+x.price)),ba=Math.min(...u.asks.map(x=>+x.price));
    if(!isFinite(bb)||!isFinite(ba))return pollMid(c);
    const mid=(bb+ba)/2,dm=1-mid,upBid=dep(u.bids,mid),upAsk=dep(u.asks,mid),dnBid=dep(d.bids,dm),dnAsk=dep(d.asks,dm);
    const up=upBid+dnAsk,dn=upAsk+dnBid;
    c.spread=ba-bb;c.upBid=bb;c.upAsk=ba;
    c.dnBid=Math.max(0,...d.bids.map(x=>+x.price));c.dnAsk=Math.min(1,...d.asks.map(x=>+x.price));c.sent={imb:up+dn?(up-dn)/(up+dn):0,depth:up+dn};track(c,mid);c.bookT=Date.now();
  }catch(e){fail('book',c,e)}
}
// Sentiment score in [-1,1]: + = money/momentum leaning UP. Blends book imbalance with the last ~30s move of the market price.
export function sentiment(c){
  const h=c.hist||[];if(!h.length||!c.sent)return null;
  const now=h.at(-1),old=h.find(x=>now.t-x.t<=35000)||h[0],mom=now.mid-old.mid;
  return{score:cl(.5*c.sent.imb+.5*cl(mom/.06)),imb:c.sent.imb,mom,spread:c.spread,depth:c.sent.depth};
}
async function pollMid(c){
  try{
    const r=await(await fetch(`${CLOB}/midpoint?token_id=${c.up}`,{signal:AbortSignal.timeout(3000)})).json();
    if(r?.mid!=null)track(c,+r.mid)
  }catch(e){fail('mid',c,e)}
}
async function settleFromGamma(c){
  try{
    const j=await(await fetch(`${GAMMA}/events?slug=${c.slug}`,{signal:AbortSignal.timeout(5000)})).json();
    const m=j?.[0]?.markets?.[0];if(!m)return null;
    const outs=pj(m.outcomes),pr=pj(m.outcomePrices).map(Number),i=pr.findIndex(p=>p>=.99);
    return i<0?null:(/up/i.test(outs[i])?'UP':'DOWN');
  }catch(e){fail('settle',c,e);return null}
}
export {settleFromGamma};

// Ensure the current window plus the next two upcoming windows are tracked for each horizon.
export function scan(now=Date.now()){
  const out=[];
  for(const h of HORIZONS){
    const len=h*60,cur=Math.floor(now/1000/len)*len;
    for(const k of [-1,0,1,2]){
      const start=cur+k*len,s=slug(h,start);
      let c=contracts.get(s);
      if(!c){c={slug:s,h,start,end:start+len,found:false,tried:0};contracts.set(s,c)}
      if(!c.found&&now-c.tried>(k>0?15000:3000))lookup(c);
      if(c.found&&k>=0&&k<=1&&now-(c.midT||0)>3000)(k===0?pollBook:pollMid)(c);
      out.push(c);
    }
  }
  for(const [s,c] of contracts)if(c.end*1000<now-3600e3)contracts.delete(s);
  return out;
}
