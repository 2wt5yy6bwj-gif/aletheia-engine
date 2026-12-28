import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import fs from 'node:fs';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import {webcrypto} from 'node:crypto';
const root=fileURLToPath(new URL('..',import.meta.url));
const sql=new DatabaseSync(':memory:');sql.exec('PRAGMA foreign_keys=ON');
const db={first:async(q,...a)=>sql.prepare(q).get(...a),all:async(q,...a)=>sql.prepare(q).all(...a),run:async(q,...a)=>({meta:{changes:Number(sql.prepare(q).run(...a).changes)}}),stmt:(q,...a)=>({q,a}),batch:async(stmts)=>{sql.exec('BEGIN');try{const r=stmts.map(x=>({meta:{changes:Number(sql.prepare(x.q).run(...x.a).changes)}}));sql.exec('COMMIT');return r;}catch(e){sql.exec('ROLLBACK');throw e;}}};
let now=Date.parse('2026-11-24T17:00:00Z');class FixedDate extends Date{constructor(...a){super(...(a.length?a:[now]));}static now(){return now;}}
const c=vm.createContext({console,db,Date:FixedDate,crypto:webcrypto,TextEncoder,TextDecoder,AbortSignal,Response,URL,Intl,fetch:async()=>{throw Error('Unexpected external fetch')}});
vm.runInContext(execFileSync(process.execPath,['deploy/pages/build-library-cron.mjs'],{cwd:root,encoding:'utf8',maxBuffer:2000000}).replace('export default {\n  async scheduled','const scheduledWorker = {\n  async scheduled'),c);
const run=s=>vm.runInContext(s,c);
await run('libraryInit(db)');await run('curationInit(db)');
for(const f of ['009-ai-pipeline-v2.sql','010-ai-v2-budget-boundary.sql','012-ai-review-checkpoints.sql'])sql.exec(fs.readFileSync(join(root,'deploy/pages/migrations',f),'utf8'));
sql.exec('UPDATE curation_settings SET enabled=1');
const stamp=Math.floor(now/1000);
sql.prepare("INSERT INTO ai_v2_candidates(id,provider,title,url,payload,status,lease_token,lease_until,changed) VALUES(?,?,?,?,?,'running',?,?,?)").run('fixture','europe-pmc','fixture','https://example.org','{}','lease-a',stamp+900,stamp);
// Atomic reservations: a denied minute or lane does not consume other keys.
const keys=[['shared','day',20],['shared','minute',3],['lane','day',10]];c.keys=keys;
for(let i=0;i<3;i++)assert.equal(await run('v2QuotaGroup(db,keys)'),true);
assert.equal(await run('v2QuotaGroup(db,keys)'),false);
assert.equal(sql.prepare("SELECT used FROM ai_v2_quota WHERE provider='shared' AND period='day'").get().used,3);
sql.prepare("UPDATE ai_v2_quota SET used=10 WHERE provider='lane'").run();
c.keys=[['shared','day',20],['shared','minute2',3],['lane','day',10]];
assert.equal(await run('v2QuotaGroup(db,keys)'),false);
assert.equal(sql.prepare("SELECT count(*) n FROM ai_v2_quota WHERE period='minute2'").get().n,0);
// Force an interrupted long academic audit; saved chunks should not be called twice.
c.work={title:'An academic examination of autonomy',abstract:'A study of subjectivity and philosophical judgment.'};
c.units=Array.from({length:7},(_,i)=>({text:('Academic discussion of desire, liberty and subjectivity. Section '+i+'. ').repeat(60)}));
c.guardCalls=0;c.judgeCalls=0;
c.env={AI:{run:async()=>{c.guardCalls++;return {response:'unsafe S12'}}}};
run("v2FreeJSON=async()=>{judgeCalls++;return {audience_tier:'public_academic',reason:'此处讨论哲学概念和主体性，没有露骨内容或剥削性质。',minors:false,nonconsensual:false,exploitation:false,graphic:false}}");
c.ctx=run("v2ReviewContext('fixture','lease-a','source','source-version-a')");
await assert.rejects(run('v2AudienceScan(db,env,work,units,false,ctx)'),/审核检查点/);
assert.equal(c.judgeCalls,2);assert.equal(c.guardCalls,3);
const firstCount=sql.prepare('SELECT count(*) n FROM ai_v2_review_steps').get().n;
assert.equal(firstCount,5);
let complete=null;let rounds=1;
while(!complete&&rounds<20){rounds++;c.ctx=run("v2ReviewContext('fixture','lease-a','source','source-version-a')");try{complete=await run('v2AudienceScan(db,env,work,units,false,ctx)')}catch(e){assert.match(e.message,/审核检查点/)}}
assert.ok(complete);assert.equal(complete.tier,'public_academic');
assert.equal(c.guardCalls,complete.checked);assert.equal(c.judgeCalls,complete.checked);
const calls=c.guardCalls+c.judgeCalls;
c.ctx=run("v2ReviewContext('fixture','lease-a','source','source-version-a')");
await run('v2AudienceScan(db,env,work,units,false,ctx)');assert.equal(c.guardCalls+c.judgeCalls,calls);
const raw=sql.prepare('SELECT result FROM ai_v2_review_steps').all();assert.ok(raw.every(x=>!x.result.includes('Academic discussion')));
// A changed source hash or model invalidates prior evidence, and stale lease cannot write.
c.ctx=run("v2ReviewContext('fixture','lease-a','source','source-version-b')");
await assert.rejects(run('v2AudienceScan(db,env,work,units,false,ctx)'),/审核检查点/);
assert.ok(c.guardCalls+c.judgeCalls>calls);
sql.prepare("UPDATE ai_v2_candidates SET lease_token='lease-b' WHERE id='fixture'").run();
await assert.rejects(run('v2AudienceScan(db,env,work,units,false,ctx)'),/审核租约已失效/);
// Simulate provider redirect and verify credentials are not forwarded.
c.fetchCalls=[];c.fetch=async(url,opt)=>{c.fetchCalls.push({url,redirect:opt.redirect});return new Response(null,{status:302,headers:{Location:'https://example.org/never-follow'}})};
c.gem={AI_V2_FREE_VERIFIED:'true',GEMINI_API_KEY:'test-key'};
await assert.rejects(run("v2ProviderJSON(db,gem,'lite','test',{})"),/重定向已拒绝/);
c.paid={AI_PIPELINE_V2:'true',AI_V2_PAID_VERIFIED:'true',DEEPSEEK_API_KEY:'test-key'};
await assert.rejects(run("v2PaidJSON(db,paid,'deepseek-flash','test',{},32)"),/重定向已拒绝/);
assert.equal(c.fetchCalls.length,2);assert.ok(c.fetchCalls.every(x=>x.redirect==='manual'));assert.ok(c.fetchCalls.every(x=>!x.url.includes('never-follow')));
// Paid reservation remains even if provider returns a redirect with unknown usage.
assert.equal(sql.prepare('SELECT count(*) n FROM ai_v2_spend WHERE actual IS NULL').get().n,1);
console.log(JSON.stringify({status:'PASS',reviewChunks:complete.checked,resumeRounds:rounds,guardCallsWithoutDuplicates:complete.checked,contextCallsWithoutDuplicates:complete.checked,quotaAtomic:true,sourceChangeInvalidates:true,leaseProtection:true,redirectRejectedWithoutFollow:true,paidReservationRetained:true,actualExternalCalls:0}));
