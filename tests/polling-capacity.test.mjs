import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import fs from 'node:fs';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import {webcrypto} from 'node:crypto';
const root=fileURLToPath(new URL('..',import.meta.url)),sql=new DatabaseSync(':memory:');
sql.exec('PRAGMA foreign_keys=ON');
const db={first:async(q,...a)=>sql.prepare(q).get(...a),all:async(q,...a)=>sql.prepare(q).all(...a),run:async(q,...a)=>({meta:{changes:Number(sql.prepare(q).run(...a).changes)}}),stmt:(q,...a)=>({q,a}),batch:async(stmts)=>{sql.exec('BEGIN');try{const r=stmts.map(x=>({meta:{changes:Number(sql.prepare(x.q).run(...x.a).changes)}}));sql.exec('COMMIT');return r;}catch(e){sql.exec('ROLLBACK');throw e;}}};
let now=Date.parse('2026-12-17T01:00:00Z');class FixedDate extends Date{constructor(...a){super(...(a.length?a:[now]));}static now(){return now;}}
const c=vm.createContext({console,db,Date:FixedDate,setTimeout:(fn,ms)=>{now+=ms;fn();},crypto:webcrypto,TextEncoder,TextDecoder,AbortSignal,Response,URL,URLSearchParams,Intl,fetch:async()=>{throw Error('Unexpected external fetch')}});
vm.runInContext(execFileSync(process.execPath,['deploy/pages/build-library-cron.mjs'],{cwd:root,encoding:'utf8',maxBuffer:3000000}).replace('export default {\n  async scheduled','const scheduledWorker = {\n  async scheduled'),c);
const run=s=>vm.runInContext(s,c);
await run('libraryInit(db)');await run('curationInit(db)');
for(const f of ['009-ai-pipeline-v2.sql','010-ai-v2-budget-boundary.sql','012-ai-review-checkpoints.sql','013-source-round-robin.sql','105-fixed-publisher-sources.sql','105-fixed-publisher-sources.sql'])sql.exec(fs.readFileSync(join(root,'deploy/pages/migrations',f),'utf8'));

