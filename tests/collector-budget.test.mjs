import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../deploy/pages/collector-budget.js',import.meta.url),'utf8');
const stamp=minute=>Date.UTC(2026,11,2,20,minute);
const env={AI_COLLECTOR_ENABLED:'true',AI_COLLECTOR_PROFILE:'production',AI_COLLECTOR_ADAPTIVE:'true'};

test('adaptive claim and active priorities share four slots per hour in each mode',async()=>{
 const quotas=[];
 const ctx=vm.createContext({
  taskControl:db=>db,
  v2QuotaGroup:async(db,claims)=>{quotas.push(claims);return true;},
  v2ReviewReady:()=>true,
  v2ReviewRun:async()=>'review',
  v2PaidEnabled:()=>true,
  v2PublishEnabled:()=>true,
  v2SafeWindow:()=>true,
  v2ExecutionWindow:()=>true,
  legacyReviewReady:()=>false,
  v2TranslationRun:async()=>'translate',
  rrResolveOne:async()=>'resolve'
 });
 vm.runInContext(source+';globalThis.api={collectorLimits,collectorAdaptiveClaim,collectorAdaptiveLane,collectorActiveWork};',ctx);
 const {collectorLimits,collectorAdaptiveClaim,collectorAdaptiveLane,collectorActiveWork}=ctx.api;
 for(const [five,expected] of [
  ['true',{0:'hourly',5:'translate',10:'resolve',15:'review'}],
  ['false',{0:'hourly',15:'review',30:'review',45:'review'}]
 ]){
  const config={...env,AI_COLLECTOR_FIVE_MINUTE:five,AI:{},AI_V2_FREE_VERIFIED:'true'};
  const limits=collectorLimits(config);
  const db={first:async()=>({enabled:1})};
  quotas.length=0;
  for(let minute=0;minute<60;minute++){
   const now=stamp(minute),lane=collectorAdaptiveLane(limits,now);
   assert.equal(lane,expected[minute]);
   assert.equal(Boolean(await collectorAdaptiveClaim(db,limits,now)),Boolean(lane));
   if(lane&&lane!=='hourly')assert.equal(await collectorActiveWork(db,config,now,lane),lane);
  }
  assert.equal(quotas.length,4);
  assert.equal(limits.runs,96);
  assert.equal(limits.dailyRows,840000);
  assert.deepEqual(quotas.map(claims=>claims[1][1]),Object.keys(expected).map(minute=>new Date(stamp(Number(minute))).toISOString().slice(0,16)));
 }
});

test('unknown adaptive slot does not claim work',async()=>{
 const ctx=vm.createContext({});
 vm.runInContext(source+';globalThis.lane=collectorAdaptiveLane;globalThis.claim=collectorAdaptiveClaim;',ctx);
 assert.equal(ctx.lane({slotMinutes:7},stamp(0)),undefined);
 assert.equal(await ctx.claim({}, {slotMinutes:7},stamp(0)),null);
});

