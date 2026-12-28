import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {webcrypto,createHash} from 'node:crypto';
const code=readFileSync(new URL('../deploy/pages/auto-publication.js',import.meta.url),'utf8');
function fixture(){
 const calls=[];
 const source='Recognition is not merely subjective approval.';
 const c=vm.createContext({TextEncoder,Date,crypto:webcrypto,console,db:{first:async()=>({ok:1})},
 env:{AI_V2_FIDELITY_PRO:'true'},job:{candidate:'a',lease_token:'t'},units:[{kind:'p',text:source}],output:[{text:'承认仅仅是主观认可。'}],progress:{polish:{0:'承认仅仅是主观认可。'}},fidelityPolicy:'semantic-v1',
 digest:async s=>createHash('sha256').update(s).digest('hex'),
 v2IndependentProvider:()=> 'cloudflare',v2ModelUpgrade:()=>false,
 fidelityVerdict:(x,ids)=>Array.isArray(x?.units)&&x.units.length===ids.length&&x.units.every((u,i)=>u.id===ids[i]),
 v2PaidEnabled:()=>true,v2ExecutionWindow:()=>true,v2Spend:async()=>0,v2Quota:async()=>true,
 v2PaidMessages:(s,d)=>[{content:s},{content:JSON.stringify(d)}],v2PaidInputBound:()=>100,
 v2TranslationPrompt:()=> 'repair',qualityGlossary:[],
 v2IndependentJSON:async(db,env,role,prompt,data)=>{calls.push('independent');return {units:data.units.map(u=>({id:u.id,ok:u.translation.includes('并非'),issue:u.translation.includes('并非')?'none':'terminology'}))}},
 });
 vm.runInContext(code,c);
 Object.assign(c,{v2PaidEnabled:()=>true,v2ExecutionWindow:()=>true,v2BjtDay:()=>"2026-12-14",v2PaidInputBound:()=>100});
 c.v2PaidJSON=async(db,env,model,prompt,data)=>{calls.push(model);if(model==='deepseek-v4-pro')return {units:[{id:0,disagreement:false,sourceQuote:'not merely subjective approval',reason:'原文明确否定仅仅是主观认可这一解释。'}]};assert.ok(data.expertAdvice);return {translations:[{id:0,text:'承认并非仅仅是主观认可。'}]};};
 return {c,calls,run:s=>vm.runInContext(s,c)};
}
test('expert advice requires exact source evidence',()=>{const {run}=fixture();assert.equal(run("fidelityProValid({units:[{id:0,disagreement:false,sourceQuote:'invented quotation',reason:'这是一条足够长的具体解释。'}]},[{id:0,source:units[0].text}])"),false);});
test('expert arbitration cannot pass a translation; repair requires another independent check',async()=>{const {c,calls,run}=fixture();const step=()=>run('fidelityStep(db,env,job,units,output,progress)');assert.equal((await step()).state,'queued');assert.equal((await step()).state,'queued');assert.equal((await step()).state,'queued');c.output[0].text=c.progress.polish[0];assert.equal((await step()).state,'queued');assert.equal((await step()).state,'passed');assert.deepEqual(calls,['independent','deepseek-v4-pro','deepseek-flash','independent']);});
test('budget guard prevents expert call',async()=>{const {c,calls,run}=fixture();c.v2Spend=async()=>15000000;assert.equal(await run("fidelityProAdvice(db,env,[{id:0,source:units[0].text,translation:output[0].text}])"),null);assert.equal(calls.length,0);});

