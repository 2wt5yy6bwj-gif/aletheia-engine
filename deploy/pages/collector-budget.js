// Collector-only D1 protection. No database access unless explicitly armed.
function collectorLimits(env) {
  if (env.AI_COLLECTOR_ENABLED !== 'true') return null;
  if (env.AI_COLLECTOR_PROFILE === 'production') return env.AI_COLLECTOR_ADAPTIVE === 'true'
    ? {runs:env.AI_COLLECTOR_HIGH_THROUGHPUT==='true'?288:96, rows:35000, statements:300, dailyRows:840000, slotMinutes:env.AI_COLLECTOR_HIGH_THROUGHPUT==='true'||env.AI_COLLECTOR_FIVE_MINUTE === 'true' ? 5 : 15, overhead:128, ...(env.AI_COLLECTOR_HIGH_THROUGHPUT==='true'?{dense:true,fastReview:env.AI_COLLECTOR_DYNAMIC_REVIEW!=='false',fixedContinuation:env.AI_V2_FIXED_CAPACITY==='true'&&env.AI_V2_POLL_LOAD_VERIFIED==='true',activeContinuation:env.AI_V2_ACTIVE_CAPACITY==='true'}:{})}
    : {runs:24, rows:35000, statements:300};
  if (env.AI_COLLECTOR_PROFILE === 'preview') return {runs:8, rows:15000, statements:150};
  return null;
}
function collectorBudgetDB(db, limits) {
  let rows=0, statements=0, stopped=false, uncertain=false;
  function before(n=1) {
    if(stopped || rows>=limits.rows || statements+n>limits.statements) {
      stopped=true; throw Error('D1 采集读取预算熔断');
    }
    statements+=n;
  }
  function charge(result) {
    const n=result?.meta?.rows_read;
    if(!Number.isSafeInteger(n)||n<0) {stopped=true;uncertain=true;}
    else { rows+=n; if(rows>=limits.rows)stopped=true; }
    return result;
  }
  // first() has no D1 metadata; all() preserves metadata for the bounded
  // singleton queries used by the collector. No raw prepared calls outside batch.
  async function measured(fn) {
    try{return await fn();}
    catch(e){uncertain=true;if(/\b7500\b|daily row (read|write) limit/i.test(String(e?.message||e)))stopped=true;throw e;}
  }
  function wrap(target){
    return {
      stmt: (...args)=>target.stmt(...args),
      async first(sql,...args){before();return charge(await measured(()=>target.stmt(sql,...args).all())).results[0]??null;},
      async all(sql,...args){before();return charge(await measured(()=>target.stmt(sql,...args).all())).results;},
      async run(sql,...args){before();return charge(await measured(()=>target.run(sql,...args)));},
      async batch(items){before(items.length);const out=await measured(()=>target.batch(items));out.forEach(charge);return out;},
      usage:()=>({rows,statements,stopped,uncertain})
    };
  }
  const result=wrap(db);
  // Both bindings share one per-invocation read/statement meter.
  if(typeof db.budget==='function')result.budget=()=>wrap(db.budget());
  if(typeof db.taskControl==='function')result.taskControl=()=>wrap(db.taskControl());
  if(typeof db.legacyTask==='function')result.legacyTask=()=>wrap(db.legacyTask());
  return result;
}
async function collectorClaim(db,limits,stamp) {
  const now=new Date(stamp).toISOString();
  return v2QuotaGroup(db,[['collector-d1-day',now.slice(0,10),limits.runs],['collector-d1-hour',now.slice(0,13),1]]);
}

/* Reserve before work, settle after measuring; keep reservations on failures.
 * Collector-local budget, not an account-wide D1 usage counter. */
