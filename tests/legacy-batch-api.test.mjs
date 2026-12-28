import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Worker} from 'node:worker_threads';
import {DatabaseSync} from 'node:sqlite';
import {webcrypto} from 'node:crypto';
import vm from 'node:vm';
const load=p=>readFileSync(new URL('../deploy/pages/'+p,import.meta.url),'utf8');
const curation=load('curation.js');
const token='a'.repeat(64);
function fixture(){
 const sql=new DatabaseSync(':memory:');
 sql.exec("CREATE TABLE library_items(id TEXT PRIMARY KEY,stage TEXT,live TEXT,action TEXT,changed INTEGER); CREATE TABLE articles(id TEXT PRIMARY KEY);");
 sql.exec(load('migrations/009-ai-pipeline-v2.sql'));
 sql.exec(load('migrations/017-legacy-translation.sql'));
 sql.exec("UPDATE legacy_translation_settings SET enabled=1,budget_micro=5000000");
 sql.exec(load('migrations/022-unified-legacy-budget-batch.sql'));
 sql.exec(load('migrations/023-unified-monthly-budget.sql'));
 sql.exec('CREATE TABLE curation_settings(id INTEGER,enabled INTEGER); INSERT INTO curation_settings VALUES(1,1); CREATE TABLE publication_policy(id INTEGER,enabled INTEGER); INSERT INTO publication_policy VALUES(1,1);');
 const db={first:async(q,...a)=>sql.prepare(q).get(...a),all:async(q,...a)=>sql.prepare(q).all(...a),run:async(q,...a)=>({meta:{changes:Number(sql.prepare(q).run(...a).changes)}})};
 let calls=0,hold=null,stepResult='ok';const modes=[];let capacity=[{day:5,minute:3}];
 const c=vm.createContext({Response,URL,TextEncoder,TextDecoder,crypto:webcrypto,Date,RequestError:class extends Error{constructor(status,message){super(message);this.status=status;}},connectDatabase:()=>db,legacySplit:()=>true,legacyReady:async()=>true,legacyTasks:()=>db,time:()=>1800000000,legacyArticleIds:['a'],v2PaidEnabled:()=>true,v2PublishEnabled:()=>true,legacyReviewReady:()=>true,v2ExecutionWindow:()=>true,v2Spend:async()=>Number(sql.prepare("SELECT COALESCE(sum(COALESCE(actual,reserved)),0) n FROM ai_v2_spend WHERE month='2027-01'").get().n),taskControl:()=>db,collectorBudgetDB:()=>({...db,usage:()=>({rows:1})}),collectorAdaptiveSettle:async()=>{},v2ReviewPoolEnabled:()=>true,v2ReviewCapacity:async()=>capacity,legacyStep:async(_db,_env,options)=>{calls++;modes.push(!!options?.reviewOnly);if(hold)await hold;return typeof stepResult==='function'?stepResult(options):stepResult;},legacyManage:async(_,action)=>{if(action==='legacy-stop')sql.exec('UPDATE legacy_translation_settings SET enabled=0');if(action==='legacy-start')sql.exec('UPDATE legacy_translation_settings SET enabled=1');}});
 vm.runInContext(curation.slice(curation.indexOf('function budgetDB('),curation.indexOf('function v2ModelUpgrade(')),c);
 vm.runInContext(load('legacy-batch-api.js')+';globalThis.api={legacyBatchFetch,legacyBatchClaim,legacyBatchRelease,legacyScheduledStep}',c);
 const env={AI_LEGACY_BATCH_API:'true',AI_COLLECTOR_PROFILE:'production',AI_LEGACY_LOCAL_ONLY:'true',LEGACY_BATCH_TOKEN:token};
 const fetch=(route,{method='GET',auth=token,body,extra={}}={})=>c.api.legacyBatchFetch(new Request('https://example.com/internal/batch/'+route,{method,headers:{authorization:'Bearer '+auth,...(body===undefined?{}:{'content-type':'application/json'})},...(body===undefined?{}:{body:JSON.stringify(body)})}),{...env,...extra});
 return {sql,db,c,fetch,get calls(){return calls;},pauseSteps(p){hold=p;},modes,setResult(r){stepResult=r;},setCapacity(r){capacity=r;}};
}
test('unified month cap removes lifetime restriction and retains stop switch, outstanding reservations and month rollover',()=>{
 const f=fixture();try{
  const put=f.sql.prepare("INSERT INTO ai_v2_spend VALUES(?,?,'deepseek-flash',?,NULL,0)");
  put.run('legacy:old','2026-12',19000000);
  put.run('legacy:current','2027-01',10000000);
  put.run('doc:core:new','2027-01',19999999);
  assert.throws(()=>put.run('legacy:over','2027-01',2),/ai_v2_budget_cap/);
  put.run('legacy:last','2027-01',1);
  f.sql.exec('UPDATE legacy_translation_settings SET enabled=0');
  assert.throws(()=>put.run('legacy:stopped','2027-02',1),/legacy_translation_budget/);
  f.sql.exec('UPDATE legacy_translation_settings SET enabled=1');
  put.run('legacy:next','2027-02',1);
 }finally{f.sql.close();}
});
test('API refuses unauthorized and preview requests, unexpected methods and arbitrary model input',async()=>{
 const f=fixture();try{
  assert.equal((await f.fetch('status',{auth:'b'.repeat(64)})).status,401);
  assert.equal((await f.fetch('status',{extra:{AI_COLLECTOR_PROFILE:'preview'}})).status,404);
  assert.equal((await f.fetch('status',{extra:{AI_LEGACY_BATCH_API:'false'}})).status,404);
  assert.equal((await f.fetch('status',{extra:{AI_SHARED_BUDGET:'true'}})).status,404);
  assert.equal((await f.fetch('step')).status,405);
  assert.equal((await f.fetch('step',{method:'POST',body:{model:'arbitrary'}})).status,400);
  assert.equal((await f.fetch('retry',{method:'POST',body:{id:'unknown'}})).status,400);
  assert.equal((await f.fetch('step',{method:'POST',body:{x:'a'.repeat(2000)}})).status,413);
  assert.equal(f.calls,0);
  const s=await (await f.fetch('status')).json();
  assert.equal(s.monthBudget,30000000);assert.equal(s.active,0);
 }finally{f.sql.close();}
});
test('atomic four-slot claim, stale release cannot steal a lease, stop blocks new claims',async()=>{
 const f=fixture();try{
  const slots=await Promise.all(Array.from({length:5},(_,i)=>f.c.api.legacyBatchClaim(f.db,100,'token-'+i)));
  assert.deepEqual(slots.filter(Boolean).map(x=>x.slot),[1,2,3,4]);
  await f.c.api.legacyBatchRelease(f.db,1,'wrong');
  assert.equal(await f.c.api.legacyBatchClaim(f.db,101,'new'),undefined);
  await f.c.api.legacyBatchRelease(f.db,1,'token-0');
  assert.equal((await f.c.api.legacyBatchClaim(f.db,102,'new')).slot,1);
  f.sql.exec('UPDATE legacy_translation_settings SET enabled=0');
  assert.equal(await f.c.api.legacyBatchClaim(f.db,2000,'expired'),undefined);
 }finally{f.sql.close();}
});
test('authenticated step respects monthly cap and paused queue, leaves no slot after successful work',async()=>{
 const f=fixture();try{
  const step=()=>f.fetch('step',{method:'POST',body:{}});
  assert.equal((await step()).status,200);assert.equal(f.calls,1);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM legacy_batch_slots WHERE token IS NOT NULL').get().n,0);
  assert.equal((await f.fetch('stop',{method:'POST',body:{}})).status,200);
  const paused=await step();assert.equal(paused.status,429);assert.equal((await paused.json()).code,'paused');assert.equal(f.calls,1);
  assert.equal((await f.fetch('start',{method:'POST',body:{}})).status,200);
  f.sql.exec("INSERT INTO ai_v2_spend VALUES('doc:core:max','2027-01','deepseek-flash',30000000,NULL,0)");
  const capped=await step();assert.equal(capped.status,409);assert.equal((await capped.json()).code,'monthly_budget_exhausted');assert.equal(f.calls,1);
 }finally{f.sql.close();}
});