for(const gate of ['v2Quota','v2ExecutionWindow'])test(gate+' defers without caching a failed decision and resumes',async()=>{
 const {c,calls,run}=fixture(),step=()=>run('fidelityStep(db,env,job,units,output,progress)');
 await step();
 c.progress.fidelity.repairs[0]=1;
 c[gate]=()=>false;
 const result=await step();
 assert.equal(result.state,'deferred');
 assert.ok(result.delay>0&&result.delay<=86400);
 assert.equal(c.progress.fidelity.expertAttempts,0);
 assert.deepEqual(Object.keys(c.progress.fidelity.expert),[]);
 c[gate]=()=>true;
 assert.equal((await step()).state,'queued');
 assert.deepEqual(calls,['independent','deepseek-v4-pro']);
});
test('disagreement stops before Flash and retains disputed ids for review',async()=>{
 const {c,calls,run}=fixture(),paid=c.v2PaidJSON,step=()=>run('fidelityStep(db,env,job,units,output,progress)');
 c.v2PaidJSON=async(...args)=>{const result=await paid(...args);result.units[0].disagreement=true;return result;};
 await step();await step();
 const verdict=await step();
 assert.equal(verdict.state,'rejected');
 assert.match(verdict.reason,/人工复核段落 0/);
 assert.deepEqual([...c.progress.fidelity.manualReview],[0]);
 assert.deepEqual(calls,['independent','deepseek-v4-pro']);
});
test('Pro budget guard allows first terminology repair and independent recheck',async()=>{
 const {c,calls,run}=fixture(),step=()=>run('fidelityStep(db,env,job,units,output,progress)');
 c.v2Spend=async()=>15000000;
 c.v2PaidJSON=async(db,env,model,prompt,data)=>{
  calls.push(model);
  assert.equal(model,'deepseek-flash');
  assert.equal(data.expertAdvice,undefined);
  return {translations:[{id:0,text:'承认并非仅仅是主观认可。'}]};
 };
 assert.equal((await step()).state,'queued');
 assert.equal((await step()).state,'queued');
 const f=c.progress.fidelity;
 assert.equal(f.repairs[0],1);
 assert.equal(f.expertAttempts,0);
 assert.deepEqual(Object.keys(f.expert),[]);
 c.output[0].text=c.progress.polish[0];
 assert.equal((await step()).state,'queued');
 assert.equal((await step()).state,'passed');
 assert.deepEqual(calls,['independent','deepseek-flash','independent']);
});
test('Pro budget guard rejects repeated failure after one Flash repair',async()=>{
 const {c,calls,run}=fixture(),step=()=>run('fidelityStep(db,env,job,units,output,progress)');
 c.v2Spend=async()=>15000000;
 await step();
 c.progress.fidelity.repairs[0]=1;
 const result=await step();
 assert.equal(result.state,'rejected');
 assert.equal(result.reason,'Pro 保护线、输入限制或裁决校验失败，需人工复核段落 0');
 assert.deepEqual(calls,['independent']);
});

