// Live BTC data: 1m candles (with taker-buy volume) + order book from Binance (REST poll, no deps).
const H=['https://api.binance.com','https://data-api.binance.vision'];
export async function jget(p){for(const h of H){try{const r=await fetch(h+p,{signal:AbortSignal.timeout(4000)});if(r.ok)return await r.json()}catch{}}throw new Error('Binance unreachable')}
export const feed={k:[],px:null,obi:0,t:0,err:null};
export async function refresh(){
  try{
    const [k,d]=await Promise.all([jget('/api/v3/klines?symbol=BTCUSDT&interval=1m&limit=240'),jget('/api/v3/depth?symbol=BTCUSDT&limit=50')]);
    feed.k=k.map(x=>({t:x[0],o:+x[1],h:+x[2],l:+x[3],c:+x[4],v:+x[5],tb:+x[9]}));
    const b=d.bids.map(x=>[+x[0],+x[1]]),a=d.asks.map(x=>[+x[0],+x[1]]),mid=(b[0][0]+a[0][0])/2;
    // Order-book imbalance within 0.1% of mid: +1 all bids, -1 all asks.
    const B=b.filter(x=>x[0]>=mid*.999).reduce((s,x)=>s+x[1],0),A=a.filter(x=>x[0]<=mid*1.001).reduce((s,x)=>s+x[1],0);
    feed.obi=B+A?(B-A)/(B+A):0;feed.px=mid;feed.t=Date.now();feed.err=null;
  }catch(e){feed.err=e.message}
}
