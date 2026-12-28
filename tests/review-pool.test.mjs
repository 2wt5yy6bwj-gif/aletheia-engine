import {test} from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
const source=readFileSync(new URL('../deploy/pages/curation.js',import.meta.url),'utf8');
const env={AI_V2_REVIEW_POOL:'true',AI_COLLECTOR_PROFILE:'production',AI_V2_FREE_VERIFIED:'true',AI_V2_CF_BLUE_VERIFIED:'true',CURATION_FREE_PLAN:'verified',AI:{},GROQ_API_KEY:'fixture',AI_V2_FIDELITY_PROVIDER:'cloudflare',AI_V2_AUDIENCE_PROVIDER:'groq',AI_V2_GROQ_REVIEW_DAY:'60'};
function fixture(){
 const sql=new DatabaseSync(':memory:');sql.exec("CREATE TABLE ai_v2_quota(provider TEXT,period TEXT,used INTEGER,PRIMARY KEY(provider,period)); CREATE TABLE ai_ops_providers(id TEXT PRIMARY KEY,paused INTEGER,open_until INTEGER); INSERT INTO ai_ops_providers VALUES('cf-blue',0,0),('groq-blue',0,0);");
 const db={first:async(q,...a)=>sql.prepare(q).get(...a),all:async(q,...a)=>sql.prepare(q).all(...a),run:async(q,...a)=>({meta:{changes:Number(sql.prepare(q).run(...a).changes)}})};
 const c=vm.createContext({Date,TextEncoder,taskControl:x=>x,opsCode:e=>/限额|熔断/.test(e.message)?'local-gate':/HTTP 429/.test(e.message)?'http-429':/模型安全拒绝/.test(e.message)?'refusal':'other'});
 vm.runInContext(source+';globalThis.api={v2WeightedQuota,v2ReviewCapacity,v2ReviewPoolEnabled,v2GroqReviewCap,v2IndependentJSON,v2EditorialManualError,v2CFReviewRun,v2CFReviewCap,v2CFReviewNeurons}',c);
 return {sql,db,c,a:c.api};
}
test('pool keeps production only and existing conservative default',()=>{
 const f=fixture();try{
  assert.equal(f.a.v2GroqReviewCap(env),60);
  assert.equal(f.a.v2GroqReviewCap({...env,AI_COLLECTOR_PROFILE:'preview'}),20);
  assert.equal(f.a.v2GroqReviewCap({...env,AI_V2_GROQ_REVIEW_DAY:'1000'}),20);
 }finally{f.sql.close();}
});
test('request and weighted token quotas reserve together; no partial increments',async()=>{
 const f=fixture();try{
  const limits=[['groq-blue','day',60,1],['groq-blue','minute',3,1],['groq-review-tokens','day',160000,4000],['groq-review-tokens','minute',7200,4000]];
  const results=await Promise.all([f.a.v2WeightedQuota(f.db,limits),f.a.v2WeightedQuota(f.db,limits)]);
  assert.deepEqual(results,[true,false]);
  assert.equal(f.sql.prepare("SELECT used FROM ai_v2_quota WHERE provider='groq-blue' AND period='day'").get().used,1);
  assert.equal(f.sql.prepare("SELECT used FROM ai_v2_quota WHERE provider='groq-review-tokens' AND period='minute'").get().used,4000);
 }finally{f.sql.close();}
});
test('exhausted Cloudflare routes existing independent reviews to Groq; no second call for safety refusal or malformed verdict',async()=>{
 const f=fixture();try{
  const now=Date.now(),day=new Date(now).toISOString().slice(0,10);
  f.sql.prepare('INSERT INTO ai_v2_quota VALUES(?,?,?)').run('cf-blue',day,4);
  const calls=[];f.c.v2IndependentSingle=async(db,e)=>{calls.push(e.AI_V2_FIDELITY_PROVIDER);return {valid:true};};
  const result=await f.a.v2IndependentJSON(f.db,env,'fidelity','system',{},()=>true);
  assert.equal(result.valid,true);assert.deepEqual(calls,['groq']);
  f.sql.exec('DELETE FROM ai_v2_quota');calls.length=0;
  f.c.v2IndependentSingle=async(db,e)=>{calls.push(e.AI_V2_FIDELITY_PROVIDER);throw f.a.v2EditorialManualError();};
  await assert.rejects(f.a.v2IndependentJSON(f.db,env,'fidelity','system',{},()=>true),/模型安全拒绝/);assert.deepEqual(calls,['cloudflare']);
  calls.length=0;f.c.v2IndependentSingle=async(db,e)=>{calls.push(e.AI_V2_FIDELITY_PROVIDER);throw Error('独立复核结构异常');};
  await assert.rejects(f.a.v2IndependentJSON(f.db,env,'fidelity','system',{},()=>true),/结构异常/);assert.deepEqual(calls,['cloudflare']);
  calls.length=0;f.c.v2IndependentSingle=async(db,e)=>{calls.push(e.AI_V2_FIDELITY_PROVIDER);if(e.AI_V2_FIDELITY_PROVIDER==='cloudflare')throw Error('独立复核日限额');return {valid:true};};
  await f.a.v2IndependentJSON(f.db,env,'fidelity','system',{},()=>true);assert.deepEqual(calls,['cloudflare','groq']);
 }finally{f.sql.close();}
});
test('paused providers and exhausted minute tokens do not advertise available review slots',async()=>{
 const f=fixture();try{
  const now=Date.now(),day=new Date(now).toISOString().slice(0,10),minute=new Date(now).toISOString().slice(0,16);
  f.sql.exec("UPDATE ai_ops_providers SET paused=1 WHERE id='cf-blue'");
  f.sql.prepare('INSERT INTO ai_v2_quota VALUES(?,?,?)').run('groq-review-tokens',minute,7200);
  const r=await f.a.v2ReviewCapacity(f.db,{...env,AI_V2_OPERATIONS:'true'},'fidelity',now);
  assert.equal(r.length,1);assert.equal(r[0].provider,'groq');assert.equal(r[0].minute,0);
 }finally{f.sql.close();}
});

