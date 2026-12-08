// Market scanner + contract intelligence for Polymarket BTC Up/Down 5m / 15m.
const GAMMA='https://gamma-api.polymarket.com',CLOB='https://clob.polymarket.com';
const pj=x=>typeof x==='string'?JSON.parse(x):x;
export const HORIZONS=[5,15];
export const contracts=new Map(); // slug -> contract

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
  }catch{}
}
async function pollMid(c){
  try{
    const r=await(await fetch(`${CLOB}/midpoint?token_id=${c.up}`,{signal:AbortSignal.timeout(3000)})).json();
    if(r?.mid!=null){c.midUp=+r.mid;c.midT=Date.now()}
  }catch{}
}
async function settleFromGamma(c){
  try{
    const j=await(await fetch(`${GAMMA}/events?slug=${c.slug}`,{signal:AbortSignal.timeout(5000)})).json();
    const m=j?.[0]?.markets?.[0];if(!m)return null;
    const outs=pj(m.outcomes),pr=pj(m.outcomePrices).map(Number),i=pr.findIndex(p=>p>=.99);
    return i<0?null:(/up/i.test(outs[i])?'UP':'DOWN');
  }catch{return null}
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
      if(c.found&&k>=0&&k<=1&&now-(c.midT||0)>3000)pollMid(c);
      out.push(c);
    }
  }
  for(const [s,c] of contracts)if(c.end*1000<now-3600e3)contracts.delete(s);
  return out;
}