for(const f of ['025-dual-discovery.sql','104-discovery-slots.sql'])sql.exec(fs.readFileSync(join(root,'deploy/pages/migrations',f),'utf8'));
c.env={AI_COLLECTOR_ENABLED:'true',AI_COLLECTOR_PROFILE:'production',AI_COLLECTOR_ADAPTIVE:'true',AI_COLLECTOR_HIGH_THROUGHPUT:'true',AI_V2_FIXED_CAPACITY:'true',AI_V2_POLL_LOAD_VERIFIED:'true',AI_V2_POLL_BATCH:'3',AI_PIPELINE_V2:'true',AI_V2_ROUND_ROBIN:'true',AI_V2_ACTIVE_DISCOVERY:'true',AI_V2_MDPI_JATS:'true',AI_V2_FRONTIERS_JATS:'true',AI_V2_PLOS_JATS:'true',AI_V2_OLH_JATS:'true',AI_V2_SEMANTIC_QA:'true',AI_V2_FREE_VERIFIED:'true',AI:{}};
assert.equal(run('rrCapacity(env).batch'),3);assert.equal(run('rrCapacity(env).dailyFetches'),36);
assert.equal(run('rrCapacity(env).catalogResolve'),72);assert.equal(run('rrCapacity(env).pmcResolve'),16);
assert.equal(run("rrCapacity({...env,AI_V2_POLL_LOAD_VERIFIED:'false'}).dailyFetches"),8);
assert.equal(run("rrCapacity({...env,AI_COLLECTOR_PROFILE:'preview'}).expanded"),false);
const lanes=[],fixed=[];
for(let d=16;d<=17;d++)for(let h=0;h<24;h++){
 const t=Date.UTC(2026,11,d,h);
 if(run(`rrLane(${t},false)`)==='catalog'){
  const track=run(`rrCatalogTrack(${t})`);lanes.push(track);
  for(const m of [7,47]){
   const slot=run(`collectorAdaptiveLane(collectorLimits(env),${t+m*60000})`);
   assert.equal(slot,track==='fixed'?'fixed-continuation':undefined);
  }
  if(track==='fixed'&&d===17)fixed.push(t);
 }
 for(let m=0;m<60;m+=5)assert.notEqual(run(`collectorAdaptiveLane(collectorLimits(env),${t+m*60000})`),'fixed-continuation');
}
assert.equal(lanes.filter(t=>t==='active').length,11);assert.equal(lanes.filter(t=>t==='fixed').length,11);
assert.ok(fixed.length>=5);
sql.exec("UPDATE curation_settings SET enabled=1; UPDATE library_source_config SET state='active' WHERE adapter IN ('crossref','doaj','pmc','oai','api') AND endpoint IS NOT NULL");
assert.equal(sql.prepare("SELECT count(*) n FROM library_source_config WHERE state='active'").get().n,26);
c.calls=[];c.fetchMode='ok';
// Exercise real quota, lease, inserts, metrics, backlog and cursor transactions.
// Transport is stubbed to deterministic records, so the test spends nothing.
run(`rrFetch=async(_db,source)=>{
 calls.push(source.id);
 if(fetchMode==='429'&&source.adapter==='crossref')throw Error('信源 HTTP 429');
 const rows=Array.from({length:3},(_,i)=>({key:source.id+'-'+i,provider:source.id,title:'Fixture '+source.id+' '+i,author:'Test Author',url:'https://doi.org/10.1000/'+source.id+'-'+i,doi:'10.1000/'+source.id+'-'+i,pmcid:'PMC'+(100000+calls.length*10+i),license:'CC BY',license_mode:'full_text',abstract:'Verified metadata fixture'}));
 return {rows,cursor:{key:'fixture:'+source.id,next:'2'}};
};`);
for(const hour of fixed){
 now=hour;c.stamp=hour;
 const first=JSON.parse(await run('rrScheduled(db,env,stamp)'));
 assert.ok(first.polled<=3);
 for(const minute of [7,47]){
  now=hour+minute*60000;c.stamp=now;
  const res=JSON.parse(await run('rrFixedContinuation(db,env,stamp)'));assert.ok(res.polled<=3);
 }
}
assert.equal(c.calls.length,26);assert.equal(new Set(c.calls).size,26);
assert.equal(sql.prepare("SELECT count(*) n FROM ai_v2_candidates WHERE status='metadata'").get().n,78);
assert.equal(sql.prepare("SELECT sum(polls) n FROM ai_v2_discovery_slots WHERE track='fixed'").get().n,26);
assert.equal(sql.prepare("SELECT count(*) n FROM ai_v2_discovery_slots WHERE track='fixed'").get().n,fixed.length);
assert.equal(sql.prepare("SELECT used FROM ai_v2_quota WHERE provider='rr-catalog' AND period='2026-12-17'").get().used,26);
assert.equal(sql.prepare("SELECT count(*) n FROM ai_v2_spend").get().n,0);
assert.equal(sql.prepare("SELECT count(*) n FROM library_items").get().n,0);
// An existing queue at the protection line prevents any network requests.
const put=sql.prepare("INSERT INTO ai_v2_candidates(id,provider,title,url,payload,status,changed) VALUES(?,?,?,?,?,'metadata',?)");
for(let i=0;i<18;i++)put.run('backlog-'+i,'doaj','Fixture','https://doaj.org/a','{}',Math.floor(now/1000));
now+=86400000;c.stamp=now;
assert.match((await run('rrPoll(db,env,stamp)')).reason,/保护线/);assert.equal(c.calls.length,26);
// Daily cap uses atomic group quotas; no source quota is consumed by a denied claim.
sql.exec("DELETE FROM ai_v2_candidates; UPDATE library_source_config SET last_checked=0,next_poll=0,lease_until=0,lease_token=NULL");
sql.prepare("INSERT INTO ai_v2_quota VALUES('rr-catalog',?,35)").run(new Date(now).toISOString().slice(0,10));
let result=await run('rrPoll(db,env,stamp)');assert.equal(result.polled,1);
const capped=await run('rrPoll(db,env,stamp)');assert.equal(capped.polled,0);assert.match(capped.reason,/日额度已满/);
assert.equal(sql.prepare("SELECT count(*) n FROM library_source_config WHERE lease_until>0").get().n,0);
// Crossref 429 pauses the host for the rest of this batch.
now+=86400000;c.stamp=now;c.fetchMode='429';c.calls.length=0;
sql.exec("DELETE FROM ai_v2_candidates; UPDATE library_source_config SET state=CASE WHEN adapter='crossref' THEN 'active' ELSE 'paused' END,last_checked=0,next_poll=0,lease_until=0");
result=await run('rrPoll(db,env,stamp)');assert.equal(result.polled,1);assert.equal(result.failed,1);assert.equal(c.calls.length,1);
assert.equal(sql.prepare("SELECT count(*) n FROM library_source_config WHERE lease_until>0").get().n,0);
// Newly added journals are visible to five-minute readiness and resolve work.
sql.exec("DELETE FROM ai_v2_candidates; UPDATE library_source_config SET state='active' WHERE id='olh-genealogy-critique'");
put.run('resolve-new','olh-genealogy-critique','Fixture','https://doi.org/10.16995/gc.31073','{}',Math.floor(now/1000));
run("v2ReviewReady=()=>false;v2PaidEnabled=()=>false;rrResolveOne=async()=> 'resolved-new-source'");
assert.equal(await run("collectorRegularReady(db,env,stamp,'review')"),true);
assert.equal(await run("collectorActiveWork(db,env,stamp,'resolve')"),'resolved-new-source');
console.log('PASS: 26-source daily coverage, 11:11 discovery hours, three per batch, fixed continuation, exact metrics, backlog and daily cap, 429 host isolation, new resolver sources and zero model spend.');
