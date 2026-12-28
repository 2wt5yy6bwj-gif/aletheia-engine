import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import fs from 'node:fs';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import {webcrypto} from 'node:crypto';
const root=fileURLToPath(new URL('..',import.meta.url)),sql=new DatabaseSync(':memory:');sql.exec('PRAGMA foreign_keys=ON');
const db={first:async(q,...a)=>sql.prepare(q).get(...a),all:async(q,...a)=>sql.prepare(q).all(...a),run:async(q,...a)=>({meta:{changes:Number(sql.prepare(q).run(...a).changes)}}),stmt:(q,...a)=>({q,a}),batch:async(stmts)=>{sql.exec('BEGIN');try{const r=stmts.map(x=>({meta:{changes:Number(sql.prepare(x.q).run(...x.a).changes)}}));sql.exec('COMMIT');return r;}catch(e){sql.exec('ROLLBACK');throw e;}}};
let now=Date.parse('2026-11-24T17:00:00Z');class FixedDate extends Date{constructor(...a){super(...(a.length?a:[now]));}static now(){return now;}}
const c=vm.createContext({console,db,Date:FixedDate,crypto:webcrypto,TextEncoder,TextDecoder,AbortSignal,Response,URL,URLSearchParams,Intl,fetch:async()=>{throw Error('Unexpected external fetch')}});
vm.runInContext(execFileSync(process.execPath,['deploy/pages/build-library-cron.mjs'],{cwd:root,encoding:'utf8',maxBuffer:2000000}).replace('export default {\n  async scheduled','const scheduledWorker = {\n  async scheduled'),c);
const run=s=>vm.runInContext(s,c);await run('libraryInit(db)');await run('curationInit(db)');
for(const f of ['009-ai-pipeline-v2.sql','010-ai-v2-budget-boundary.sql','012-ai-review-checkpoints.sql','013-source-round-robin.sql','014-classic-editions.sql','015-ai-operations.sql'])sql.exec(fs.readFileSync(join(root,'deploy/pages/migrations',f),'utf8'));
sql.exec("UPDATE curation_settings SET enabled=1 WHERE id=1");