test('diagnostics distinguish active slots and database quota; no extra model call',async()=>{
 const f=fixture();try{
  for(let i=0;i<4;i++)assert.ok(await f.c.api.legacyBatchClaim(f.db,1800000000,'diagnostic-'+i));
  let r=await f.fetch('step',{method:'POST',body:{}});
  assert.equal(r.status,429);assert.equal((await r.json()).code,'slots_busy');
  f.sql.exec("UPDATE legacy_batch_slots SET token=NULL,expires=0");
  f.sql.prepare("INSERT INTO ai_v2_quota(provider,period,used) VALUES(?,?,?)").run('collector-read-budget',new Date(1800000000*1000).toISOString().slice(0,10),840000);
  r=await f.fetch('step',{method:'POST',body:{}});
  assert.equal(r.status,429);assert.equal((await r.json()).code,'d1_read_budget_exhausted');
  assert.equal(f.calls,0);
 }finally{f.sql.close();}
});

test('concurrent new and legacy reservations cannot oversubscribe the shared monthly cap', async()=>{
 const dir=mkdtempSync(join(tmpdir(),'aletheia-ledger-'));
 const path=join(dir,'budget.sqlite');
 const db=new DatabaseSync(path);
 try{
  db.exec("CREATE TABLE library_items(id TEXT PRIMARY KEY,stage TEXT,live TEXT,action TEXT,changed INTEGER); CREATE TABLE articles(id TEXT PRIMARY KEY);");
  for(const name of ['009-ai-pipeline-v2.sql','010-ai-v2-budget-boundary.sql','017-legacy-translation.sql','022-unified-legacy-budget-batch.sql','023-unified-monthly-budget.sql'])db.exec(load('migrations/'+name));
  db.exec("UPDATE legacy_translation_settings SET enabled=1; INSERT INTO ai_v2_spend VALUES('prior','2027-01','deepseek-flash',29999999,NULL,0)");
  const code=`
    const { DatabaseSync }=require('node:sqlite');
    const { parentPort,workerData }=require('node:worker_threads');
    const sql=new DatabaseSync(workerData.path);
    sql.exec('PRAGMA busy_timeout=5000');
    try{
      sql.prepare("INSERT INTO ai_v2_spend VALUES(?,'2027-01','deepseek-flash',1,NULL,0)").run(workerData.id);
      parentPort.postMessage('reserved');
    }catch(error){parentPort.postMessage(error.message);}
    finally{sql.close();}
  `;
  const reserve=id=>new Promise((resolve,reject)=>{
   const worker=new Worker(code,{eval:true,workerData:{id,path}});
   worker.once('message',resolve);
   worker.once('error',reject);
  });
  const results=await Promise.all([reserve('doc:core:one'),reserve('legacy:core:two')]);
  assert.equal(results.filter(x=>x==='reserved').length,1);
  assert.match(results.find(x=>x!=='reserved'),/ai_v2_budget_cap/);
  assert.equal(db.prepare("SELECT sum(reserved) AS used FROM ai_v2_spend WHERE month='2027-01'").get().used,30000000);
  db.exec(load('task-cutover/preview-budget-fence.sql'));
  assert.throws(()=>db.exec("INSERT INTO ai_v2_spend VALUES('preview','2027-02','deepseek-flash',1,NULL,0)"),/shared_budget_moved/);
  db.exec(load('task-cutover/preview-budget-unfence.sql'));
  db.exec(load('task-cutover/rollback-monthly-budget-20.sql'));
  assert.throws(()=>db.exec("INSERT INTO ai_v2_spend VALUES('next','2027-02','deepseek-flash',20000001,NULL,0)"),/ai_v2_budget_cap/);
  assert.equal(db.prepare('SELECT count(*) AS count FROM ai_v2_spend').get().count,2);
 }finally{db.close();rmSync(dir,{recursive:true,force:true});}
});