test('dense heartbeat preserves all regular slots and gives bounded extra opportunities on even minutes',async()=>{
 const claims=[];const ctx=vm.createContext({taskControl:db=>db,v2QuotaGroup:async(_db,group)=>{claims.push(JSON.parse(JSON.stringify(group)));return true;}});
 vm.runInContext(source+';globalThis.api={collectorLimits,collectorAdaptiveLane,collectorAdaptiveClaim};',ctx);
 const a=ctx.api,config={...env,AI_COLLECTOR_HIGH_THROUGHPUT:'true',AI_COLLECTOR_DYNAMIC_REVIEW:'true'};
 const limits=a.collectorLimits(config),off=a.collectorLimits({...config,AI_COLLECTOR_DYNAMIC_REVIEW:'false'});
 let regular=0,extra=0;const db={first:async(_sql,...args)=>{assert.equal(args[2],840000);return {used:args[1]};}};
 for(let m=0;m<60;m++){
  const lane=a.collectorAdaptiveLane(limits,stamp(m));
  if(m%5===0){regular++;assert.equal(lane,a.collectorAdaptiveLane(off,stamp(m)));}
  else if(m%2===0){extra++;assert.equal(lane,'fast-review');assert.equal(a.collectorAdaptiveLane(off,stamp(m)),undefined);}
  else assert.equal(lane,undefined);
  assert.equal(Boolean(await a.collectorAdaptiveClaim(db,limits,stamp(m))),Boolean(lane));
 }
 assert.equal(regular,12);assert.equal(extra,24);assert.equal(limits.runs,288);
 assert.equal(claims.filter(c=>c[0][0]==='collector-fast-review-probe-day').length,24);
 assert.equal(claims.filter(c=>c[0][0]==='collector-adaptive-day').length,12);
 assert.equal(claims.find(c=>c[0][0]==='collector-fast-review-probe-day')[0][2],576);
 assert.equal(a.collectorLimits({...config,AI_COLLECTOR_PROFILE:'preview'}).fastReview,undefined);
});
test('fast review checks due checkpoint, free capacity, stop gates and separate daily work cap',async()=>{
 let due=true,enabled=1,used=0,pool=[{day:2,minute:1}],allowClaim=true,steps=0,quota=[];
 const ctx=vm.createContext({taskControl:db=>db,legacyTasks:db=>db,v2ReviewPoolEnabled:()=>true,v2PaidEnabled:()=>true,v2PublishEnabled:()=>true,v2ExecutionWindow:()=>true,legacyReviewReady:()=>true,legacyReady:async()=>true,v2ReviewCapacity:async()=>pool,v2QuotaGroup:async(_db,claims)=>{quota.push(JSON.parse(JSON.stringify(claims)));return allowClaim;},legacyScheduledStep:async(_db,_env,opts)=>{assert.equal(opts.reviewOnly,true);steps++;return 'review';}});
 vm.runInContext(source+';globalThis.api={collectorFastReviewReady,collectorFastReviewWork};',ctx);
 const a=ctx.api,config={...env,AI_COLLECTOR_HIGH_THROUGHPUT:'true',AI_COLLECTOR_DYNAMIC_REVIEW:'true',AI_LEGACY_BATCH_API:'true'};
 const db={first:async(q)=>q.includes("collector-fast-review-work-day")?{used}:q.includes('legacy_translation_jobs')?(due?{due:1}:null):{enabled}};
 assert.equal(await a.collectorFastReviewReady(db,config,stamp(2)),true);
 due=false;assert.equal(await a.collectorFastReviewReady(db,config,stamp(2)),false);due=true;
 pool=[{day:0,minute:0}];assert.equal(await a.collectorFastReviewReady(db,config,stamp(2)),false);pool=[{day:1,minute:1}];
 enabled=0;assert.equal(await a.collectorFastReviewReady(db,config,stamp(2)),false);enabled=1;
 used=48;assert.equal(await a.collectorFastReviewReady(db,config,stamp(2)),false);used=0;
 assert.equal(await a.collectorFastReviewReady(db,{...config,AI_COLLECTOR_DYNAMIC_REVIEW:'false'},stamp(2)),false);
 assert.equal(await a.collectorFastReviewReady(db,{...config,AI_COLLECTOR_PROFILE:'preview'},stamp(2)),false);
 assert.equal(steps,0);
 assert.equal(await a.collectorFastReviewWork(db,config,stamp(2)),'review');assert.equal(steps,1);
 assert.deepEqual(quota[0],[['collector-fast-review-work-day','2026-12-02',48]]);
 allowClaim=false;assert.match(await a.collectorFastReviewWork(db,config,stamp(2)),/限额/);assert.equal(steps,1);
});

test('regular resolve can reopen one eligible rejection without any due metadata',async()=>{
 const discovery=readFileSync(new URL('../deploy/pages/discovery.js',import.meta.url),'utf8');
 const begin=discovery.indexOf('async function rrRecoverMarginal(');
 const end=discovery.indexOf('// Resolve one candidate per separate tick',begin);
 assert.ok(begin>=0&&end>begin);
 let candidate=null, used=0, claims=0, writes=0, scans=0;
 const ctx=vm.createContext({
  taskControl:db=>db,
  v2Day:now=>new Date(now).toISOString().slice(0,10),
  v2Quota:async(_db,key,_day,cap)=>{assert.equal(key,'marginal-recovery');assert.equal(cap,1);claims++;if(used)return false;used++;return true;},
  v2ReviewReady:()=>false,v2PaidEnabled:()=>false,
  rrResolveOne:async()=>{throw Error('No metadata: normal resolver must not run')},
 });
 vm.runInContext(source+discovery.slice(begin,end)+';globalThis.work=collectorActiveWork;',ctx);
 const db={first:async(sql,...args)=>{
  if(sql.includes('curation_settings'))return {enabled:1};
  if(sql.includes("c.status='metadata'"))return null;
  if(sql.includes("provider='marginal-recovery'"))return used?{used:1}:null;
  scans++;
  assert.match(sql,/s.state='active'/);
  assert.match(sql,/c.anchor_score>=0.55 AND c.anchor_score<0.60/);
  assert.match(sql,/COALESCE\(c.duplicate_score,0\)<0.92/);
  assert.equal(args[0],0);
  return candidate;
 },run:async(sql,state,_reason,changed,id)=>{
  assert.match(sql,/WHERE id=\? AND status='rejected'/);
  assert.equal(state,'metadata');assert.match(sql,/next_attempt=0/);assert.equal(id,'candidate-one');assert.equal(changed,stamp(10)/1000);
  writes++;return {meta:{changes:1}};
 }};
 const config={...env,AI:{},AI_V2_FREE_VERIFIED:'true'};
 assert.equal(await ctx.work(db,config,stamp(10),'review'),'AI 空闲');
 assert.equal(scans,0);
 assert.equal(await ctx.work(db,config,stamp(10),'resolve'),'AI 空闲');
 assert.equal(claims,0);
 candidate={id:'candidate-one',provider:'europe-pmc'};
 assert.equal(await ctx.work(db,config,stamp(10),'resolve'),'RR 临界候选恢复入队');
 assert.equal(await ctx.work(db,config,stamp(10),'resolve'),'AI 空闲');
 assert.equal(scans,2);assert.equal(claims,1);assert.equal(writes,1);
});