const offpeak=Date.parse('2026-11-24T17:00:00Z');
const settings=JSON.parse(fs.readFileSync(join(root,'tests/fixtures/deployment-topology.json'),'utf8'));
for(const stage of ['preview','production'])assert.equal(settings.env[stage].vars.AI_V2_RED_FALLBACK,'false');
c.env={AI_PIPELINE_V2:'true',AI_V2_FREE_VERIFIED:'true',AI_V2_PAID_VERIFIED:'true',AI_V2_OPERATIONS:'true',GEMINI_API_KEY:'synthetic-gemini',GROQ_API_KEY:'synthetic-groq',DEEPSEEK_API_KEY:'synthetic-deepseek',AI_V2_RED_FALLBACK:'false'};
c.calls=[];c.failure=503;
const sentence='Recognition is a condition for social identity rather than a sufficient justification for independent judgment.';
c.work={title:'Recognition and judgment',abstract:'This philosophical argument distinguishes the social conditions of autonomy from the justification of individual moral judgments.'};
c.units=Array.from({length:8},()=>({kind:'p',text:sentence.repeat(5).replaceAll('.Recognition','. Recognition')}));
c.red={depth:9,argument:9,completeness:9,tone:8,evidence:sentence,bodyEvidence:sentence,abstractEvidence:c.work.abstract,reason:'原文明确区分自主判断的社会条件与判断的正当性，并提供了可核验的哲学论证。',confidence:.96};
c.lite={implicit_proposition:'主体性是在承认关系与个人自主判断之间形成的哲学问题',anchor:'self',fit:9,advertising:0,relevant:true};
c.blue={fatal:false,reason:'独立审核确认存在明确的哲学论证且并非商业广告'};
c.audience={audience_tier:'public_academic',reason:'该文是讨论哲学概念的普通学术文本，不涉及露骨描写。',minors:false,nonconsensual:false,exploitation:false,graphic:false};
c.fetch=async(url,opt)=>{
 const u=String(url),body=JSON.parse(opt.body);assert.equal(opt.redirect,'manual');
 c.calls.push({url:u,body});
 if(u.includes('api.deepseek.com')){
  assert.equal(body.model,'deepseek-flash');
  if(c.deepRefusal)return Response.json({usage:{prompt_tokens:100,completion_tokens:50,prompt_cache_hit_tokens:0},choices:[{finish_reason:'content_filter',message:{refusal:'refused'}}]});
  const data=JSON.parse(body.messages[1].content);
  const out=data.units?{translations:data.units.map(x=>({id:x.id,text:'自主判断并不等同于他人的承认。'}))}:body.max_tokens===1200?c.lite:c.red;
  return Response.json({usage:{prompt_tokens:100,completion_tokens:50,prompt_cache_hit_tokens:0},choices:[{finish_reason:'stop',message:{content:JSON.stringify(out)}}]});
 }
 if(u.includes('api.groq.com'))return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(c.blue)}}]});
 if(u.includes('flash-lite'))return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(c.lite)}]}}]});
 if(body.safetySettings){assert.deepEqual(body.safetySettings,[{category:'HARM_CATEGORY_SEXUALLY_EXPLICIT',threshold:'BLOCK_NONE'}]);if(c.failure===null)return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(c.audience)}]}}]});}
 if(c.failure==='refusal')return Response.json({promptFeedback:{blockReason:'SAFETY'}});
 if(c.failure==='timeout'||c.failure==='abort'){const e=new Error(c.failure);e.name=c.failure==='timeout'?'TimeoutError':'AbortError';throw e;}
 if(c.failure!==null)return new Response(null,{status:c.failure});
 return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(c.red)}]}}]});
};
const paid=()=>sql.prepare('SELECT count(*) n FROM ai_v2_spend').get().n;
const usage=()=>sql.prepare('SELECT count(*) n FROM ai_v2_usage_events').get().n;
const reset=()=>{sql.exec("DELETE FROM ai_v2_quota; UPDATE ai_ops_providers SET paused=0,failures=0,open_until=0,last_code=''");c.calls.length=0;now=offpeak;c.failure=503;};
const red=()=>run("v2FreeJSON(db,env,'red','Scholarly editor',work,'full_text')");
const reject=async(pattern)=>{const n=paid();await assert.rejects(red(),pattern);assert.equal(paid(),n);assert.equal(c.calls.filter(x=>x.url.includes('api.deepseek.com')).length,0);};
reset();await reject(/503/);assert.equal(c.calls.length,1);
assert.equal(sql.prepare("SELECT sum(used) n FROM ai_v2_quota WHERE provider='gemini-red:red'").get().n,1);
c.env.AI_V2_RED_FALLBACK='deepseek';
reset();c.env.AI_V2_PAID_VERIFIED='false';await reject(/503/);c.env.AI_V2_PAID_VERIFIED='true';
reset();delete c.env.DEEPSEEK_API_KEY;await reject(/503/);c.env.DEEPSEEK_API_KEY='synthetic-deepseek';
reset();c.env.AI_PIPELINE_V2='false';await reject(/503/);c.env.AI_PIPELINE_V2='true';
reset();now=Date.parse('2026-11-24T12:00:00Z');await reject(/503/);
for(const error of [401,403,404,'refusal']){reset();c.failure=error;await reject(error==='refusal'?/模型安全拒绝/:new RegExp(String(error)));assert.equal(c.calls.length,1);}
reset();c.failure=null;const before=paid();await red();assert.equal(paid(),before);assert.equal(c.calls.length,1);
for(const error of [408,429,500,502,503,504,'timeout','abort']){
 reset();c.failure=error;const n=paid();await red();assert.equal(paid(),n+1);assert.equal(c.calls.length,2);assert.equal(c.calls[1].body.max_tokens,1600);
}
reset();sql.exec("UPDATE ai_ops_providers SET paused=1 WHERE id='gemini-red'");let n=paid();await red();assert.equal(paid(),n+1);assert.equal(c.calls.length,1);assert.ok(c.calls[0].url.includes('api.deepseek.com'));
reset();sql.prepare("UPDATE ai_ops_providers SET open_until=? WHERE id='gemini-red'").run(Math.floor(now/1000)+1800);n=paid();await red();assert.equal(paid(),n+1);assert.equal(c.calls.length,1);
reset();c.tunits=[{kind:'p',text:'Independent judgment is not the same as recognition.'}];c.prior={0:'独立判断并不等同于承认。'};
const polish=()=>run("v2TranslateGroup(db,env,tunits,[0],prior,34,'polish')");
n=paid();assert.equal((await polish())[0],'自主判断并不等同于他人的承认。');assert.equal(paid(),n+1);assert.equal(c.calls[1].body.max_tokens,4096);
reset();sql.exec("UPDATE ai_ops_providers SET paused=1 WHERE id='gemini-red'");n=paid();await polish();assert.equal(paid(),n+1);assert.equal(c.calls.length,1);
reset();c.env.AI_V2_RED_FALLBACK='false';n=paid();await assert.rejects(polish(),/503/);assert.equal(paid(),n);assert.equal(c.calls.length,1);c.env.AI_V2_RED_FALLBACK='deepseek';
reset();c.env.AI_V2_DIGEST_ENABLED='true';c.env.AI_V2_FEED_PERMISSIONS=JSON.stringify({aeon:{discovery:true,aiProcessing:true}});c.env.AI={run:async()=>({response:'safe'})};c.source={id:'aeon'};c.entry={title:'Recognition and the self',url:'https://aeon.co/essays/fallback-fixture',author:'Test Author'};c.description='A short feed description about the philosophical question of recognition and selfhood and the development of individual judgment.';
n=paid();await assert.rejects(run("v2GenerateDigest(db,env,source,entry,description,{gray:false})"),/503/);assert.equal(paid(),n);assert.equal(c.calls.length,2);assert.ok(c.calls.every(x=>x.url.includes('generativelanguage.googleapis.com')));
reset();n=paid();await assert.rejects(run("v2FreeJSON(db,env,'audience','Classify scholarly evidence',work,'full_text')"),/503/);assert.equal(paid(),n);assert.equal(c.calls.length,1);assert.ok(c.calls[0].body.safetySettings);
reset();n=paid();await run("v2FreeJSON(db,env,'blue','Independent review',work,'full_text')");assert.equal(paid(),n);assert.equal(c.calls.length,1);assert.ok(c.calls[0].url.includes('api.groq.com'));
// Exercise the actual v2Screen call site and its durable memo, not just the router.
reset();const stamp=Math.floor(now/1000);
sql.prepare("INSERT INTO ai_v2_candidates(id,provider,title,url,payload,status,lease_token,lease_until,changed) VALUES(?,?,?,?,?,'running',?,?,?)").run('fallback-fixture','europe-pmc',c.work.title,'https://europepmc.org/articles/PMC1234567','{}','lease-fallback',stamp+900,stamp);
c.ctx=run("v2ReviewContext('fallback-fixture','lease-fallback','source','source-hash')");
n=paid();const verdict=await run('v2Screen(db,{...env,AI_V2_SCOPE_EVIDENCE:"false"},work,units,false,ctx)');assert.equal(verdict.status,'accepted',JSON.stringify(verdict));assert.equal(verdict.score,35);assert.equal(paid(),n+1);
assert.equal(sql.prepare("SELECT count(*) n FROM ai_v2_review_steps WHERE candidate='fallback-fixture'").get().n,3);
const calls=c.calls.length;const ledger=paid();c.ctx=run("v2ReviewContext('fallback-fixture','lease-fallback','source','source-hash')");
const cached=await run('v2Screen(db,{...env,AI_V2_SCOPE_EVIDENCE:"false"},work,units,false,ctx)');assert.equal(cached.status,'accepted');assert.equal(c.calls.length,calls);assert.equal(paid(),ledger);
assert.equal(usage(),paid());assert.ok(sql.prepare("SELECT min(actual) n FROM ai_v2_spend").get().n>0);
// Primary editorial provider: real ledger, role caps, separate reviewers, no audience or Digest payment.
for(const stage of ['preview','production'])assert.equal(settings.env[stage].vars.AI_V2_EDITORIAL_PROVIDER,'gemini');
reset();c.env.AI_V2_EDITORIAL_PROVIDER='gemini';c.env.AI_V2_RED_FALLBACK='false';c.failure=null;n=paid();await red();assert.equal(paid(),n);
c.env.AI_V2_EDITORIAL_PROVIDER='deepseek';c.env.AI_V2_RED_FALLBACK='deepseek';
reset();now=Date.parse('2026-11-24T06:00:00Z');n=paid();
const lite=()=>run("v2FreeJSON(db,env,'lite','Initial review',work,'full_text')");
assert.equal((await lite()).fit,9);assert.equal((await red()).depth,9);assert.equal(paid(),n+2);
assert.deepEqual(c.calls.map(x=>x.body.max_tokens),[1200,1600]);assert.ok(c.calls.every(x=>x.url.includes('api.deepseek.com')&&x.body.messages[0].content.includes('scholarly humanities')));
const peakActual=await run("v2Cost('deepseek-flash',100,50,0,true)");
assert.equal(sql.prepare("SELECT count(*) n FROM ai_v2_spend WHERE actual=? AND created=?").get(peakActual,Math.floor(now/1000)).n,2);
n=paid();await assert.rejects(polish(),/错峰/);assert.equal(paid(),n);
await assert.rejects(run("v2PaidJSON(db,env,'deepseek-flash','Direct',work,4096,'polish')"),/错峰/);assert.equal(paid(),n);
reset();n=paid();await polish();assert.equal(paid(),n+1);assert.equal(c.calls.length,1);assert.equal(c.calls[0].body.max_tokens,4096);
reset();c.failure=null;n=paid();await run("v2FreeJSON(db,env,'audience','Classify',work,'full_text')");await run("v2FreeJSON(db,env,'blue','Independent',work,'full_text')");await run("v2FreeJSON(db,env,'red','Digest',work)");await run("v2FreeJSON(db,env,'lite','Digest',work)");assert.equal(paid(),n);assert.ok(c.calls.every(x=>!x.url.includes('api.deepseek.com')));
reset();c.deepRefusal=true;c.failure=null;n=paid();await red();assert.equal(paid(),n+1);assert.equal(c.calls.length,2);assert.ok(c.calls[1].url.includes('generativelanguage.googleapis.com'));
reset();sql.exec("UPDATE ai_ops_providers SET paused=1 WHERE id='gemini-red'");n=paid();await assert.rejects(red(),e=>e.code==='editorial-manual-review');assert.equal(paid(),n+1);assert.equal(c.calls.length,1);assert.equal(sql.prepare("SELECT failures n FROM ai_ops_providers WHERE id='deepseek'").get().n,0);assert.equal(sql.prepare("SELECT open_until n FROM ai_ops_providers WHERE id='deepseek'").get().n,0);
c.row={id:'fallback-fixture',lease_token:'lease-fallback'};await run('v2HoldEditorialCandidate(db,row)');const held=sql.prepare("SELECT status,next_attempt,feedback_reason FROM ai_v2_candidates WHERE id='fallback-fixture'").get();assert.equal(held.status,'deferred');assert.ok(held.next_attempt>Math.floor(now/1000)+31536000);assert.match(held.feedback_reason,/人工复核/);
c.deepRefusal=false;c.env.AI_V2_EDITORIAL_PROVIDER='gemini';
console.log('PASS explicit DeepSeek editorial routing, peak-only lite/red, zero-pay audience/blue/Digest, safety refusal hold');
// The hard budget remains authoritative even when the fallback is enabled.
reset();const spend=await run('v2Spend(db)');c.remaining=20000000-spend;assert.ok(c.remaining>0);
assert.equal(await run("v2Reserve(db,'budget-test','deepseek-flash',remaining)"),true);
n=paid();await assert.rejects(red(),/月预算已锁定/);assert.equal(paid(),n);assert.equal(c.calls.length,1);
console.log('PASS red fallback: default deny, payment/window gates, transient errors, pause/circuit, polish, Digest/audience/blue isolation, single Gemini attempt, real SQLite spend/usage, v2Screen checkpoint reuse, unchanged hard cap. No network requests.');

 // Independent context/fidelity routes work without Gemini, share existing quotas,
 // reject malformed and refused verdicts, and do not spend paid budget.
 reset();delete c.env.GEMINI_API_KEY;c.env.AI_V2_EDITORIAL_PROVIDER='deepseek';
 c.env.AI_V2_AUDIENCE_PROVIDER='cloudflare';c.env.AI_V2_FIDELITY_PROVIDER='cloudflare';
 c.env.AI_V2_CF_BLUE_VERIFIED='true';c.env.CURATION_FREE_PLAN='verified';c.env.AI_V2_SEMANTIC_QA='true';
 c.env.AI={run:async(name,input)=>{assert.equal(name,'@cf/openai/gpt-oss-120b');const data=JSON.parse(input.messages[1].content);const value=data.units?{units:data.units.map(x=>({id:x.id,ok:true,issue:'none'}))}:c.audience;return {choices:[{finish_reason:'stop',message:{content:JSON.stringify(value)}}]};}};
 assert.equal(run('v2ReviewReady(env)'),true);
 n=paid();assert.equal((await run("v2FreeJSON(db,env,'audience','Classify',work)")).audience_tier,'public_academic');
 c.out=c.tunits.map(x=>({...x,text:'自主判断并不等同于承认。'}));c.progress={};
 c.job={candidate:'unused',lease_token:'unused'};
 assert.equal((await run('fidelityStep(db,env,job,tunits,out,progress)')).state,'queued');
 assert.equal((await run('fidelityStep(db,env,job,tunits,out,progress)')).report.model,'@cf/openai/gpt-oss-120b');
 assert.equal(paid(),n);assert.equal(c.calls.length,0);
 c.env.AI={run:async()=>({choices:[{finish_reason:'stop',message:{content:'{}'}}]})};
 await assert.rejects(run("v2FreeJSON(db,env,'audience','Classify',work)"),/结构异常/);
 c.env.AI={run:async()=>({choices:[{finish_reason:'content_filter',message:{}}]})};
 await assert.rejects(run("v2FreeJSON(db,env,'audience','Classify',work)"),e=>e.code==='editorial-manual-review');
 await assert.rejects(run("v2FreeJSON(db,env,'audience','Classify',work)"),/限额/);
 assert.equal(paid(),n);
 reset();c.env.AI_V2_AUDIENCE_PROVIDER='groq';c.env.AI_V2_FIDELITY_PROVIDER='groq';
 c.fetch=async(url,opt)=>{assert.ok(String(url).includes('api.groq.com'));const data=JSON.parse(opt.body);assert.equal(data.model,'openai/gpt-oss-120b');const units=JSON.parse(data.messages[1].content).units;return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(units?{units:units.map(x=>({id:x.id,ok:true,issue:'none'}))}:c.audience)}}]});};
 assert.equal(run('v2ReviewReady(env)'),true);
 assert.equal((await run("v2FreeJSON(db,env,'audience','Classify',work)")).audience_tier,'public_academic');
 c.progress={};assert.equal((await run('fidelityStep(db,env,job,tunits,out,progress)')).state,'queued');
 assert.equal((await run('fidelityStep(db,env,job,tunits,out,progress)')).report.provider,'groq');
 assert.equal(paid(),n);
 c.env.AI_V2_PAID_VERIFIED='false';assert.equal(run('v2ReviewReady(env)'),false);
 await assert.rejects(red(),/未授权/);
 console.log('PASS independent audience and fidelity routes, strict schemas, quota and no Gemini dependency');