test('scheduled burst reuses slots, starts at most one translation and reviews immediately',async()=>{
 const f=fixture();try{
  f.setResult(options=>options?.reviewOnly?'历史译文复核通过：1/2':'历史翻译片段已保存，待独立复核：1/2');
  const env={AI_COLLECTOR_PROFILE:'production',AI_COLLECTOR_HIGH_THROUGHPUT:'true',AI_LEGACY_BATCH_API:'true'};
  const result=await f.c.api.legacyScheduledStep(f.db,env);
  assert.match(result,/待独立复核.*复核通过/);
  assert.deepEqual(f.modes,[false,true]);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM legacy_batch_slots WHERE token IS NOT NULL').get().n,0);
  await f.c.api.legacyScheduledStep(f.db,{...env,AI_LEGACY_SCHEDULE_BURST:'false'});
  assert.deepEqual(f.modes,[false,true,false]);
 }finally{f.sql.close();}
});
test('two due review checkpoints use two distinct slots and the second step is review-only',async()=>{
 const f=fixture();try{
  const insert=f.sql.prepare("INSERT INTO legacy_translation_jobs(article,source_revision,source_hash,total,changed,pending) VALUES(?,1,'hash',2,0,?)");
  for(const id of ['a','b']){f.sql.prepare('INSERT INTO articles(id) VALUES(?)').run(id);insert.run(id,JSON.stringify({translations:{0:'译文'},retryIds:[],counts:{}}));}
  let resolve;const hold=new Promise(r=>{resolve=r});f.pauseSteps(hold);
  const env={AI_COLLECTOR_PROFILE:'production',AI_COLLECTOR_HIGH_THROUGHPUT:'true',AI_LEGACY_BATCH_API:'true'};
  const work=f.c.api.legacyScheduledStep(f.db,env);
  await new Promise(r=>setImmediate(r));
  try{
   assert.equal(f.sql.prepare('SELECT count(*) n FROM legacy_batch_slots WHERE token IS NOT NULL').get().n,2);
   assert.deepEqual(f.modes,[false,true]);
  }finally{resolve();await work;}
  assert.equal(f.sql.prepare('SELECT count(*) n FROM legacy_batch_slots WHERE token IS NOT NULL').get().n,0);
  f.setCapacity([{day:1,minute:1}]);await f.c.api.legacyScheduledStep(f.db,env);
  assert.deepEqual(f.modes,[false,true,false]);
 }finally{f.sql.close();}
});

