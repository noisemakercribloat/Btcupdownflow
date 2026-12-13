// Signal manager. Contract signals react to the live checks, with a short hold so they don't flicker:
// ENTER is published after 10s of agreement, withdrawn after 6s of failed checks, and dropped at once on stale data, rollover or expiry.
export const UP_MS=10e3,DOWN_MS=6e3;
let seq=0;
export const current={},history=[];
const pending={};
const action=s=>s==='FAVORABLE'?'ENTER':s==='CAUTION'?'CAUTION':'AVOID';
function build(h,a,now,override){
  const risk=a?.risk,state=override?'NO_SIGNAL':(risk?.state??'NO_SIGNAL'),p=a?.pUp??null;
  return{id:`${h}m-${now}-${++seq}`,horizon:h,slug:a?.slug??null,state,action:action(state),
    direction:state==='NO_SIGNAL'||p==null?null:p>=.5?'UP':'DOWN',pick:p==null?null:p>=.5?'UP':'DOWN',
    probabilityUp:p,probabilityDown:p==null?null:1-p,probability:p==null?null:Math.max(p,1-p),
    confidence:override?0:(risk?.confidence??0),publishedAt:now,expiresAt:a?.end?a.end*1000:now+UP_MS,
    modelVersion:a?.modelVersion??null,calibrationVersion:a?.calibrationVersion??null,referenceSource:'binance-proxy',
    risk:{approved:!override&&!!risk?.approved,reasons:override||risk?.reasons||['NO_CONTRACT'],info:risk?.info||[],level:risk?.riskLevel??'High'},
    engines:a?.engines||{},invalidated:false};
}
export function step(now,analyses,healthOk,horizons=[5,15]){
  const out=[],publish=s=>{current[s.horizon]=s;delete pending[s.horizon];out.push(s);history.unshift(s)};
  for(const h of horizons){
    const a=analyses[h]||null,cur=current[h];
    if(!healthOk){if(!cur?.invalidated){const s=build(h,a,now,['DATA_STALE']);s.invalidated=true;publish(s)}continue}
    const next=build(h,a,now);
    if(!cur||cur.invalidated||cur.slug!==next.slug||now>=cur.expiresAt){
      // a brand new window never opens straight on ENTER: it has to hold first
      publish(next.state==='FAVORABLE'?build(h,a,now,['CONFIRMING']):next);
      continue;
    }
    const key=next.state+next.direction,same=next.state===cur.state&&next.direction===cur.direction;
    if(same){delete pending[h];Object.assign(cur,{probability:next.probability,probabilityUp:next.probabilityUp,probabilityDown:next.probabilityDown,pick:next.pick,confidence:next.confidence,risk:next.risk});continue}
    if(pending[h]?.key!==key)pending[h]={key,since:now};
    const urgent=next.risk.reasons.includes('TOO_CLOSE_TO_EXPIRY');
    if(urgent||now-pending[h].since>=(next.state==='FAVORABLE'?UP_MS:DOWN_MS))publish(next);
  }
  if(history.length>200)history.length=200;
  return out;
}
export function reset(){seq=0;for(const o of[current,pending])for(const k of Object.keys(o))delete o[k];history.length=0}