{
 const row={id:'atomic-review',provider:'europe-pmc',lease_token:'owner'};
 c.atomicRow=row;
 const clock=Math.floor(now/1000);
 sql.prepare("INSERT INTO ai_v2_candidates(id,provider,title,url,payload,status,lease_token,lease_until,changed) VALUES(?,?,'Review','https://example.org','{}','running',?,?,?)")
   .run(row.id,row.provider,row.lease_token,clock+900,clock);
 const finish=()=>run("v2SaveResult(db,atomicRow,{status:'accepted',reason:'ok'},'source-hash')");
 sql.exec("CREATE TRIGGER fail_review_test BEFORE UPDATE ON ai_v2_candidates WHEN NEW.id='atomic-review' BEGIN SELECT RAISE(ABORT,'forced review failure'); END");
 await assert.rejects(finish(),/forced review failure/);
 const queueCount=()=>sql.prepare('SELECT count(*) n FROM ai_v2_translation_jobs WHERE candidate=?').get(row.id).n;
 assert.equal(queueCount(),0);
 sql.exec('DROP TRIGGER fail_review_test');
 row.lease_token='stale';
 await assert.rejects(finish(),/租约/);
 assert.equal(queueCount(),0);
 row.lease_token='owner';
 await finish();
 assert.equal(queueCount(),1);
 assert.equal(sql.prepare('SELECT status FROM ai_v2_candidates WHERE id=?').get(row.id).status,'accepted');
 now=Date.parse('2026-12-02T17:00:00Z');
 const total=await run('v2Spend(db)');
 c.ceiling=total+10;
 assert.equal(await run("v2Reserve(db,'preview-1','deepseek-flash',10,Date.now(),ceiling)"),true);
 assert.equal(await run("v2Reserve(db,'preview-2','deepseek-flash',1,Date.now(),ceiling)"),false);
 now=Date.parse('2026-11-24T09:00:00Z');
 c.env.AI_V2_PAID_VERIFIED='true';
 c.env.AI_V2_PREVIEW_ALLOW_PEAK='false';
 await assert.rejects(run("v2PaidJSONImpl(db,env,'deepseek-flash','review',{},1200,'lite')"),/错峰/);
}