test('accelerated scheduled slots are review-only including both concurrent leases and rollback mode',async()=>{
 const f=fixture();try{
  const insert=f.sql.prepare("INSERT INTO legacy_translation_jobs(article,source_revision,source_hash,total,changed,pending) VALUES(?,1,'hash',2,0,?)");
  for(const id of ['a','b']){f.sql.prepare('INSERT INTO articles(id) VALUES(?)').run(id);insert.run(id,JSON.stringify({translations:{0:'译文'},retryIds:[],counts:{}}));}
  const env={AI_COLLECTOR_PROFILE:'production',AI_COLLECTOR_HIGH_THROUGHPUT:'true',AI_LEGACY_BATCH_API:'true'};
  await f.c.api.legacyScheduledStep(f.db,env,{reviewOnly:true});
  assert.deepEqual(f.modes,[true,true]);
  await f.c.api.legacyScheduledStep(f.db,{...env,AI_LEGACY_SCHEDULE_BURST:'false'},{reviewOnly:true});
  assert.deepEqual(f.modes,[true,true,true]);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM legacy_batch_slots WHERE token IS NOT NULL').get().n,0);
  assert.equal(await f.c.api.legacyScheduledStep(f.db,{...env,AI_LEGACY_BATCH_API:'false'},{reviewOnly:true}),null);
  assert.deepEqual(f.modes,[true,true,true]);
 }finally{f.sql.close();}
});