const collectorAdaptiveSlots={
  5:{0:'hourly',5:'translate',10:'resolve',15:'review'},
  15:{0:'hourly',15:'review',30:'review',45:'review'}
};
function collectorAdaptiveLane(limits,stamp){
  const minute=new Date(stamp).getUTCMinutes();
  if(limits.dense){
    if(minute%5===0)return minute===0?'hourly':minute%15===5?'translate':minute%15===10?'resolve':'review';
    if(limits.fixedContinuation&&(minute===7||minute===47)&&typeof rrCatalogTrack==='function'&&rrLane(stamp,false)==='catalog'&&rrCatalogTrack(stamp)==='fixed')return 'fixed-continuation';
    if(limits.activeContinuation&&minute===31&&typeof rrCatalogTrack==='function'&&rrLane(stamp,false)==='catalog'&&rrCatalogTrack(stamp)==='active')return 'active-continuation';
    if(limits.fastReview&&minute%2===0)return 'fast-review';
    return undefined;
  }
  return collectorAdaptiveSlots[limits.slotMinutes]?.[minute];
}
async function collectorAdaptiveClaim(db,limits,stamp) {
  const instant=new Date(stamp);
  // Both modes allow four runs per hour. The five-minute mode front-loads
  // these runs so it can use the short off-peak window after midnight.
  const lane=collectorAdaptiveLane(limits,stamp);
  if(!lane)return null;
  const day=instant.toISOString().slice(0,10);
  const fast=lane==='fast-review';
  const slot=fast?instant.toISOString().slice(0,16):new Date(Math.floor(stamp/(limits.slotMinutes*60000))*limits.slotMinutes*60000).toISOString().slice(0,16);
  // Extra probes have their own bounded counter; they never consume regular
  // discovery slots. Actual extra reviews share the same daily D1 budget.
  const claims=fast?[['collector-fast-review-probe-day',day,576],['collector-fast-review-slot',slot,1]]:lane==='fixed-continuation'?[['collector-fixed-continuation-day',day,12],['collector-fixed-continuation-slot',instant.toISOString().slice(0,16),1]] :lane==='active-continuation'?[['collector-active-continuation-day',day,6],['collector-active-continuation-slot',instant.toISOString().slice(0,16),1]]:[['collector-adaptive-day',day,limits.runs],['collector-adaptive-slot',slot,1]];
  if(!await v2QuotaGroup(db,claims))return null;
  const reserved=limits.rows+limits.overhead;
  if(reserved>limits.dailyRows)return null;
  const row=await taskControl(db).first("INSERT INTO ai_v2_quota(provider,period,used) VALUES('collector-read-budget',?,?) ON CONFLICT(provider,period) DO UPDATE SET used=used+excluded.used WHERE used+excluded.used<=? RETURNING used",day,reserved,limits.dailyRows);
  return row?{day,reserved}:null;
}
async function collectorAdaptiveSettle(db,limits,claim,usage,completed) {
  const observed=usage.rows+limits.overhead;
  const charged=completed&&!usage.uncertain?observed:Math.max(observed,claim.reserved);
  await taskControl(db).run("UPDATE ai_v2_quota SET used=used+? WHERE provider='collector-read-budget' AND period=? AND used>=?",charged-claim.reserved,claim.day,claim.reserved);
  return charged;
}
// Only previously translated legacy checkpoints qualify for extra review
// opportunities. No network/model call or new paid work in an idle probe.
async function collectorFastReviewReady(db,env,stamp){
 if(env.AI_COLLECTOR_PROFILE!=='production'||env.AI_COLLECTOR_HIGH_THROUGHPUT!=='true'||env.AI_COLLECTOR_ADAPTIVE!=='true'||env.AI_COLLECTOR_DYNAMIC_REVIEW==='false'||env.AI_LEGACY_LOCAL_ONLY==='true'||env.AI_LEGACY_BATCH_API!=='true'||!v2ReviewPoolEnabled(env)||!v2PaidEnabled(env)||!v2PublishEnabled(env)||!v2ExecutionWindow(env,stamp)||!legacyReviewReady(env))return false;
 const day=new Date(stamp).toISOString().slice(0,10),now=Math.floor(stamp/1000);
 const used=await taskControl(db).first("SELECT used FROM ai_v2_quota WHERE provider='collector-fast-review-work-day' AND period=?",day);
 if(Number(used?.used||0)>=48)return false;
 if(!(await db.first("SELECT enabled FROM curation_settings WHERE id=1"))?.enabled||!(await db.first("SELECT enabled FROM legacy_translation_settings WHERE id=1"))?.enabled||!await legacyReady(db))return false;
 const due=await legacyTasks(db).first("SELECT 1 AS due FROM legacy_translation_jobs WHERE cursor<total AND ((state='queued' AND next_attempt<=?) OR (state='running' AND lease_until<=?)) AND (json_type(pending,'$.translations')='object' OR (pending IS NOT NULL AND json_type(pending,'$.retryIds') IS NULL)) LIMIT 1",now,now);
 if(!due)return false;
 const pool=await v2ReviewCapacity(db,env,'fidelity',stamp);
 return pool.some(p=>p.day>0&&p.minute>0);
}
async function collectorFastReviewWork(db,env,stamp){
 // Run under the existing scheduler lease. Cap the extra work separately
 // from the regular 288 slots, and do not fall through to other lanes.
 const day=new Date(stamp).toISOString().slice(0,10);
 if(!await v2QuotaGroup(db,[['collector-fast-review-work-day',day,48]]))return 'AI 加速复核日限额';
 return await legacyScheduledStep(db,env,{reviewOnly:true})??'AI 暂无可复核片段';
}
// Extra slots service only eligible queued jobs. Hourly RR owns discovery
// and maintenance; all existing model, rights and publication gates remain.
async function collectorActiveWork(db,env,stamp,lane) {
  if(!(await db.first('SELECT enabled FROM curation_settings WHERE id=1'))?.enabled)return 'AI 采集暂停';
  const now=Math.floor(stamp/1000);
  const review=async()=>{
    if(!v2ReviewReady(env))return null;
    const due=await db.first(`SELECT id FROM ai_v2_candidates WHERE provider IN ${typeof v2ReviewProviders==='function'?v2ReviewProviders(env):"('europe-pmc')"} AND ((status IN ('queued','deferred') AND next_attempt<=?) OR (status='running' AND lease_until<=?)) LIMIT 1`,now,now);
    return due?v2ReviewRun(db,env,stamp):null;
  };
  const translate=async()=>{
    if(!v2PaidEnabled(env)||!v2ExecutionWindow(env,stamp))return null;
    const legacy=async()=>{
      if(!v2PublishEnabled(env)||!legacyReviewReady(env)||!await legacyReady(db))return null;
      if(!await db.first("SELECT 1 AS enabled FROM legacy_translation_settings WHERE id=1 AND enabled=1"))return null;
      const due=await legacyTasks(db).first("SELECT 1 AS due FROM legacy_translation_jobs WHERE ((state='queued' AND next_attempt<=?) OR (state='running' AND lease_until<=?)) LIMIT 1",now,now);
      return due?(typeof legacyScheduledStep==='function'?legacyScheduledStep(db,env):legacyStep(db,env)):null;
    };
    const modern=async()=>{
      const due=await db.first("SELECT 1 AS due FROM ai_v2_translation_jobs WHERE (state IN ('queued','deferred','ready') AND next_attempt<=? AND EXISTS(SELECT 1 FROM ai_v2_candidates c WHERE c.id=candidate AND c.status='accepted')) OR (state='running' AND lease_until<=?) LIMIT 1",now,now);
      if(!due)return null;
      const result=await v2TranslationRun(db,env);
      return result==='V2 无翻译任务'?null:result;
    };
    return env.AI_LEGACY_LOCAL_ONLY==='true'?await modern():lane==='translate'?await modern()??await legacy():await legacy()??await modern();
  };
  const resolve=async()=>{
    if(!env.AI||env.AI_V2_FREE_VERIFIED!=='true')return null;
    if(env.AI_V2_PENDING_REPAIR==='true'&&typeof v2QueuePendingRepair==='function')await v2QueuePendingRepair(db,env,stamp);
    const providers=typeof rrResolverProviders==='function'?rrResolverProviders(env):"('europe-pmc','doaj','openedition')";
    const metadata=await db.first("SELECT c.id FROM ai_v2_candidates c JOIN library_source_config s ON s.id=c.provider WHERE s.state='active' AND c.status='metadata' AND c.next_attempt<=? AND c.provider IN "+providers+" LIMIT 1",now);
    if(metadata)return rrResolveOne(db,env,stamp);
    // Without due metadata, only the regular resolve lane may reopen one
    // eligible rejection. Review/translation lanes do not add idle probes.
    return lane==='resolve'?rrRecoverMarginal(db,env,stamp):null;
  };
  if(lane==='fixed-continuation')return rrFixedContinuation(db,env,stamp);
  if(lane==='active-continuation')return rrActiveContinuation(db,env,stamp);
  if(lane==='resolve')return await resolve()??await review()??await translate()??'AI 空闲';
  if(lane==='review')return await review()??await resolve()??await translate()??'AI 空闲';
  return await translate()??await review()??await resolve()??'AI 空闲';
}