{
 now=Date.parse('2026-12-02T17:00:00Z');
 const until=Math.floor(now/1000)+900;
 sql.prepare("UPDATE ai_v2_candidates SET status='running',lease_until=?,lease_token='billing-test' WHERE id='atomic-review'").run(until);
 c.env.AI_COLLECTOR_PROFILE='preview';
 c.traceDB=run("v2BillingContext(db,'atomic-review','billing-test','review')");
 c.env.AI_V2_PAID_VERIFIED='true';
 let requests=0;
 c.fetch=async()=>{requests++;throw Error('response lost');};
 const call=()=>run("v2PaidJSONImpl(traceDB,env,'deepseek-flash','review',{},1200,'lite')");
 await assert.rejects(call(),/response lost/);
 await assert.rejects(call(),/未结预留/);
 assert.equal(requests,1);
 const rows=sql.prepare("SELECT request,actual FROM ai_v2_spend WHERE request LIKE 'doc:preview:atomic-review:review:%'").all();
 assert.equal(rows.length,1);
 assert.equal(rows[0].actual,null);
 sql.prepare("UPDATE ai_v2_candidates SET lease_token='new-owner' WHERE id='atomic-review'").run();
 await assert.rejects(call(),/租约/);
 assert.equal(requests,1);
}

// The upgraded policy keeps editorial, safety and cross-review roles independent.
reset();
c.env={...c.env,AI_V2_MODEL_UPGRADE:'true',AI_V2_EDITORIAL_PROVIDER:'deepseek',AI_V2_AUDIENCE_PROVIDER:'gemini',
 AI_V2_FIDELITY_PROVIDER:'gemini',AI_V2_SEMANTIC_QA:'true',AI_V2_INDEPENDENT_FREE_VERIFIED:'true',
 AI_V2_PAID_VERIFIED:'true',AI_V2_FREE_VERIFIED:'true',AI_V2_ALLOW_PEAK:'false',
 AI_COLLECTOR_PROFILE:'production',AI_V2_RED_FALLBACK:'false'};
