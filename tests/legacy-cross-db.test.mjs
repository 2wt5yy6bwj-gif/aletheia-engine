import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,readdirSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
const load=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const digest=async s=>createHash('sha256').update(s).digest('hex');
const time=()=>1800000000;
const modelCall=async()=>{throw Error('Unexpected model call during publication')};
const ctx=vm.createContext({TextEncoder,console,audienceSensitive:/成人敏感/,digest,time,crypto:{randomUUID},v2PaidEnabled:()=>true,v2PublishEnabled:()=>true,v2SafeWindow:()=>true,v2IndependentReady:()=>true,v2PaidJSON:modelCall,v2IndependentJSON:modelCall});
vm.runInContext(load('deploy/pages/curation.js'),ctx);
vm.runInContext(load('deploy/pages/auto-publication.js'),ctx);
vm.runInContext(load('deploy/pages/quality.js'),ctx);
vm.runInContext(load('deploy/pages/legacy-translation.js')+';globalThis.api={legacyPlan,legacyAssemble,legacyStage,legacyReplay,legacyReady,legacyTasks,legacyStep,legacyManage,legacyCanRetry,legacyStatus,legacySpent};',ctx);
Object.assign(ctx,{v2PaidEnabled:()=>true,v2PublishEnabled:()=>true,v2SafeWindow:()=>true,v2PaidJSON:modelCall,v2IndependentJSON:modelCall,v2IndependentReady:()=>true});
const a=ctx.api;
const originalParseTranslations=ctx.v2ParseTranslations;
function adapter(sql){
 const db={first:async(q,...args)=>sql.prepare(q).get(...args),all:async(q,...args)=>sql.prepare(q).all(...args),run:async(q,...args)=>({meta:{changes:Number(sql.prepare(q).run(...args).changes)}}),stmt:(q,...args)=>({q,args}),batch:async stmts=>{sql.exec('BEGIN');try{const out=stmts.map(s=>({meta:{changes:Number(sql.prepare(s.q).run(...s.args).changes)}}));sql.exec('COMMIT');return out;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 return db;
}
async function fixture(fresh=false){
 const core=new DatabaseSync(':memory:'),tasks=new DatabaseSync(':memory:');
 for(const x of [core,tasks])x.exec('PRAGMA foreign_keys=ON');
 if(fresh){
 for(const [db,directory] of [[core,'migrations'],[tasks,'task-migrations']]){
  for(const file of readdirSync(new URL('../deploy/pages/'+directory+'/',import.meta.url)).filter(x=>x.endsWith('.sql')).sort()){
   db.exec(load('deploy/pages/'+directory+'/'+file));
  }
  assert.equal(db.prepare('PRAGMA quick_check').get().quick_check,'ok');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(),[]);
 }
 core.exec('UPDATE legacy_translation_settings SET enabled=1,budget_micro=5000000; UPDATE curation_settings SET enabled=1; UPDATE publication_policy SET enabled=1');
 }else{
 core.exec("CREATE TABLE articles(id TEXT PRIMARY KEY,draft TEXT NOT NULL,published TEXT,revision INTEGER NOT NULL); CREATE TABLE legacy_translation_settings(id INTEGER PRIMARY KEY,enabled INTEGER,budget_micro INTEGER); INSERT INTO legacy_translation_settings VALUES(1,1,5000000); CREATE TABLE curation_settings(id INTEGER PRIMARY KEY,enabled INTEGER); INSERT INTO curation_settings VALUES(1,1); CREATE TABLE publication_policy(id INTEGER PRIMARY KEY,enabled INTEGER); INSERT INTO publication_policy VALUES(1,1);");
 core.exec(load('deploy/pages/migrations/002-article-history.sql'));
 core.exec(load('deploy/pages/migrations/018-legacy-publication-receipts.sql'));
 tasks.exec("CREATE TABLE articles(id TEXT PRIMARY KEY);CREATE TABLE ai_v2_spend(request TEXT PRIMARY KEY,month TEXT,model TEXT,reserved INTEGER,actual INTEGER,created INTEGER);");
 tasks.exec(load('deploy/pages/migrations/017-legacy-translation.sql'));
 tasks.exec(load('deploy/pages/task-migrations/002-legacy-outbox.sql'));
 }
 const doc={title:'A',sections:[{heading:'原文',body:'An original paragraph.'}],content:{sections:[{heading:'原文',blocks:[{type:'paragraph',text:'An original paragraph.'}]}]},sourceInfo:{sourceUrl:'https://example.org',sourceRights:'原著属公有领域'}};
 const raw=JSON.stringify(doc),hash=await digest(raw),plan=a.legacyPlan(doc),progress=JSON.stringify({0:'原文段落。'}),next=a.legacyAssemble(doc,plan,JSON.parse(progress));
 core.prepare("INSERT INTO articles VALUES('a',?,?,1)").run(raw,raw);
 tasks.exec("INSERT INTO articles VALUES('a')");
 tasks.prepare("INSERT INTO legacy_translation_jobs(article,source_revision,source_hash,state,cursor,total,progress,lease_token,lease_until,changed) VALUES('a',1,?,'running',1,1,?,'token',?,?)").run(hash,progress,time()+900,time());
 const db=adapter(core),task=adapter(tasks);db.legacyTask=()=>task;
 const job=await task.first('SELECT * FROM legacy_translation_jobs');
 const stage=()=>a.legacyStage(task,job,'token',next);
 const state=()=>({article:core.prepare("SELECT revision FROM articles WHERE id='a'").get().revision,receipts:core.prepare('SELECT count(*) n FROM legacy_publish_receipts').get().n,history:core.prepare('SELECT count(*) n FROM article_history').get().n,job:tasks.prepare('SELECT state FROM legacy_translation_jobs').get().state,outbox:tasks.prepare('SELECT state FROM legacy_publish_outbox').get()?.state});
 return {core,tasks,db,task,job,stage,state,close:()=>{core.close();tasks.close()}};
}
test('empty migrated databases publish exactly once even after a lost acknowledgement',async()=>{
 const f=await fixture(true);try{
  assert.equal(await a.legacyReady(f.db),true);
  await f.stage();assert.deepEqual(f.state(),{article:1,receipts:0,history:1,job:'queued',outbox:'pending'});
  const broken={...f.task,batch:async()=>{throw Error('ack lost')}};
  await assert.rejects(a.legacyReplay(f.db,broken),/ack lost/);
  assert.deepEqual(f.state(),{article:2,receipts:1,history:2,job:'queued',outbox:'pending'});
  f.core.exec("UPDATE articles SET draft='new draft',revision=3 WHERE id='a'");
  f.core.exec('UPDATE publication_policy SET enabled=0');
  await a.legacyReplay(f.db,f.task);
  assert.deepEqual(f.state(),{article:3,receipts:1,history:3,job:'published',outbox:'acknowledged'});
  assert.equal(await a.legacyReplay(f.db,f.task),null);
  assert.throws(()=>f.core.exec("DELETE FROM legacy_publish_receipts"),/immutable/);
  assert.throws(()=>f.tasks.exec("UPDATE legacy_publish_outbox SET content_hash='changed'"),/immutable/);
 }finally{f.close()}
});
test('paused publishing and editorial revision changes fail closed',async()=>{
 const f=await fixture();try{
  await f.stage();f.core.exec('UPDATE publication_policy SET enabled=0');
  assert.match(await a.legacyReplay(f.db,f.task),/暂停/);
  assert.equal(f.state().article,1);assert.equal(f.state().outbox,'pending');
  f.core.exec("UPDATE articles SET draft='edited',revision=2; UPDATE publication_policy SET enabled=1");
  assert.match(await a.legacyReplay(f.db,f.task),/隔离/);
  assert.deepEqual(f.state(),{article:2,receipts:0,history:2,job:'held',outbox:'held'});
 }finally{f.close()}
});
test('expired or wrong lease cannot stage, altered progress cannot publish',async()=>{
 const f=await fixture();try{
  await assert.rejects(a.legacyStage(f.task,f.job,'wrong',{}),/租约/);
  assert.equal(f.state().receipts,0);assert.equal(f.state().outbox,undefined);
  f.tasks.exec('UPDATE legacy_translation_jobs SET lease_until=0');
  await assert.rejects(f.stage(),/租约/);
  f.tasks.exec('UPDATE legacy_translation_jobs SET lease_until='+String(time()+900));
  await f.stage();f.tasks.exec("UPDATE legacy_translation_jobs SET progress='{}'");
  assert.match(await a.legacyReplay(f.db,f.task),/校验/);
  assert.deepEqual(f.state(),{article:1,receipts:0,history:1,job:'held',outbox:'held'});
 }finally{f.close()}
});
test('missing receipts migration fails closed and old job writer fence reversible',async()=>{
 const f=await fixture();try{
  assert.equal(await a.legacyReady({...f.db,first:async()=>null}),false);
  f.tasks.exec(load('deploy/pages/task-cutover/core-legacy-fence.sql'));
  assert.throws(()=>f.tasks.exec('UPDATE legacy_translation_jobs SET changed=changed'),/task_legacy_moved/);
  f.tasks.exec(load('deploy/pages/task-cutover/core-legacy-unfence.sql'));
  f.tasks.exec('UPDATE legacy_translation_jobs SET changed=changed');
 }finally{f.close()}
});

test('scheduled legacyStep claims the migrated ready job and publishes without model calls',async()=>{
 const f=await fixture();try{
  f.tasks.exec("UPDATE legacy_translation_jobs SET state='queued',lease_token=NULL,lease_until=0");
  assert.match(await a.legacyStep(f.db,{}),/已正式发布/);
  assert.deepEqual(f.state(),{article:2,receipts:1,history:2,job:'published',outbox:'acknowledged'});
 }finally{f.close()}
});
test('lost core transaction response is recovered from immutable receipt',async()=>{
 const f=await fixture();try{
  await f.stage();
  const broken={...f.db,batch:async stmts=>{await f.db.batch(stmts);throw Error('response lost')}};
  await assert.rejects(a.legacyReplay(broken,f.task),/response lost/);
  assert.equal(f.state().article,2);assert.equal(f.state().receipts,1);assert.equal(f.state().outbox,'pending');
  await a.legacyReplay(f.db,f.task);
  assert.deepEqual(f.state(),{article:2,receipts:1,history:2,job:'published',outbox:'acknowledged'});
 }finally{f.close()}
});
test('production opts into historical task DB only; preview cannot reference it',()=>{
 const c=JSON.parse(load('tests/fixtures/deployment-topology.json'));
 assert.equal(c.env.production.vars.AI_TASK_LEGACY_DB,'true');
 assert.equal(c.env.production.vars.AI_TASK_CONTROL_DB,'true');
 assert.equal(c.env.preview.vars.AI_TASK_LEGACY_DB,'false');
 assert.equal(c.env.preview.d1_databases.some(x=>x.binding==='TASK_DB'),false);
});

test('old pending batch keeps approved segments and retries only the failed segment',async()=>{
 const f=await fixture();
 const saved={v2PaidJSON:ctx.v2PaidJSON,v2IndependentJSON:ctx.v2IndependentJSON};
 try{
  const doc=JSON.parse(f.core.prepare('SELECT published FROM articles').get().published);
  doc.sections[0].body='Ein erster Satz.\n\nEin zweiter Satz.';
  const raw=JSON.stringify(doc),hash=await digest(raw);
  f.core.prepare('UPDATE articles SET draft=?,published=?,revision=2').run(raw,raw);
  f.tasks.prepare("UPDATE legacy_translation_jobs SET state='queued',cursor=0,source_revision=2,source_hash=?,progress='{}',pending=?,lease_token=NULL,lease_until=0").run(hash,JSON.stringify({0:'第一个句子。',1:'漏译。'}));
  ctx.v2GlossaryFor=()=>[];
  ctx.v2ParseTranslations=(r,ids)=>Object.fromEntries(ids.map((id,i)=>[id,r.translations[i].text]));
  const calls=[];
  ctx.v2IndependentJSON=async(db,env,role,prompt,{units},valid)=>{
   calls.push([role,Array.from(units,u=>u.id)]);
   const verdict={failedIds:units.length===2?[1]:[],audienceIds:[],warningIds:[0].filter(id=>units.some(u=>u.id===id)),reason:'漏译'};
   assert.ok(valid(verdict));
   return verdict;
  };
  ctx.v2PaidJSON=async(db,env,model,prompt,{units})=>{
   calls.push(['translate',Array.from(units,u=>u.id)]);
   return {translations:units.map(({id})=>({id,text:'第二个句子。'}))};
  };
  assert.match(await a.legacyStep(f.db,{}),/返工/);
  const partiallyReviewed=f.tasks.prepare('SELECT cursor,source_hash,progress FROM legacy_translation_jobs').get();
  assert.equal(partiallyReviewed.cursor,0);
  assert.equal(partiallyReviewed.source_hash,hash);
  assert.deepEqual(JSON.parse(partiallyReviewed.progress),{0:'第一个句子。'});
  assert.match(await a.legacyStep(f.db,{}),/已保存/);
  assert.match(await a.legacyStep(f.db,{}),/1\/1/);
  assert.deepEqual(calls,[['fidelity',[0,1]],['translate',[1]],['fidelity',[1]]]);
  assert.match(await a.legacyStep(f.db,{}),/已正式发布/);
  assert.equal(f.state().receipts,1);
 }finally{
  Object.assign(ctx,saved);
  f.close();
 }
});


test('audience rejection holds independently of fidelity and never publishes',async()=>{
 const f=await fixture();
 const saved={v2PaidJSON:ctx.v2PaidJSON,v2IndependentJSON:ctx.v2IndependentJSON};
 try{
  f.tasks.prepare("UPDATE legacy_translation_jobs SET state='queued',cursor=0,progress='{}',pending=?,quality_retries=0,lease_token=NULL,lease_until=0,reason=''").run(JSON.stringify({0:'错误译文。'}));
  ctx.v2PaidJSON=async()=>{throw Error('repair must not run until the next leased step')};
  ctx.v2IndependentJSON=async(db,env,role)=>role==='audience'?{audience_tier:'club_adult',reason:'样本文字包含需要隔离的成人内容',minors:false,nonconsensual:false,exploitation:false,graphic:true}:{failedIds:[],audienceIds:[0],warningIds:[],reason:''};
  assert.match(await a.legacyStep(f.db,{}),/隔离：受众/);
  const job=f.tasks.prepare('SELECT state,quality_retries,progress,pending,reason FROM legacy_translation_jobs').get();
  assert.equal(job.state,'held');
  assert.equal(job.quality_retries,0);
  assert.deepEqual(JSON.parse(job.progress),{});
  assert.deepEqual(JSON.parse(job.pending),{translations:{0:'错误译文。'},retryIds:[],counts:{}});
  assert.equal(f.state().receipts,0);
  assert.match(job.reason,/受众独立复核未通过/);
 }finally{
  Object.assign(ctx,saved);
  f.close();
 }
});


test('temporary review limits retry before the next hourly lease',async()=>{
 const f=await fixture();
 const saved={v2IndependentJSON:ctx.v2IndependentJSON};
 try{
  f.tasks.prepare("UPDATE legacy_translation_jobs SET state='queued',cursor=0,progress='{}',pending=?,quality_retries=0,lease_token=NULL,lease_until=0,reason=''").run(JSON.stringify({0:'待复核译文。'}));
  ctx.v2IndependentJSON=async()=>{throw Error('独立复核日限额')};
  assert.match(await a.legacyStep(f.db,{}),/额度/);
  const job=f.tasks.prepare('SELECT state,pending,quality_retries,next_attempt,reason FROM legacy_translation_jobs').get();
  assert.equal(job.state,'queued');
  assert.ok(job.pending);
  assert.equal(job.quality_retries,0);
  assert.equal(job.next_attempt,time()+3300);
  assert.match(job.reason,/日限额/);
 }finally{
  Object.assign(ctx,saved);
  f.close();
 }
});

test('quality repair permits exactly three attempts per failed segment on the original schema',async()=>{
 const f=await fixture();
 const saved={v2PaidJSON:ctx.v2PaidJSON,v2IndependentJSON:ctx.v2IndependentJSON};
 try{
  f.tasks.prepare("UPDATE legacy_translation_jobs SET state='queued',cursor=0,progress='{}',pending=?,lease_token=NULL,lease_until=0").run(JSON.stringify({0:'原来的译文。'}));
  let repairs=0;
  ctx.v2IndependentJSON=async(db,env,role,prompt,data,valid)=>{
   const result={failedIds:[0],audienceIds:[],warningIds:[],reason:'漏译最后一句'};
   assert.equal(role,'fidelity');
   assert.ok(valid(result));
   return result;
  };
  ctx.v2PaidJSON=async()=>({translations:[{id:0,text:'返工译文 '+ ++repairs}]});
  assert.match(await a.legacyStep(f.db,{}),/返工/);
  for(let i=0;i<3;i++){
   assert.match(await a.legacyStep(f.db,{}),/已保存/);
   assert.match(await a.legacyStep(f.db,{}),i===2?/隔离/:/返工/);
  }
  assert.equal(repairs,3);
  assert.equal(f.tasks.prepare('SELECT state FROM legacy_translation_jobs').get().state,'held');
  assert.equal(f.state().receipts,0);
 }finally{Object.assign(ctx,saved);f.close();}
});

test('withdrawn source stays private until an approved full translation is published',async()=>{
 const f=await fixture();
 try{
  const id='psy-freud-repetition';
  const raw=f.core.prepare('SELECT published FROM articles').get().published;
  f.core.prepare('INSERT INTO articles VALUES(?,?,?,1)').run(id,raw,raw);
  f.core.prepare("INSERT OR IGNORE INTO article_history(article,revision,draft,published,action,changed) VALUES(?,1,?,?,'publish',?)").run(id,raw,raw,time());
  f.core.prepare('UPDATE articles SET published=NULL,revision=2 WHERE id=?').run(id);
  f.tasks.prepare("INSERT INTO articles(id) VALUES(?)").run(id);
  f.tasks.prepare("INSERT INTO legacy_translation_jobs(article,source_revision,source_hash,state,cursor,total,progress,changed) VALUES(?,2,?,'queued',0,1,'{}',?)").run(id,await digest(raw),time());
  assert.equal(f.core.prepare('SELECT published FROM articles WHERE id=?').get(id).published,null);
  f.tasks.prepare("UPDATE legacy_translation_jobs SET cursor=1,progress=? WHERE article=?").run(JSON.stringify({0:'已经独立核对的译文。'}),id);
  assert.match(await a.legacyStep(f.db,{}),/已正式发布/);
  assert.equal(f.core.prepare('SELECT published_revision FROM legacy_publish_receipts WHERE article=?').get(id).published_revision,3);
 }finally{f.close();}
});

test('missing audience provider leaves the job unclaimed and makes no model calls',async()=>{
 const f=await fixture();
 try{
  f.tasks.exec("UPDATE legacy_translation_jobs SET state='queued',cursor=0,progress='{}',lease_token=NULL,lease_until=0");
  const before=await f.task.first('SELECT * FROM legacy_translation_jobs');
  ctx.v2IndependentReady=(env,role)=>role==='fidelity';
  assert.equal(await a.legacyStep(f.db,{}),null);
  assert.deepEqual(await f.task.first('SELECT * FROM legacy_translation_jobs'),before);
 }finally{ctx.v2IndependentReady=()=>true;f.close();}
});

test('expired translation lease and replaced review lease cannot report saved progress',async()=>{
 const f=await fixture();
 try{
  f.tasks.exec("UPDATE legacy_translation_jobs SET state='queued',cursor=0,progress='{}',lease_token=NULL,lease_until=0");
  ctx.v2PaidJSON=async()=>{
   f.tasks.exec('UPDATE legacy_translation_jobs SET lease_until=0');
   return {translations:[{id:0,text:'暂存译文。'}]};
  };
  await assert.rejects(a.legacyStep(f.db,{}),/租约已失效/);
  assert.equal((await f.task.first('SELECT pending FROM legacy_translation_jobs')).pending,null);

  f.tasks.exec(`UPDATE legacy_translation_jobs SET pending='{"0":"待复核。"}'`);
  ctx.v2IndependentJSON=async()=>{
   f.tasks.exec("UPDATE legacy_translation_jobs SET lease_token='replacement'");
   return {failedIds:[],audienceIds:[],warningIds:[],reason:''};
  };
  await assert.rejects(a.legacyStep(f.db,{}),/租约已失效/);
  const job=await f.task.first('SELECT cursor,progress,pending,lease_token FROM legacy_translation_jobs');
  assert.deepEqual({...job},{cursor:0,progress:'{}',pending:'{"0":"待复核。"}',lease_token:'replacement'});
 }finally{Object.assign(ctx,{v2PaidJSON:modelCall,v2IndependentJSON:modelCall});f.close();}
});

test('invalid audience reason is held immediately with the original checkpoint',async()=>{
 const f=await fixture();
 try{
  const pending=JSON.stringify({0:'待复核。'});
  await f.task.run("UPDATE legacy_translation_jobs SET state='queued',cursor=0,progress='{}',pending=?",pending);
  const calls=[];
  ctx.v2IndependentJSON=async(db,env,role,prompt,data,valid)=>{
   calls.push(role);
   const verdict=role==='audience'?{audience_tier:'public_academic',reason:null,minors:false,nonconsensual:false,exploitation:false,graphic:false}:{failedIds:[],audienceIds:[0],warningIds:[],reason:''};
   assert.ok(valid(verdict));
   return verdict;
  };
  assert.match(await a.legacyStep(f.db,{}),/隔离：受众/);
  const job=await f.task.first('SELECT state,pending,attempts,reason FROM legacy_translation_jobs');
  assert.deepEqual({...job},{state:'held',pending,attempts:0,reason:'受众独立复核无效，须人工核验'});
  assert.equal(await a.legacyStep(f.db,{}),null);
  assert.deepEqual(calls,['fidelity','audience']);
 }finally{ctx.v2IndependentJSON=modelCall;f.close();}
});

test('paused pending outbox skips the blocked head and leaves the intent intact',async()=>{
 const f=await fixture();
 try{
  await f.stage();
  f.core.exec('UPDATE publication_policy SET enabled=0');
  const raw=f.core.prepare("SELECT published FROM articles WHERE id='a'").get().published;
  f.core.prepare("INSERT INTO articles VALUES('b',?,?,1)").run(raw,raw);
  f.tasks.exec("INSERT INTO articles VALUES('b')");
  await f.task.run("INSERT INTO legacy_translation_jobs(article,source_revision,source_hash,total,changed) VALUES('b',1,?,1,?)",await digest(raw),time());
  ctx.v2PaidJSON=async()=>({translations:[{id:0,text:'另一篇的译文。'}]});
  assert.match(await a.legacyStep(f.db,{}),/片段已保存/);
  assert.deepEqual(f.state(),{article:1,receipts:0,history:2,job:'queued',outbox:'pending'});
  assert.match((await f.task.first("SELECT pending FROM legacy_translation_jobs WHERE article='b'")).pending,/另一篇的译文/);
 }finally{ctx.v2PaidJSON=modelCall;f.close();}
});

test('retry endpoint and panel eligibility agree for old and new held reasons',async()=>{
 const f=await fixture();
 const id='psy-freud-repetition';
 try{
  ctx.fail=(status,message)=>{throw Object.assign(Error(message),{status});};
  f.tasks.exec("INSERT INTO articles VALUES ('psy-freud-repetition')");
  await f.task.run("INSERT INTO legacy_translation_jobs(article,source_revision,source_hash,state,total,pending,changed) VALUES(?,1,?,'held',1,'{}',?)",id,f.job.source_hash,time());
  for(const reason of ['受众复核未通过：旧记录','受众独立复核未通过：新记录','同一付费任务仍有未结预留，暂停重试','原文变化','模型安全拒绝，转人工复核']){
   await f.task.run('UPDATE legacy_translation_jobs SET reason=? WHERE article=?',reason,id);
   assert.equal(a.legacyCanRetry({state:'held',reason}),false);
   await assert.rejects(a.legacyManage(f.db,'legacy-retry',{id,confirmed:true}),{status:409});
   assert.equal((await f.task.first('SELECT state FROM legacy_translation_jobs WHERE article=?',id)).state,'held');
  }
  const reason='独立复核未通过：译文遗漏';
  await f.task.run('UPDATE legacy_translation_jobs SET reason=? WHERE article=?',reason,id);
  assert.equal(a.legacyCanRetry({state:'held',reason}),true);
  assert.match((await a.legacyManage(f.db,'legacy-retry',{id,confirmed:true})).result,/已申请/);
  assert.equal((await f.task.first('SELECT state FROM legacy_translation_jobs WHERE article=?',id)).state,'queued');
 }finally{delete ctx.fail;f.close();}
});

test('unknown provider outcome holds the job and its reservation blocks a smaller paid batch',async()=>{
 const f=await fixture();
 try{
  f.tasks.exec("UPDATE legacy_translation_settings SET enabled=1,budget_micro=5000000; UPDATE legacy_translation_jobs SET state='queued',cursor=0,progress='{}',lease_token=NULL,lease_until=0");
  f.db.budget=()=>f.task;
  f.tasks.exec(load('deploy/pages/migrations/023-unified-monthly-budget.sql'));
  ctx.AbortSignal=AbortSignal;
  let calls=0;
  ctx.fetch=async()=>{calls++;throw new DOMException('timeout','TimeoutError');};
  ctx.v2PaidJSON=ctx.v2PaidJSONImpl;
  assert.match(await a.legacyStep(f.db,{}),/历史翻译隔离/);
  const job=await f.task.first('SELECT state,reason,attempts FROM legacy_translation_jobs');
  assert.deepEqual({...job},{state:'held',reason:'同一付费任务仍有未结预留，暂停重试',attempts:0});
  assert.equal(await a.legacyStep(f.db,{}),null);
  // Simulate an old PR49 row already queued for a smaller retry.
  f.tasks.exec("UPDATE legacy_translation_jobs SET state='queued',attempts=1,next_attempt=0");
  assert.match(await a.legacyStep(f.db,{}),/历史翻译隔离/);
  assert.equal((await f.task.first('SELECT state FROM legacy_translation_jobs')).state,'held');
  await assert.rejects(ctx.v2PaidJSONImpl(f.db,{},'deepseek-flash','Translate',{units:[{id:0,source:'different batch'}]},2048,null,'legacy:core:a:'),/未结预留/);
  const reservations=await f.task.all('SELECT request,reserved,actual FROM ai_v2_spend');
  assert.equal(reservations.length,1);
  assert.match(reservations[0].request,/^legacy:core:a:[a-f0-9]{64}:/);
  assert.ok(reservations[0].reserved>0);
  assert.equal(reservations[0].actual,null);
  assert.equal(calls,1);
 }finally{ctx.v2PaidJSON=modelCall;delete ctx.fetch;delete ctx.AbortSignal;f.close();}
});

test('single database publication writes one revision and marks the leased job published',async()=>{
 const f=await fixture();
 try{
  f.core.exec("CREATE TABLE ai_v2_spend(request TEXT PRIMARY KEY,month TEXT,model TEXT,reserved INTEGER,actual INTEGER,created INTEGER)");
  f.core.exec(load('deploy/pages/migrations/017-legacy-translation.sql'));
  await adapter(f.core).run("INSERT INTO legacy_translation_jobs(article,source_revision,source_hash,state,cursor,total,progress,changed) VALUES('a',1,?,'queued',1,1,?,?)",f.job.source_hash,f.job.progress,time());
  assert.match(await a.legacyStep(adapter(f.core),{}),/已正式发布/);
  assert.equal(f.core.prepare('SELECT state FROM legacy_translation_jobs').get().state,'published');
  assert.equal(f.state().article,2);
  assert.equal(f.state().history,2);
 }finally{f.close();}
});

test('status batches titles, falls back to draft, and shows shared monthly total only in authorized environment',async()=>{
 const f=await fixture();try{
  f.db.budget=()=>f.task;
  f.tasks.exec(load('deploy/pages/migrations/023-unified-monthly-budget.sql'));
  f.core.exec("UPDATE articles SET published=NULL,revision=revision+1");
  f.tasks.exec("UPDATE legacy_translation_settings SET enabled=1,budget_micro=5000000");
  f.tasks.exec("INSERT INTO ai_v2_spend VALUES('legacy:core:one:x','2026-12','m',100,100,0),('legacy:preview:one:x','2026-12','m',200,200,0),('legacy:old','2026-12','m',30,NULL,0)");
  let count=0;const all=f.db.all;f.db.all=async(q,...args)=>{if(q.includes('FROM articles WHERE id IN'))count++;return all(q,...args)};
  const core=await a.legacyStatus(f.db,false,{AI_COLLECTOR_PROFILE:'core'});
  assert.equal(core.jobs[0].title,'A');assert.equal(core.spent,330);assert.equal(core.budget,30000000);assert.equal(count,1);
  const preview=await a.legacyStatus(f.db,true,{AI_COLLECTOR_PROFILE:'preview',AI_LEGACY_SHARED_BUDGET:'true'});
  assert.equal(preview.spent,null);assert.equal(count,1);
 }finally{f.close()}
});

test('real independent JSON helper preserves validation exception through opsCall',async()=>{
 const c=vm.createContext({TextEncoder,console});
 vm.runInContext(load('deploy/pages/curation.js'),c);
 vm.runInContext(load('deploy/pages/auto-publication.js'),c);
 vm.runInContext("v2IndependentReady=()=>true;v2IndependentProvider=()=> 'groq';v2ProviderJSONImpl=async()=>({});globalThis.check=v2IndependentJSON",c);
 const db={first:async()=>({paused:0,open_until:0}),run:async()=>({})};
 await assert.rejects(c.check(db,{AI_V2_OPERATIONS:'true'},'audience','',{},()=>{throw Error('audience-check-failed')}),/audience-check-failed/);
});


test('paused pending legacy publication yields the slot and resumes once enabled',async()=>{
 const f=await fixture();try{
  await f.stage();f.core.exec('UPDATE publication_policy SET enabled=0');
  assert.equal(await a.legacyStep(f.db,{}),null);
  assert.equal(f.state().outbox,'pending');
  f.core.exec('UPDATE publication_policy SET enabled=1');
  assert.match(await a.legacyStep(f.db,{}),/已正式发布/);
 }finally{f.close()}
});
test('shared ledger prevents starting and running legacy translation',async()=>{
 const f=await fixture();try{
  ctx.fail=(status,message)=>{const e=Error(message);e.status=status;throw e};
  await assert.rejects(a.legacyManage(f.db,'legacy-start',{budget:'5',confirmed:true},{AI_SHARED_BUDGET:'true'}),/共享预算数据库/);
  await assert.rejects(a.legacyManage(f.db,'legacy-start',{budget:'5',confirmed:true},{AI_LEGACY_SHARED_BUDGET:'true'}),/共享预算数据库/);
  assert.equal(await a.legacyStep(f.db,{AI_SHARED_BUDGET:'true'}),null);
  assert.equal(f.state().article,1);
 }finally{f.close()}
});
test('preview profile is explicitly configured',()=>{
 const vars=JSON.parse(load('tests/fixtures/deployment-topology.json')).env.preview.vars;
 assert.equal(vars.AI_COLLECTOR_PROFILE,'preview');
 assert.equal(vars.AI_LEGACY_SHARED_BUDGET,'true');
});

test('review pool persists exact fidelity checkpoint when audience quota defers, then completes without repeating fidelity',async()=>{
 const f=await fixture();
 const saved={v2IndependentJSON:ctx.v2IndependentJSON,v2ReviewCapacity:ctx.v2ReviewCapacity};
 const env={AI_V2_REVIEW_POOL:'true',AI_COLLECTOR_PROFILE:'production',AI_V2_FREE_VERIFIED:'true'};
 try{
  f.tasks.prepare("UPDATE legacy_translation_jobs SET state='queued',cursor=0,progress='{}',pending=?,quality_retries=0,lease_token=NULL,lease_until=0,reason=''").run(JSON.stringify({0:'原文译文。'}));
  ctx.v2ReviewCapacity=async()=>[{provider:'groq',day:20,minute:1}];
  let fidelity=0,audience=0;
  ctx.v2IndependentJSON=async(db,e,role,prompt,data,valid)=>{
   if(role==='fidelity'){fidelity++;const v={failedIds:[],audienceIds:[0],warningIds:[],reason:''};assert.ok(valid(v));return v;}
   audience++;
   if(audience===1)throw Error('独立复核共享限额，稍后重试');
   const v={audience_tier:'public_academic',reason:'This academic text does not contain graphic material.',minors:false,nonconsensual:false,exploitation:false,graphic:false};assert.ok(valid(v));return v;
  };
  assert.match(await a.legacyStep(f.db,env),/额度/);
  const pending=JSON.parse(f.tasks.prepare('SELECT pending FROM legacy_translation_jobs').get().pending);
  assert.equal(pending.fidelity.key.length,64);
  assert.equal(fidelity,1);assert.equal(audience,1);
  f.tasks.exec("UPDATE legacy_translation_jobs SET next_attempt=0");
  assert.match(await a.legacyStep(f.db,env),/1\/1/);
  assert.equal(fidelity,1);assert.equal(audience,2);
  assert.equal(f.tasks.prepare('SELECT cursor FROM legacy_translation_jobs').get().cursor,1);
 }finally{Object.assign(ctx,saved);f.close();}
});

test('long paragraph has explicit fragment boundaries without changing original text or group IDs',()=>{
 const body='A complete clause. '.repeat(130)+'End.';
 const doc={sections:[{heading:'原文',body}],content:{sections:[{heading:'原文'}]},sourceInfo:{sourceUrl:'https://example.org',sourceRights:'公有领域'}};
 const plan=a.legacyPlan(doc);
 assert.ok(plan.units.length>1);
 assert.equal(plan.units.map(u=>u.source).join(''),body);
 assert.equal(plan.units[0].continuesFromPrevious,false);
 assert.equal(plan.units[0].continuesToNext,true);
 assert.equal(plan.units.at(-1).continuesFromPrevious,true);
 assert.equal(plan.units.at(-1).continuesToNext,false);
 assert.deepEqual(Array.from(plan.groups.flat()),Array.from(plan.units,u=>u.id));
});
test('aged untouched work wins over newer started work without bypassing review',async()=>{
 const f=await fixture();const saved=ctx.v2PaidJSON;
 try{
  const raw=f.core.prepare("SELECT published FROM articles WHERE id='a'").get().published;
  f.core.prepare("INSERT INTO articles VALUES('b',?,?,1)").run(raw,raw);
  f.tasks.exec("INSERT INTO articles VALUES('b')");
  f.tasks.prepare("UPDATE legacy_translation_jobs SET state='queued',cursor=0,progress='{}',pending=?,lease_token=NULL,lease_until=0,changed=? WHERE article='a'").run(JSON.stringify({retryIds:[0],counts:{0:1}}),time());
  f.tasks.prepare("INSERT INTO legacy_translation_jobs(article,source_revision,source_hash,total,changed) VALUES('b',1,?,1,?)").run(await digest(raw),time()-2000);
  ctx.v2PaidJSON=async(db,env,model,prompt,data)=>({translations:data.units.map(u=>({id:u.id,text:'合格的中文译文。'}))});
  assert.match(await a.legacyStep(f.db,{}),/片段已保存/);
  assert.ok((await f.task.first("SELECT pending FROM legacy_translation_jobs WHERE article='b'")).pending);
  assert.deepEqual(JSON.parse((await f.task.first("SELECT pending FROM legacy_translation_jobs WHERE article='a'")).pending),{retryIds:[0],counts:{0:1}});
 }finally{ctx.v2PaidJSON=saved;f.close();}
});
test('malformed ID response retries after two minutes and narrows to one unit',async()=>{
 const f=await fixture();const saved={v2PaidJSON:ctx.v2PaidJSON,v2ParseTranslations:ctx.v2ParseTranslations};
 try{
  const doc=JSON.parse(f.core.prepare("SELECT published FROM articles WHERE id='a'").get().published);
  doc.sections[0].body='First source.\n\nSecond source.';
  const raw=JSON.stringify(doc);
  f.core.prepare("UPDATE articles SET draft=?,published=?,revision=2").run(raw,raw);
  f.tasks.prepare("UPDATE legacy_translation_jobs SET state='queued',cursor=0,source_revision=2,source_hash=?,progress='{}',lease_token=NULL,lease_until=0").run(await digest(raw));
  ctx.v2ParseTranslations=originalParseTranslations;
  ctx.v2PaidJSON=async()=>({translations:[{id:0,text:'一。'},{id:1,text:'二。'},{id:2,text:'三。'}]});
  assert.match(await a.legacyStep(f.db,{}),/执行异常/);
  const j=await f.task.first("SELECT * FROM legacy_translation_jobs");
  assert.equal(j.next_attempt,time()+120);assert.equal(j.attempts,1);
  assert.equal(j.progress,'{}');
  f.tasks.exec("UPDATE legacy_translation_jobs SET next_attempt=0");
  ctx.v2PaidJSON=async(db,env,model,prompt,data)=>{
   assert.equal(data.units.length,1);
   return {translations:data.units.map(u=>({id:u.id,text:'中文译文。'}))};
  };
  assert.match(await a.legacyStep(f.db,{}),/片段已保存/);
  assert.equal((await f.task.first("SELECT cursor FROM legacy_translation_jobs")).cursor,0);
 }finally{Object.assign(ctx,saved);f.close();}
});

test('review-only claim neither purchases a translation nor replays a pending publication',async()=>{
 const f=await fixture();const saved={v2PaidJSON:ctx.v2PaidJSON,v2IndependentJSON:ctx.v2IndependentJSON};
 try{
  await f.stage();
  assert.equal(await a.legacyStep(f.db,{}, {reviewOnly:true}),null);
  assert.equal(f.state().article,1);assert.equal(f.state().outbox,'pending');
  f.tasks.prepare("INSERT INTO articles VALUES('b')").run();
  const raw=f.core.prepare("SELECT published FROM articles WHERE id='a'").get().published;
  f.core.prepare("INSERT INTO articles VALUES('b',?,?,1)").run(raw,raw);
  f.tasks.prepare("INSERT INTO legacy_translation_jobs(article,source_revision,source_hash,total,changed) VALUES('b',1,?,1,?)").run(await digest(raw),time());
  ctx.v2PaidJSON=async()=>{throw Error('Review-only must not buy a translation')};
  assert.equal(await a.legacyStep(f.db,{}, {reviewOnly:true}),null);
  assert.equal((await f.task.first("SELECT pending FROM legacy_translation_jobs WHERE article='b'")).pending,null);
  f.tasks.prepare("UPDATE legacy_translation_jobs SET pending=? WHERE article='b'").run(JSON.stringify({0:'原文译文。'}));
  ctx.v2IndependentJSON=async(_db,_env,role,prompt,data,valid)=>{
   const v={failedIds:[],audienceIds:[],warningIds:[],reason:''};
   assert.equal(role,'fidelity');assert.ok(valid(v));return v;
  };
  assert.match(await a.legacyStep(f.db,{}, {reviewOnly:true}),/复核通过/);
  assert.equal((await f.task.first("SELECT cursor FROM legacy_translation_jobs WHERE article='b'")).cursor,1);
  assert.equal(f.state().article,1);assert.equal(f.state().outbox,'pending');
 }finally{Object.assign(ctx,saved);f.close();}
});
test('malformed review is retried quickly with unchanged translation checkpoint and bounded attempts',async()=>{
 const f=await fixture();const saved=ctx.v2IndependentJSON;
 try{
  const pending=JSON.stringify({translations:{0:'原文译文。'},retryIds:[],counts:{}});
  f.tasks.prepare("UPDATE legacy_translation_jobs SET state='queued',cursor=0,progress='{}',pending=?,lease_token=NULL,lease_until=0").run(pending);
  ctx.v2IndependentJSON=async()=>{throw Error('独立复核结构异常')};
  for(const delay of [120,240]){
   assert.match(await a.legacyStep(f.db,{}, {reviewOnly:true}),/执行异常/);
   const job=await f.task.first('SELECT * FROM legacy_translation_jobs');
   assert.equal(job.next_attempt,time()+delay);
   assert.equal(job.pending,pending);assert.equal(job.progress,'{}');assert.equal(job.cursor,0);
   f.tasks.exec('UPDATE legacy_translation_jobs SET next_attempt=0');
  }
  assert.match(await a.legacyStep(f.db,{}, {reviewOnly:true}),/隔离/);
  const job=await f.task.first('SELECT * FROM legacy_translation_jobs');
  assert.equal(job.state,'held');assert.equal(job.pending,pending);assert.equal(job.progress,'{}');
 }finally{ctx.v2IndependentJSON=saved;f.close();}
});

test('truncated held segment uses two durable halves and never sends approved IDs again',async()=>{
 const f=await fixture(),saved={v2PaidJSON:ctx.v2PaidJSON,v2IndependentJSON:ctx.v2IndependentJSON,v2ParseTranslations:ctx.v2ParseTranslations};
 try{
  const doc=JSON.parse(f.core.prepare('SELECT published FROM articles').get().published);
  const source='The second proposition must preserve every clause, including its final distinction.';
  doc.sections[0].body='Already verified.\n\n'+source;
  const raw=JSON.stringify(doc),hash=await digest(raw);
  f.core.prepare('UPDATE articles SET draft=?,published=?,revision=2').run(raw,raw);
  f.tasks.prepare("UPDATE legacy_translation_jobs SET state='held',cursor=0,source_revision=2,source_hash=?,progress=?,pending=?,reason='独立复核未通过：truncation',lease_token=NULL,lease_until=0").run(hash,JSON.stringify({0:'已通过译文。'}),JSON.stringify({retryIds:[1],counts:{1:3},repair:{1:{reason:'truncation',translation:'不完整'}}}));
  f.core.exec("INSERT INTO articles SELECT 'eas-wang-liangzhi',draft,published,revision FROM articles WHERE id='a'");
  f.tasks.exec("INSERT INTO articles VALUES('eas-wang-liangzhi'); UPDATE legacy_translation_jobs SET article='eas-wang-liangzhi' WHERE article='a'");
  await a.legacyManage(f.db,'legacy-retry',{id:'eas-wang-liangzhi',confirmed:true},{});
  const received=[];ctx.v2ParseTranslations=originalParseTranslations;
  ctx.v2PaidJSON=async(_db,_env,_model,_prompt,{units})=>{
   assert.equal(units.length,1);assert.equal(units[0].id,1);received.push(units[0].source);
   return {translations:[{id:1,text:received.length===1?'前半。':'后半。'}]};
  };
  ctx.v2IndependentJSON=async(_db,_env,role,_prompt,{units},valid)=>{
   assert.equal(role,'fidelity');assert.equal(units.length,1);assert.equal(units[0].id,1);assert.equal(units[0].source,source);assert.equal(units[0].translation,'前半。后半。');
   const verdict={failedIds:[],audienceIds:[],warningIds:[],reason:'',issues:[]};assert.ok(valid(verdict));return verdict;
  };
  assert.match(await a.legacyStep(f.db,{}),/折半检查点/);
  let job=await f.task.first('SELECT * FROM legacy_translation_jobs');assert.equal(job.cursor,0);assert.equal(JSON.parse(job.pending).split.first,'前半。');assert.deepEqual(JSON.parse(job.progress),{0:'已通过译文。'});
  assert.equal(await a.legacyStep(f.db,{}, {reviewOnly:true}),null);
  assert.match(await a.legacyStep(f.db,{}),/片段已保存/);
  assert.equal(received.join(''),source);assert.equal(received.length,2);
  assert.match(await a.legacyStep(f.db,{}),/复核通过/);
  job=await f.task.first('SELECT * FROM legacy_translation_jobs');assert.equal(job.cursor,1);assert.deepEqual(JSON.parse(job.progress),{0:'已通过译文。',1:'前半。后半。'});
 }finally{Object.assign(ctx,saved);f.close();}
});
