import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync,readdirSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {webcrypto} from 'node:crypto';
import vm from 'node:vm';
const root=fileURLToPath(new URL('..',import.meta.url));
const read=p=>readFileSync(new URL('../'+p,import.meta.url),'utf8');
const code=execFileSync(process.execPath,['deploy/pages/build-library-cron.mjs'],{cwd:root,encoding:'utf8',maxBuffer:2000000}).replace('export default {\n  async scheduled','const scheduledWorker = {\n  async scheduled');
function fixture(){
 const sql=new DatabaseSync(':memory:');sql.exec('PRAGMA foreign_keys=ON');
 for(const name of readdirSync(new URL('../deploy/pages/migrations/',import.meta.url)).filter(n=>n.endsWith('.sql')).sort())sql.exec(read('deploy/pages/migrations/'+name));
 sql.exec('UPDATE curation_settings SET enabled=1');
 const db={first:async(q,...a)=>sql.prepare(q).get(...a),all:async(q,...a)=>sql.prepare(q).all(...a),run:async(q,...a)=>({meta:{changes:Number(sql.prepare(q).run(...a).changes)}}),stmt:(q,...a)=>({q,a}),batch:async stmts=>{sql.exec('BEGIN');try{const results=stmts.map(s=>({meta:{changes:Number(sql.prepare(s.q).run(...s.a).changes)}}));sql.exec('COMMIT');return results;}catch(e){sql.exec('ROLLBACK');throw e;}}};
 const c=vm.createContext({db,console,crypto:webcrypto,TextEncoder,TextDecoder,Response,URL,URLSearchParams,AbortSignal,Intl,fetch:async()=>{throw Error('No live fetch permitted');}});
 vm.runInContext(code,c);const run=s=>vm.runInContext(s,c);
 const put=(id,provider,payload,status='metadata')=>sql.prepare('INSERT INTO ai_v2_candidates(id,provider,title,url,payload,status,changed) VALUES(?,?,?,?,?,?,?)').run(id,provider,'Philosophy','https://example.org',JSON.stringify(payload),status,1);
 return {sql,db,c,run,put,close:()=>sql.close()};
}
test('metadata retry backoff is bounded, due candidates with no DOI are terminal and aliases never remain metadata',async()=>{
 const f=fixture();try{
  f.put('x','doaj',{provider:'doaj',doi:'10.1000/none'});f.c.row={provider:'doaj',doi:'10.1000/none'};
  f.run('v434ResolvePMC=async()=>null');
  let now=100000;
  for(const delay of [21600,0]){
   f.c.now=now*1000;assert.equal(await f.run("v434PromoteCatalog(db,{},[],'x',row,now)"),false);
   const r=f.sql.prepare("SELECT status,next_attempt FROM ai_v2_candidates WHERE id='x'").get();
   assert.equal(r.status,delay?'metadata':'rights');assert.equal(r.next_attempt,delay?now+delay:0);now+=delay;
  }
  f.put('no-doi','doaj',{provider:'doaj'});assert.equal(await f.run("v434PromoteCatalog(db,{},[],'no-doi',{provider:'doaj'},now)"),false);
  assert.equal(f.sql.prepare("SELECT status FROM ai_v2_candidates WHERE id='no-doi'").get().status,'rights');
  f.put('alias','doaj',{provider:'doaj'});await f.run("rrMetadataAlias(db,'alias','pmc:PMC42',200000)");
  const alias=f.sql.prepare("SELECT status,payload FROM ai_v2_candidates WHERE id='alias'").get();assert.equal(alias.status,'rejected');assert.equal(JSON.parse(alias.payload).canonicalCandidate,'pmc:PMC42');
  assert.equal(f.sql.prepare("SELECT count(*) n FROM library_source_review_events WHERE candidate='alias'").get().n,0);
  assert.equal(f.sql.prepare('SELECT count(*) n FROM ai_v2_spend').get().n,0);
 }finally{f.close();}
});
test('DOI quota exhaustion does not block direct PMC candidate; invalid full text never invokes paid or editorial model',async()=>{
 const f=fixture();try{
  const work={provider:'europe-pmc',pmcid:'PMC42',doi:'10.1000/test',license:'CC BY',license_mode:'full_text',title:'Philosophy',abstract:'A philosophical investigation.'};
  f.put('pmc:PMC42','europe-pmc',work);f.put('catalog','doaj',{provider:'doaj',doi:'10.1000/other'});
  f.c.now=Date.now();f.c.env={AI:{},AI_V2_FREE_VERIFIED:'true',AI_V2_ROUND_ROBIN:'true'};
  f.run("v2IndexPublished=async()=>true;v2Anchors=async()=>[];v2Semantic=async()=>({pass:true,anchor:.8,duplicate:0});v2ReviewReady=()=>true");
  f.sql.prepare('INSERT INTO ai_v2_quota VALUES(?,?,8)').run('catalog:doi-resolution',new Date(f.c.now).toISOString().slice(0,10));
  assert.match(await f.run('rrResolveOne(db,env,now)'),/完成/);
  assert.equal(f.sql.prepare("SELECT status FROM ai_v2_candidates WHERE id='pmc:PMC42'").get().status,'queued');
  f.run("curationFullText=async()=>({reason:'全文许可冲突或禁止改编'});v2PaidJSON=async()=>{throw Error('MUST NOT CALL PAID')};v2Screen=async()=>{throw Error('MUST NOT CALL EDITORIAL')}");
  assert.match(await f.run('v2ReviewRun(db,env,now)'),/全文或授权隔离/);
  assert.equal(f.sql.prepare("SELECT status FROM ai_v2_candidates WHERE id='pmc:PMC42'").get().status,'rights');
  assert.equal(f.sql.prepare('SELECT count(*) n FROM ai_v2_translation_jobs').get().n,0);assert.equal(f.sql.prepare('SELECT count(*) n FROM ai_v2_spend').get().n,0);
 }finally{f.close();}
});
test('scope admission persists translation queue and funnel only after complete verified source; adult is excluded from public admission',async()=>{
 const f=fixture();try{
  const work={provider:'europe-pmc',pmcid:'PMC43',doi:'10.1000/test',license:'CC BY',license_mode:'full_text',title:'Philosophy',abstract:'A philosophical investigation.'};
  f.put('pmc:PMC43','europe-pmc',work,'queued');f.c.now=Date.now();f.c.env={AI:{},AI_V2_FREE_VERIFIED:'true',AI_V2_ROUND_ROBIN:'true'};
  f.run("v2IndexPublished=async()=>true;v2Anchors=async()=>[];v2ReviewReady=()=>true;curationFullText=async()=>({license:'https://creativecommons.org/licenses/by/4.0/',units:[{kind:'p',text:'source evidence'}],fidelity:{requiresReview:false}});v2SemanticFull=async()=>({pass:true});v2AudienceScan=async()=>({tier:'public_academic'});v2Screen=async()=>({status:'accepted',reason:'scope evidence fixture',editorialPolicy:'scope-evidence-v1'})");
  assert.equal(await f.run('v2ReviewRun(db,env,now)'),'V2 审核结果：accepted');
  assert.equal(f.sql.prepare('SELECT state FROM ai_v2_translation_jobs').get().state,'queued');
  assert.deepEqual(f.sql.prepare('SELECT stage FROM ai_v2_intake_events ORDER BY stage').all().map(r=>r.stage),['admitted','discovered','verified']);
  f.put('adult','europe-pmc',work,'queued');f.sql.exec("UPDATE ai_v2_candidates SET status='accepted',evidence='{\"audience_tier\":\"club_adult\"}' WHERE id='adult'");
  assert.equal(f.sql.prepare("SELECT count(*) n FROM ai_v2_intake_events WHERE candidate='adult' AND stage='admitted'").get().n,0);
 }finally{f.close();}
});
test('strict JSON and best-effort legacy details retain only source-backed feedback',()=>{
 const f=fixture();try{
  assert.equal(f.run('qualityStructuredJSON("```json\\n{\\"ok\\":true}\\n```").ok'),true);
  assert.throws(()=>f.run('qualityStructuredJSON("{\\"ok\\":")'),/JSON 无效/);
  f.c.units=[{id:1,source:'The whole\n  clause must be preserved.'},{id:2,source:'Another source.'}];
  f.c.verdict={failedIds:[1,2],reason:'fallback',issues:[{id:1,sourceQuote:'whole clause',reason:'遗漏'},{id:2,sourceQuote:'invented',reason:'bad'},{id:3,sourceQuote:'Other',reason:'bad'}]};
  let details=f.run('legacyFidelityIssues(verdict,units)');assert.equal(details.length,1);assert.equal(details[0].sourceQuote,'whole\n  clause');
  f.c.verdict.issues='bad';assert.equal(f.run('legacyFidelityIssues(verdict,units)').length,0);
  delete f.c.verdict.issues;assert.equal(f.run('legacyFidelityIssues(verdict,units)').length,0);
 }finally{f.close();}
});
test('unsettled document reservation blocks only the same document and stage',async()=>{
 const f=fixture();try{
  f.c.now=Date.now();f.c.env={AI_COLLECTOR_PROFILE:'core'};
  f.c.a={billingJob:{candidate:'pmc:1',phase:'translation'}};f.c.b={billingJob:{candidate:'pmc:2',phase:'translation'}};
  const prefix=f.run('v2PaidDocumentScope(a,env)');const other=f.run('v2PaidDocumentScope(b,env)');
  assert.equal(prefix,'doc:core:pmc%3A1:translation:');assert.notEqual(prefix,other);
  assert.equal(await f.run('v2Reserve(db,"'+prefix+'hash:one","deepseek-flash",1,now,null,"'+prefix+'")'),true);
  assert.equal(await f.run('v2Reserve(db,"'+prefix+'newhash:two","deepseek-flash",1,now,null,"'+prefix+'")'),false);
  assert.equal(await f.run('v2Reserve(db,"'+other+'hash:three","deepseek-flash",1,now,null,"'+other+'")'),true);
 }finally{f.close();}
});
test('¥30 hard cap includes unresolved reservations even with a permissive trigger',async()=>{
 const f=fixture();try{
  f.sql.exec("DROP TRIGGER ai_v2_budget_cap; CREATE TRIGGER ai_v2_budget_cap BEFORE INSERT ON ai_v2_spend WHEN NEW.reserved>999999999 BEGIN SELECT RAISE(ABORT,'ai_v2_budget_cap'); END;");
  f.c.now=Date.parse('2026-12-13T12:00:00Z');
  assert.equal(await f.run("v2Reserve(db,'a','deepseek-flash',29999999,now)"),true);
  assert.equal(await f.run("v2Reserve(db,'b','deepseek-flash',2,now)"),false);
  assert.equal(await f.run("v2Reserve(db,'c','deepseek-flash',1,now)"),true);
  assert.equal(await f.run('v2Spend(db,now)'),30000000);
 }finally{f.close();}
});