// Skip the operational scheduler lease when all executable regular queues are idle.
// Resolve slots keep their one-per-day marginal recovery; hourly owns discovery.
async function collectorRegularReady(db,env,stamp,lane){
 if(lane==='hourly'||lane==='resolve')return true;
 if(!(await db.first('SELECT enabled FROM curation_settings WHERE id=1'))?.enabled)return false;
 const now=Math.floor(stamp/1000);
 if(lane==='active-continuation')return rrActiveReady(db,env,stamp);
 if(lane==='fixed-continuation'){
  if(!rrExpanded(env)||await rrDailyRemaining(db,stamp,rrExpandedLimits.dailyFetches)<=0||await rrMetadataBacklog(db,rrExpandedLimits.backlog,env)>rrExpandedLimits.backlog-rrLimits.perSource)return false;
  const ids=Object.keys(rrCore).filter(id=>rrCore[id].mode==='full_text'&&rrSource({id,endpoint:rrCore[id].endpoint,adapter:rrCore[id].adapter,license_mode:rrCore[id].mode},env));
  return !!(ids.length&&await db.first("SELECT 1 AS due FROM library_source_config WHERE state='active' AND id IN ("+ids.map(()=>'?').join(',')+") AND next_poll<=? AND lease_until<=? AND last_checked+poll_interval_hours*3600<=? LIMIT 1",...ids,now,now,now));
 }
 if(v2ReviewReady(env)&&await db.first(`SELECT 1 AS due FROM ai_v2_candidates WHERE provider IN ${v2ReviewProviders(env)} AND ((status IN ('queued','deferred') AND next_attempt<=?) OR (status='running' AND lease_until<=?)) LIMIT 1`,now,now))return true;
 const providers=typeof rrResolverProviders==='function'?rrResolverProviders(env):"('europe-pmc','doaj','openedition')";
 if(env.AI&&env.AI_V2_FREE_VERIFIED==='true'&&await db.first("SELECT 1 AS due FROM ai_v2_candidates c JOIN library_source_config s ON s.id=c.provider WHERE s.state='active' AND c.provider IN "+providers+" AND c.status='metadata' AND c.next_attempt<=? LIMIT 1",now))return true;
 if(!v2PaidEnabled(env)||!v2ExecutionWindow(env,stamp))return false;
 if(await db.first("SELECT 1 AS due FROM ai_v2_translation_jobs WHERE (state IN ('queued','deferred','ready') AND next_attempt<=? AND EXISTS(SELECT 1 FROM ai_v2_candidates c WHERE c.id=candidate AND c.status='accepted')) OR (state='running' AND lease_until<=?) LIMIT 1",now,now))return true;
 if(env.AI_LEGACY_LOCAL_ONLY==='true'||!v2PublishEnabled(env)||!legacyReviewReady(env)||!await legacyReady(db))return false;
 if(!await db.first('SELECT 1 AS enabled FROM legacy_translation_settings WHERE id=1 AND enabled=1'))return false;
 return !!await legacyTasks(db).first("SELECT 1 AS due FROM legacy_translation_jobs WHERE (state='queued' AND next_attempt<=?) OR (state='running' AND lease_until<=?) LIMIT 1",now,now);
}