test('Cloudflare review reserves Neurons, settles real tokens and retains quota on uncertainty',async()=>{
 const f=fixture();try{
  let calls=0;
  const e={...env,AI_V2_CF_NEURON_METER:'true',AI:{run:async()=>{calls++;return {usage:{prompt_tokens:1000,completion_tokens:200}};}}};
  const input={messages:[{role:'user',content:'test'}],max_tokens:1024};
  const day=new Date().toISOString().slice(0,10);
  assert.equal(f.a.v2CFReviewCap(e),4);
  assert.equal(f.a.v2CFReviewNeurons(1000,200),46);
  await f.a.v2CFReviewRun(f.db,e,input);
  const read=id=>f.sql.prepare('SELECT used FROM ai_v2_quota WHERE provider=? AND period=?').get(id,day)?.used;
  assert.equal(read('cf-review-neurons'),46);
  assert.equal(read('cf-blue'),1);
  await f.a.v2CFReviewRun(f.db,{...e,AI:{run:async()=>{throw Error('provider failed');}}},input).catch(()=>{});
  assert.ok(read('cf-review-neurons')>46);
  f.sql.prepare("UPDATE ai_v2_quota SET used=3999 WHERE provider='cf-review-neurons'").run();
  await assert.rejects(f.a.v2CFReviewRun(f.db,e,input),/Neurons 日限额/);
  assert.equal(calls,1);
  assert.equal(read('cf-blue'),2);
  assert.equal(f.a.v2CFReviewCap({...e,AI_V2_CF_NEURON_ACCOUNT_VERIFIED:'true'}),60);
  assert.equal(f.a.v2CFReviewCap({...e,AI_COLLECTOR_PROFILE:'preview',AI_V2_CF_NEURON_ACCOUNT_VERIFIED:'true'}),4);
 }finally{f.sql.close();}
});
test('pre-meter daily calls cannot activate the higher Cloudflare cap',async()=>{
 const f=fixture();try{
  const day=new Date().toISOString().slice(0,10);
  f.sql.prepare('INSERT INTO ai_v2_quota VALUES(?,?,?)').run('cf-blue',day,4);
  f.c.v2Quota=async()=>false;
  const e={...env,AI_V2_CF_NEURON_METER:'true',AI_V2_CF_NEURON_ACCOUNT_VERIFIED:'true'};
  const capacity=await f.a.v2ReviewCapacity(f.db,e,'fidelity');
  assert.equal(capacity.find(x=>x.provider==='cloudflare').day,0);
  await assert.rejects(f.a.v2CFReviewRun(f.db,e,{messages:[],max_tokens:1024}),/日限额/);
 }finally{f.sql.close();}
});