test('regular idle slots bypass scheduler work while due work remains eligible',async()=>{
 const f=fixture();try{
  f.c.env={AI:{},AI_V2_FREE_VERIFIED:'true'};f.c.now=Date.now();
  f.run('v2ReviewReady=()=>true;v2PaidEnabled=()=>false');
  assert.equal(await f.run("collectorRegularReady(db,env,now,'review')"),false);
  f.put('due','europe-pmc',{},'queued');
  assert.equal(await f.run("collectorRegularReady(db,env,now,'review')"),true);
 }finally{f.close();}
});

test('primary PMC missing body falls back to independently validated XML, never to a conflicting license',async()=>{
 const f=fixture();try{
  f.c.work={pmcid:'PMC42',doi:'10.1000/test',license:'CC BY'};
  const p1='A philosophical inquiry into the relation between agency and responsibility. '.repeat(8);
  const p2='Recognition and autonomy are investigated in the context of human subjectivity. '.repeat(8);
  const xml=(doi='10.1000/test',license='by/4.0',body=true)=>`<article article-type="research-article"><front><article-meta><article-id pub-id-type="pmc">42</article-id>${doi?`<article-id pub-id-type="doi">${doi}</article-id>`:''}<permissions><license><license-p>Distributed under the terms of the Creative Commons Attribution license https://creativecommons.org/licenses/${license}/</license-p></license></permissions></article-meta></front>${body?`<body><p>${p1}</p><p>${p2}</p></body>`:''}</article>`;
  f.c.primary=xml('10.1000/test','by/4.0',false);f.c.backup=xml();f.c.calls=[];
  f.c.download=async(url)=>{f.c.calls.push(String(url));return f.c.calls.length===1?f.c.primary:f.c.backup;};f.run('curationDownload=download');
  assert.equal(f.run('curationParseXML(backup,work)').reason,undefined);
  assert.equal((await f.run('curationFullText(work)')).reason,undefined);assert.equal(f.c.calls.length,2);
  f.c.primary=xml('10.1000/test','by-nc/4.0');f.c.calls.length=0;
  assert.ok((await f.run('curationFullText(work)')).reason);assert.equal(f.c.calls.length,1);
  f.c.primary=xml('');f.c.backup=xml('');f.c.calls.length=0;
  assert.equal((await f.run('curationFullText(work)')).reason,'全文身份校验失败');assert.equal(f.c.calls.length,2);
 }finally{f.close();}
});

