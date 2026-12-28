// Authenticated, production-only control plane for the fixed legacy queue.
const legacyBatchRoutes=new Map([
 ['status','GET'],['start','POST'],['step','POST'],['retry','POST'],['stop','POST']
]);
function legacyBatchResponse(status,data){
 return new Response(JSON.stringify(data),{status,headers:{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'}});
}
async function legacyBatchAuthorized(request,secret){
 if(typeof secret!=='string'||!/^[a-f0-9]{64}$/i.test(secret))return false;
 const auth=request.headers.get('authorization')||'';
 if(!/^Bearer [a-f0-9]{64}$/i.test(auth))return false;
 const enc=new TextEncoder();
 const [a,b]=await Promise.all([crypto.subtle.digest('SHA-256',enc.encode(auth.slice(7))),crypto.subtle.digest('SHA-256',enc.encode(secret))]);
 const x=new Uint8Array(a),y=new Uint8Array(b);let diff=0;
 for(let i=0;i<x.length;i++)diff|=x[i]^y[i];
 return diff===0;
}
async function legacyBatchBody(request){
 if(!request.body)return {};
 if(!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type')||''))throw new RequestError(415,'JSON required');
 const length=Number(request.headers.get('content-length')||0);
 if(length>1024)throw new RequestError(413,'Body too large');
 const reader=request.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
 let size=0,raw='';
 try{
  for(;;){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>1024){await reader.cancel();throw new RequestError(413,'Body too large');}raw+=decoder.decode(value,{stream:true});}
  raw+=decoder.decode();
  const value=JSON.parse(raw);if(!value||Array.isArray(value)||typeof value!=='object')throw Error('invalid');
  return value;
 }catch(e){if(e instanceof RequestError)throw e;throw new RequestError(400,'Invalid JSON');}
}
async function legacyBatchClaim(db,now,token){
 return db.first("UPDATE legacy_batch_slots SET token=?,expires=? WHERE slot=(SELECT slot FROM legacy_batch_slots WHERE expires<=? ORDER BY slot LIMIT 1) AND expires<=? AND EXISTS(SELECT 1 FROM legacy_translation_settings WHERE id=1 AND enabled=1) RETURNING slot",token,now+960,now,now);
}
async function legacyBatchRelease(db,slot,token){
 await db.run("UPDATE legacy_batch_slots SET token=NULL,expires=0 WHERE slot=? AND token=?",slot,token);
}
async function legacyScheduledStep(db,env,{reviewOnly=false}={}){
 if(!v2ReviewPoolEnabled(env)||env.AI_LEGACY_BATCH_API!=='true')return reviewOnly?null:legacyStep(db,env);
 if(!await db.first("SELECT 1 AS ok FROM sqlite_schema WHERE type='table' AND name='legacy_batch_slots'"))return null;
 const run=async(reviewOnly=false)=>{
  const token=crypto.randomUUID(),slot=await legacyBatchClaim(db,time(),token);
  if(!slot)return null;
  try{return await legacyStep(db,env,{reviewOnly});}finally{await legacyBatchRelease(db,slot.slot,token);}
 };
 // Reuse the four existing atomic slots and the enclosing collector's shared
 // row/statement meter. No extra cron invocation, no new budget allowance.
 if(env.AI_COLLECTOR_PROFILE!=='production'||env.AI_COLLECTOR_HIGH_THROUGHPUT!=='true'||env.AI_LEGACY_SCHEDULE_BURST==='false')return run(reviewOnly);
 const now=time(),tasks=legacyTasks(db);
 const pending=await tasks.first("SELECT count(*) AS n FROM legacy_translation_jobs WHERE cursor<total AND ((state='queued' AND next_attempt<=?) OR (state='running' AND lease_until<=?)) AND (json_type(pending,'$.translations')='object' OR (pending IS NOT NULL AND json_type(pending,'$.retryIds') IS NULL))",now,now);
 const capacity=await v2ReviewCapacity(db,env,'fidelity');
 const available=capacity.reduce((sum,p)=>sum+Math.min(p.day,p.minute),0);
 if(Number(pending?.n||0)>=2&&available>=2){
  // The secondary lease can only review existing translations: it never
  // publishes or starts a paid translation, and never replays the outbox.
  const results=await Promise.allSettled([run(reviewOnly),run(true)]);
  const failed=results.find(r=>r.status==='rejected');
  if(failed)throw failed.reason;
  return results.map(r=>r.value).filter(Boolean).join('；')||null;
 }
 const first=await run(reviewOnly);
 // After the first paid translation checkpoint is committed, try a second,
 // review-only step with a fresh quota/lease check. A provider deferral
 // leaves the durable checkpoint unchanged for the next scheduler turn.
 if(!reviewOnly&&typeof first==='string'&&first.startsWith('历史翻译片段已保存，待独立复核：')){
  const second=await run(true);
  if(second)return first+'；'+second;
 }
 return first;
}
async function legacyBatchFetch(request,env){
 const url=new URL(request.url),match=/^\/internal\/batch\/(status|start|step|retry|stop)$/.exec(url.pathname);
 if(!match||env.AI_LEGACY_BATCH_API!=='true'||env.AI_COLLECTOR_PROFILE!=='production'||(env.AI_LEGACY_LOCAL_ONLY!=='true'&&!v2ReviewPoolEnabled(env))||env.AI_SHARED_BUDGET==='true'||env.AI_LEGACY_SHARED_BUDGET==='true')return legacyBatchResponse(404,{error:'Not found'});
 if(url.search||!await legacyBatchAuthorized(request,env.LEGACY_BATCH_TOKEN))return legacyBatchResponse(401,{error:'Unauthorized'});
 const action=match[1];
 if(request.method!==legacyBatchRoutes.get(action))return legacyBatchResponse(405,{error:'Method not allowed'});
 let data;
 try{data=action==='status'?{}:await legacyBatchBody(request);}catch(e){return legacyBatchResponse(e.status||400,{error:'Invalid request'});}
 const keys=Object.keys(data);
 if(action==='retry'?!(keys.length===1&&typeof data.id==='string'&&legacyArticleIds.includes(data.id)):keys.length!==0)return legacyBatchResponse(400,{error:'Invalid arguments'});
 try{
  const db=connectDatabase(env);
  if(!legacySplit(db)||!await legacyReady(db)||!await db.first("SELECT 1 AS ok FROM sqlite_schema WHERE type='table' AND name='legacy_batch_slots'"))return legacyBatchResponse(503,{error:'Migration required'});
  if(action==='status'){
   const jobs=await legacyTasks(db).all("SELECT article,state,cursor,total,next_attempt,attempts,lease_until,reason,CASE WHEN pending IS NOT NULL THEN 1 ELSE 0 END AS pending,CASE WHEN json_type(pending,'$.fidelity')='object' THEN 1 ELSE 0 END AS fidelity_checkpoint,(SELECT count(*) FROM json_each(progress)) AS verified_units,CASE WHEN json_type(pending,'$.split')='object' THEN 1 ELSE 0 END AS split_checkpoint FROM legacy_translation_jobs ORDER BY article");
   const settings=await db.first('SELECT enabled FROM legacy_translation_settings WHERE id=1');
   const curation=await db.first('SELECT enabled FROM curation_settings WHERE id=1');
   const publication=await db.first('SELECT enabled FROM publication_policy WHERE id=1');
   const active=await db.first('SELECT COUNT(*) AS n FROM legacy_batch_slots WHERE expires>?',time());
   const reviewPool=typeof v2ReviewPoolEnabled==='function'&&v2ReviewPoolEnabled(env)?await v2ReviewCapacity(db,env,'fidelity'):null;
   return legacyBatchResponse(200,{enabled:!!settings?.enabled,curation:!!curation?.enabled,publication:!!publication?.enabled,modelsReady:v2PaidEnabled(env)&&v2PublishEnabled(env)&&legacyReviewReady(env)&&v2ExecutionWindow(env),monthSpent:await v2Spend(db),monthBudget:await v2BudgetCap(db),active:Number(active?.n||0),reviewPool,jobs});
  }
  if(action==='stop'){
   await legacyManage(db,'legacy-stop',{},env);
   return legacyBatchResponse(200,{stopped:true,inFlightMayFinish:true});
  }
  if(action==='start'){
   if(!v2PaidEnabled(env)||!v2PublishEnabled(env)||!legacyReviewReady(env)||!v2ExecutionWindow(env))return legacyBatchResponse(409,{error:'Model or publication authorization unavailable'});
   await legacyManage(db,'legacy-start',{confirmed:true},env);
   return legacyBatchResponse(200,{started:true});
  }
  if(action==='retry'){
   await legacyManage(db,'legacy-retry',{confirmed:true,id:data.id},env);
   return legacyBatchResponse(200,{requeued:true});
  }
  if(!v2PaidEnabled(env)||!v2PublishEnabled(env)||!legacyReviewReady(env)||!v2ExecutionWindow(env))return legacyBatchResponse(409,{error:'Model or publication authorization unavailable'});
  if(await v2Spend(db)>=await v2BudgetCap(db))return legacyBatchResponse(409,{code:'monthly_budget_exhausted',error:'Monthly budget exhausted'});
  const now=time(),token=crypto.randomUUID();
  const slot=await legacyBatchClaim(db,now,token);
  if(!slot){
   const settings=await db.first('SELECT enabled FROM legacy_translation_settings WHERE id=1');
   const paused=!settings?.enabled;
   return legacyBatchResponse(429,{code:paused?'paused':'slots_busy',error:paused?'Queue paused':'Four steps active'});
  }
  try{
   // Reserve in the same daily collector row budget; no separate monetary cap.
   const limits={rows:35000,statements:300,dailyRows:840000,overhead:128};
   const day=new Date(now*1000).toISOString().slice(0,10),reserved=limits.rows+limits.overhead;
   const reservation=await taskControl(db).first("INSERT INTO ai_v2_quota(provider,period,used) VALUES('collector-read-budget',?,?) ON CONFLICT(provider,period) DO UPDATE SET used=used+excluded.used WHERE used+excluded.used<=? RETURNING used",day,reserved,limits.dailyRows);
   if(!reservation)return legacyBatchResponse(429,{code:'d1_read_budget_exhausted',error:'Daily database read budget exhausted'});
   const metered=collectorBudgetDB(db,limits);
   let completed=false;
   try{
    const result=await legacyStep(metered,env);
    completed=true;
    return legacyBatchResponse(200,{worked:result!==null});
   }finally{await collectorAdaptiveSettle(db,limits,{day,reserved},metered.usage(),completed);}
  }finally{await legacyBatchRelease(db,slot.slot,token);}
 }catch(e){
  // Provider exceptions can contain sensitive details; do not echo them.
  const status=e instanceof RequestError&&[400,409,404].includes(e.status)?e.status:503;
  return legacyBatchResponse(status,{error:status===409?'Operation refused':'Batch operation unavailable'});
 }
}
