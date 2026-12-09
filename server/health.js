// Feed / service health. Anything critical here forces published signals to NO_SIGNAL immediately.
export function check({feed,flow,errs,now=Date.now(),staleMs=15000}){
  const issues=[],ageMs=feed.t?now-feed.t:null;
  if(feed.err)issues.push({src:'binance',level:'critical',msg:feed.err});
  else if(ageMs==null||ageMs>staleMs)issues.push({src:'binance',level:'critical',msg:'Price feed is stale'});
  else if(feed.k.length<130)issues.push({src:'binance',level:'critical',msg:'Not enough candle history yet'});
  if(flow.err)issues.push({src:'tradeflow',level:'warn',msg:flow.err});
  for(const [k,e] of Object.entries(errs||{}))if(e&&now-e.t<60e3)issues.push({src:'polymarket.'+k,level:'warn',msg:e.msg,slug:e.slug});
  issues.push({src:'chainlink',level:'info',msg:'Not integrated: reference price is a Binance proxy'});
  const ok=!issues.some(i=>i.level==='critical');
  return{ok,status:ok?(issues.some(i=>i.level==='warn')?'DEGRADED':'LIVE'):'OFFLINE',feedAgeMs:ageMs,issues};
}