c.fetch=async(url,opt)=>{
 const target=String(url);
 c.calls.push(target);
 if(target.includes('deepseek.com')){
  const body=JSON.parse(opt.body);
  assert.equal(body.model,'deepseek-flash');
  return Response.json({usage:{prompt_tokens:100,completion_tokens:50},choices:[
   c.failure==='refusal'?{finish_reason:'content_filter',message:{}}:{finish_reason:'stop',message:{content:JSON.stringify(c.red)}}]});
 }
 if(target.includes('api.groq.com')){
  assert.equal(JSON.parse(opt.body).model,'openai/gpt-oss-120b');
  return Response.json({choices:[{finish_reason:'stop',message:{content:JSON.stringify(c.blue)}}]});
 }
 if(c.failure==='refusal')return Response.json({promptFeedback:{blockReason:'SAFETY'}});
 if(c.failure===503)return new Response(null,{status:503});
 const verdict=c.failure==='malformed'?{}:c.failure==='negative'?{...c.audience,audience_tier:'blocked'}:c.audience;
 return Response.json({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(verdict)}]}}]});
};
sql.exec(fs.readFileSync(join(root,'deploy/pages/migrations/023-unified-monthly-budget.sql'),'utf8'));
now=Date.parse('2027-01-03T08:00:00Z'); // Weekend is off-peak.
assert.equal(await run('v2BudgetCap(db)'),30000000);
assert.equal(run('v2ExecutionWindow(env)'),true);
delete c.env.GEMINI_API_KEY;
assert.equal(run('v2PaidEnabled(env)'),false);
c.env.GEMINI_API_KEY='synthetic-gemini';
c.failure='refusal';
await assert.rejects(red(),e=>e.code==='editorial-manual-review');
assert.equal(c.calls.length,1);
const safety=()=>run("v2IndependentJSON(db,env,'audience','Independent safety',work,audienceValid)");
for(const verdict of ['refusal','malformed','negative']){
 sql.exec('DELETE FROM ai_v2_quota');
 c.calls.length=0;c.failure=verdict;
 if(verdict==='negative')assert.equal((await safety()).audience_tier,'blocked');
 else await assert.rejects(safety(),verdict==='refusal'?/模型安全拒绝/:/结构异常/);
 assert.equal(c.calls.length,1);
 assert.match(c.calls[0],/gemini-3\.8-flash/);
}
sql.exec('DELETE FROM ai_v2_quota');
c.calls.length=0;c.failure=503;
await run("v2IndependentJSON(db,env,'fidelity','Independent fidelity',work,x=>typeof x?.fatal==='boolean')");
assert.equal(c.calls.length,2);
assert.match(c.calls[0],/gemini-3\.5-flash-lite/);
assert.match(c.calls[1],/api\.groq\.com/);
assert.equal(run("v2TariffOffPeak(Date.parse('2027-01-04T00:59:00Z'))"),false);
assert.equal(run("v2TariffOffPeak(Date.parse('2027-01-04T04:00:00Z'))"),true);
now=Date.parse('2027-01-31T15:59:15Z');
assert.equal(run('v2ExecutionWindow(env)'),false);
console.log('PASS upgraded model routing, outage-only fallback, ¥30 trigger, Beijing month boundary');

