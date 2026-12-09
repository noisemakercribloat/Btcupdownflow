// Price history for the dashboard chart (Binance klines), cached so the UI can poll freely.
import {jget} from './data.js';
export const RANGES={'1h':['1m',60],'4h':['5m',48],'1D':['15m',96],'1W':['1h',168]};
const cache={};
export async function chart(range,now=Date.now()){
  const r=RANGES[range];if(!r)return null;
  const c=cache[range];if(c&&now-c.t<(range==='1h'?10e3:30e3))return c.v;
  try{
    const k=await jget(`/api/v3/klines?symbol=BTCUSDT&interval=${r[0]}&limit=${r[1]}`);
    const points=k.map(x=>({t:x[0],c:+x[4]})),first=points[0]?.c,last=points.at(-1)?.c;
    const v={range,points,last,changePct:first?(last/first-1)*100:null};
    cache[range]={t:now,v};return v;
  }catch(e){return c?{...c.v,stale:true}:{range,points:[],last:null,changePct:null,error:e.message}}
}
