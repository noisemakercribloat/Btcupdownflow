// Optional Qwen intelligence layer (OpenAI-compatible Chat Completions). Never on the prediction path:
// runs fire-and-forget, fails closed, and the quant engine works identically with it off.
// Any OpenAI-compatible provider. All three are required, so a key is never sent to a host you didn't choose.
const KEY=process.env.QWEN_API_KEY,BASE=(process.env.QWEN_BASE_URL||'').replace(/\/$/,''),MODEL=process.env.QWEN_MODEL;
const EXTRA=(()=>{try{return JSON.parse(process.env.QWEN_EXTRA||'{}')}catch{return{}}})(); // e.g. {"enable_thinking":false}
export const enabled=!!(KEY&&BASE&&MODEL);
export const insight={enabled,model:enabled?MODEL:null,status:enabled?'idle':'disabled (set QWEN_API_KEY, QWEN_BASE_URL, QWEN_MODEL)',regime:null,regimeT:0,explanations:{}};

const RULES=`You are a market-intelligence assistant for a Bitcoin Up/Down prediction system.
Use ONLY the supplied data. Never invent prices, indicators, news or events.
Never produce your own UP/DOWN probabilities; explain the ones given.
If evidence is insufficient, say so. Reply with a single JSON object and nothing else.`;
const ENUM={market_regime:['trending_up','trending_down','ranging','volatile','quiet','unclear'],
  momentum:['bullish','bearish','neutral'],buying_pressure:['buying','selling','balanced'],risk_level:['low','medium','high']};

let fails=0,pausedUntil=0,busy=false;
let useMCT=false,noTemp=false;
async function call(task,data,retry=2){
  if(!enabled||Date.now()<pausedUntil)return null;
  try{
    const body={model:MODEL,response_format:{type:'json_object'},...EXTRA,
      [useMCT?'max_completion_tokens':'max_tokens']:500,
      messages:[{role:'system',content:RULES+'\n'+task},{role:'user',content:JSON.stringify(data)}]};
    if(!noTemp)body.temperature=.1;
    const r=await fetch(BASE+'/chat/completions',{method:'POST',signal:AbortSignal.timeout(20000),
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+KEY},body:JSON.stringify(body)});
    if(!r.ok){
      const t=await r.text().catch(()=>'');
      if(retry>0&&r.status===400){                       // adapt once to the model's accepted parameters
        if(/max_completion_tokens/.test(t)&&!useMCT){useMCT=true;return call(task,data,retry-1)}
        if(/temperature/.test(t)&&!noTemp){noTemp=true;return call(task,data,retry-1)}
      }
      throw new Error('HTTP '+r.status+' '+t.replace(/\s+/g,' ').slice(0,120));
    }
    const o=JSON.parse((await r.json()).choices[0].message.content);fails=0;insight.status='ok';return o;
  }catch(e){insight.status='error: '+e.message+(e.cause?' ('+(e.cause.code||e.cause.message)+')':'');if(++fails>=3){pausedUntil=Date.now()+300e3;fails=0;insight.status+=' (paused 5 min)'}return null}
}
const str=(v,n=400)=>typeof v==='string'?v.slice(0,n):'';

const REGIME_TASK=`Task: interpret current BTC conditions. Return JSON keys: market_regime (${ENUM.market_regime}), momentum (${ENUM.momentum}), buying_pressure (${ENUM.buying_pressure}), risk_level (${ENUM.risk_level}), anomalies (array of up to 3 short strings, empty if none), explanation (max 2 sentences).`;
const EXPLAIN_TASK=`Task: explain in 2 sentences why the model's prediction for this contract makes sense or where it is fragile (distance from reference vs time left, flow, disagreement with market price). Return JSON: {"explanation": string}.`;

// Called every tick; cheap unless a trigger fires.
export function maybeRun(state){
  if(!enabled||busy)return;const now=Date.now();
  const live=state.markets.filter(m=>m.status==='LIVE');
  const fresh=live.find(m=>m.state==='SIGNAL'&&!(m.slug in insight.explanations));
  if(!fresh&&now-insight.regimeT<120e3)return;
  busy=true;
  (async()=>{
    if(fresh){
      insight.explanations[fresh.slug]='';  // mark first so a failure doesn't retry every tick
      const o=await call(EXPLAIN_TASK,{indicators:state.indicators,contract:{horizon_min:fresh.h,reference:fresh.ref,price:fresh.price,seconds_left:fresh.secLeft,z:fresh.z,pUp:fresh.pUp,marketUp:fresh.marketUp,pick:fresh.pick,confidence:fresh.confidence}});
      if(o)insight.explanations[fresh.slug]=str(o.explanation);
    }else{
      insight.regimeT=now;
      const o=await call(REGIME_TASK,{indicators:state.indicators});
      if(o)insight.regime={market_regime:ENUM.market_regime.includes(o.market_regime)?o.market_regime:'unclear',
        momentum:ENUM.momentum.includes(o.momentum)?o.momentum:'neutral',
        buying_pressure:ENUM.buying_pressure.includes(o.buying_pressure)?o.buying_pressure:'balanced',
        risk_level:ENUM.risk_level.includes(o.risk_level)?o.risk_level:'medium',
        anomalies:Array.isArray(o.anomalies)?o.anomalies.slice(0,3).map(a=>str(a,120)):[],explanation:str(o.explanation),t:now};
    }
    for(const s of Object.keys(insight.explanations))if(!state.markets.some(m=>m.slug===s)&&Object.keys(insight.explanations).length>50)delete insight.explanations[s];
  })().finally(()=>busy=false);
}