// The upgraded red model supplies indices. Only the original source provides quotation text.
const selected = await vm.runInContext(`(async()=>{
 const abstract='This study examines how recognition helps constitute autonomy.';
 const body='Recognition is a social condition rather than a substitute for judgment.';
 v2ReviewEditorial=async(_db,_env,_ctx,_role,_prompt,data)=>({
  evidenceIndex:data.excerpt.indexOf(body),abstractIndex:0,bodyIndex:0,
  evidence:'fabricated quote',abstractEvidence:'fabricated abstract',confidence:.72,
  depth:7,argument:6,completeness:6,tone:8,reason:'此处说明了论证证据与自主判断之间的张力，足够用于测试。',
 });
 const red=await v2RedSelectEvidence({}, {}, null, [body], {abstract}, [{text:body}], [], 10);
 const confidenceGate=qualityEvidence({abstract},[{text:body}],{...red,relevant:true});
 v2ReviewEditorial=async()=>({evidenceIndex:1000,abstractIndex:'0',bodyIndex:null,evidence:body});
 const invalid=await v2RedSelectEvidence({}, {}, null, [body], {abstract}, [{text:body}], [], 10);
 return {red,abstract,body,confidenceGate,invalid};
})()`,c);
assert.equal(selected.red.evidence,selected.body);
assert.equal(selected.red.abstractEvidence,selected.abstract);
assert.equal(selected.red.bodyEvidence,selected.body);
assert.equal(selected.confidenceGate,null);
for(const field of ['evidence','abstractEvidence','bodyEvidence'])assert.equal(selected.invalid[field],null);