import {DatabaseSync} from 'node:sqlite';
const page=name=>readFileSync(new URL('../deploy/pages/'+name,import.meta.url),'utf8');
async function disputeFixture(){
 const {c,run,calls}=fixture(),paid=c.v2PaidJSON,step=()=>run('fidelityStep(db,env,job,units,output,progress)');
 c.v2PaidJSON=async(...args)=>{const reply=await paid(...args);reply.units[0].disagreement=true;return reply};
 await step();await step();assert.equal((await step()).state,'rejected');
 const sql=new DatabaseSync(':memory:');
 sql.exec(page('migrations/015-ai-operations.sql'));
 sql.exec("CREATE TABLE ai_v2_translation_jobs(candidate TEXT PRIMARY KEY,state TEXT,lease_until INTEGER,source_hash TEXT,changed INTEGER,progress TEXT,next_attempt INTEGER,reason TEXT);CREATE TABLE ai_v2_candidates(id TEXT);INSERT INTO ai_v2_candidates VALUES('a')");
 sql.prepare("INSERT INTO ai_v2_translation_jobs VALUES('a','rejected',0,'source',1,?,9999999999,'conflict')").run(JSON.stringify(c.progress));
 const db={first:async(q,...args)=>sql.prepare(q).get(...args),all:async()=>[],stmt:(q,...args)=>()=>({meta:sql.prepare(q).run(...args)}),batch:async statements=>statements.map(fn=>fn())};
 Object.assign(c,{fail:(status,msg)=>{throw Object.assign(Error(msg),{status})},budgetDB:()=>db,legacyScope:()=> 'test',
 escapeHTML:s=>s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;')});
 const monitor=page('publication-monitor.js'),lib=page('library.js');
 run(monitor.slice(monitor.indexOf('const monitorEsc'),monitor.indexOf('const monitorDate')));
 run(monitor.slice(monitor.indexOf('async function monitorTask'),monitor.indexOf('async function monitorLegacyQueue')));
 run(lib.slice(lib.indexOf('const libraryActions'),lib.indexOf('};',lib.indexOf('const libraryActions'))+2));
 run(lib.slice(lib.indexOf('function libraryForm('),lib.indexOf('async function libraryGet(')));
 const panel=async()=>(await c.monitorTask(db,{AI_SHARED_BUDGET:'true'},'a')).html;
 const token=(await panel()).match(/name="reviewToken" value="([^"]+)"/)?.[1];
 assert.ok(token);
 const accept=()=>c.opsManage(db,'ops-fidelity-accept',{id:'a',reviewToken:token},{});
 return {sql,accept,panel,c,step,calls,row:()=>sql.prepare('SELECT * FROM ai_v2_translation_jobs').get()};
}
test('owner acceptance is audited once and bound to the exact translation',async()=>{
 const {sql,accept,row,c,step,calls}=await disputeFixture();
 await accept();
 const saved=row();assert.equal(saved.state,'queued');assert.equal(saved.next_attempt,saved.changed);
 assert.equal(saved.reason,'站长已人工复核争议段落，继续流水线');
 c.progress=JSON.parse(saved.progress);
 assert.deepEqual(c.progress.fidelity.manualReview,[]);
 assert.deepEqual(c.progress.fidelity.manualApproved,{0:await c.digest(c.output[0].text)});
 await assert.rejects(accept(),{status:409});
 assert.deepEqual(sql.prepare('SELECT action,target FROM ai_ops_actions').all().map(x=>[x.action,x.target]),[['ops-fidelity-accept','a']]);
 assert.equal((await step()).state,'passed');
 c.output[0].text=c.progress.polish[0]='修改后的译文';
 assert.equal((await step()).state,'queued');
 assert.equal(c.progress.fidelity.manualApproved[0],undefined);
 assert.equal(calls.at(-1),'independent');
 sql.close();
});
test('another failed unit remains subject to independent review after acceptance',async()=>{
 const {sql,accept,row,c,step,calls}=await disputeFixture();
 await accept();c.progress=JSON.parse(row().progress);
 c.units.push({kind:'p',text:'Another independent argument.'});
 c.output.push({text:'第二段'});c.progress.polish[1]='第二段';
 assert.equal((await step()).state,'queued');assert.equal(calls.at(-1),'independent');
 c.v2Quota=()=>false;
 assert.equal((await step()).state,'deferred');
 sql.close();
});
test('non-disputed, leased and stale tasks fail with 409 without auditing approval',async()=>{
 for(const update of ["state='queued'","progress=json_set(progress,'$.fidelity.manualReview',json('[]'))","lease_until=9999999999","progress=json_set(progress,'$.polish.0','改稿')"]){
  const {sql,accept}=await disputeFixture();
  sql.exec('UPDATE ai_v2_translation_jobs SET '+update);
  await assert.rejects(accept(),{status:409});
  assert.equal(sql.prepare('SELECT count(*) n FROM ai_ops_actions').get().n,0);
  sql.close();
 }
});
test('legacy dispute panel escapes all evidence and asks for confirmation',async()=>{
 const {sql,row,panel}=await disputeFixture(),p=JSON.parse(row().progress);
 delete p.fidelity.manualExpertKey;
 const unit=Object.values(p.fidelity.expert)[0][0];
 unit.sourceQuote='<quote>';unit.reason='<reason>';p.polish[0]='<translation>';
 sql.prepare('UPDATE ai_v2_translation_jobs SET progress=?').run(JSON.stringify(p));
 const html=await panel();
 for(const label of ['quote','reason','translation'])assert.ok(html.includes('&lt;'+label+'&gt;'));
 assert.match(html,/class="fidelity-pair"/);
 assert.ok(html.indexOf('当前校订译文')>html.indexOf('原文引用'));
 assert.ok(html.indexOf('Pro 裁决理由')>html.indexOf('当前校订译文'));
 assert.match(html,/data-action="ops-fidelity-accept"/);assert.match(html,/data-confirm="确认/);
 sql.close();
});
test('seven owner switches expose only fixed labels and safe action ids',async()=>{
 const {run,c}=fixture(),src=page('publication-monitor.js'),lib=page('library.js');
 run(src.slice(src.indexOf('async function monitorAIControls'),src.indexOf('async function monitorActiveResearch')));
 run(lib.slice(lib.indexOf('const libraryActions'),lib.indexOf('};',lib.indexOf('const libraryActions'))+2));
 run(lib.slice(lib.indexOf('function libraryForm('),lib.indexOf('async function libraryGet(')));
 const html=await c.monitorAIControls({first:async()=>null,all:async()=>[]},{AI_V2_ACTIVE_DISCOVERY:'true',AI_V2_ACTIVE_MEMORY:'https://private.invalid',DEEPSEEK_API_KEY:'secret'});
 assert.equal(html.match(/<li[ >]/g).length,7);
 assert.equal(html.match(/data-on/g).length,1);
 assert.equal(html.match(/data-action="ops-ai-enable"/g).length,6);
 assert.match(html,/aria-label="关闭主动发现"/);
 assert.doesNotMatch(html,/https|secret|AI_V2/);
});
