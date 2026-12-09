// Signal manager. The engines run continuously; the PUBLISHED signal only changes every 240s (Signal Lock),
// except when it must change immediately: stale data (-> NO_SIGNAL), contract rolled over, or contract expired.
export const INTERVAL_MS=240e3;
let nextCycleAt=0,seq=0;
export const current={},history=[];
const action=s=>s==='FAVORABLE'?'ENTER':s==='CAUTION'?'CAUTION':'AVOID';
function build(h,a,now,reasonsOverride){
  const risk=a?.risk,state=reasonsOverride?'NO_SIGNAL':(risk?.state??'NO_SIGNAL');
  const p=a?.pUp??null;
  return{id:`${h}m-${now}-${++seq}`,horizon:h,slug:a?.slug??null,
    state,action:action(state),direction:state==='NO_SIGNAL'||p==null?null:p>=.5?'UP':'DOWN',
    pick:p==null?null:p>=.5?'UP':'DOWN',probabilityUp:p,probabilityDown:p==null?null:1-p,
    probability:p==null?null:Math.max(p,1-p),confidence:reasonsOverride?0:(risk?.confidence??0),
    publishedAt:now,expiresAt:a?.end?a.end*1000:now+INTERVAL_MS,nextUpdateAt:nextCycleAt,
    modelVersion:a?.modelVersion??null,calibrationVersion:a?.calibrationVersion??null,referenceSource:'binance-proxy',
    risk:{approved:!reasonsOverride&&!!risk?.approved,reasons:reasonsOverride||risk?.reasons||['NO_CONTRACT'],info:risk?.info||[],level:risk?.riskLevel??'High'},
    engines:a?.engines||{},invalidated:false};
}
// analyses: {5: analysis|null, 15: analysis|null} for each horizon's LIVE contract.
export function step(now,analyses,healthOk,horizons=[5,15]){
  const onCycle=now>=nextCycleAt;
  const published=[];
  for(const h of horizons){
    const a=analyses[h]||null,cur=current[h];
    const expired=cur&&now>=cur.expiresAt,rolled=cur&&cur.slug!==(a?.slug??null),recovered=cur?.invalidated&&healthOk;
    if(!healthOk){
      if(!cur||!cur.invalidated){const s=build(h,a,now,['DATA_STALE']);s.invalidated=true;current[h]=s;published.push(s)}
      continue;
    }
    if(!cur||onCycle||expired||rolled||recovered){
      const s=build(h,a,now);current[h]=s;published.push(s);
    }
  }
  if(onCycle)nextCycleAt=now+INTERVAL_MS; // one shared 240s cycle clock
  for(const s of published){history.unshift(s);}
  if(history.length>200)history.length=200;
  for(const h of horizons)if(current[h])current[h].nextUpdateAt=nextCycleAt;
  return published;
}
export const getNextCycleAt=()=>nextCycleAt;
export function reset(){nextCycleAt=0;seq=0;for(const k of Object.keys(current))delete current[k];history.length=0}