test('expanded active subcap includes tool and model reservations without blocking translation under the global cap',async()=>{
 const f=fixture();try{
  f.c.now=Date.parse('2026-12-13T12:00:00Z');
  assert.equal(await f.run("v2Reserve(db,'active:search:a','deepseek-search',6000000,now,null,null,12000000)"),true);
  assert.equal(await f.run("v2Reserve(db,'active:model:b','deepseek-flash',6000000,now,null,null,12000000)"),true);
  assert.equal(await f.run("v2Reserve(db,'active:fetch:c','deepseek-fetch',1,now,null,null,12000000)"),false);
  assert.equal(await f.run("v2Reserve(db,'doc:core:translation','deepseek-flash',1000000,now)"),true);
  assert.equal(await f.run('v2Spend(db,now)'),13000000);
 }finally{f.close();}
});
test('publisher routing, XML negotiation and catalog limits',async()=>{
 const f=fixture();try{
  for(const p of ['plos','olh']){
   f.c.p=p;
   assert.equal(f.run("editorialRoute(p,'CC BY',true)"),'full_text');
   assert.equal(f.run("editorialRoute(p,'CC BY',false)"),'metadata');
   assert.equal(f.run("editorialRoute(p,'CC BY-NC',true)"),'metadata');
  }
  f.c.fetch=async(url,options)=>{assert.equal(options.redirect,'manual');assert.equal(options.headers?.Accept,url.pathname==='/xml'?'application/xml, text/xml, */*;q=0.1':undefined);return new Response('<article/>');};
  await f.run("curationDownload(new URL('https://example.org/xml'),100,undefined,true)");
  await f.run("curationDownload(new URL('https://example.org/json'),100)");
  for(const [id,miss,n] of [['open',true,2],['http',false,4]]){
   f.put(id,'openedition',{});
   for(let i=1;i<=n;i++){
    await f.run(`rrMetadataFailure(db,'${id}',100,'${miss?'miss':'HTTP 503'}',${miss})`);
    assert.equal(f.sql.prepare('SELECT status FROM ai_v2_candidates WHERE id=?').get(id).status,i===n?'rights':'metadata');
   }
  }
 }finally{f.close();}
});
