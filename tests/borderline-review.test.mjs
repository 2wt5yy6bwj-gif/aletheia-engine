import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import {execFileSync} from 'node:child_process';
import vm from 'node:vm';
import {webcrypto} from 'node:crypto';
const root=new URL('../',import.meta.url);
const code=execFileSync(process.execPath,['deploy/pages/build-library-cron.mjs'],{cwd:root,encoding:'utf8',maxBuffer:3000000})
 .replace('export default {\n  async scheduled','const scheduledWorker = {\n  async scheduled');
const source='Philosophical inquiry into the limits of recognition and the nature of moral autonomy. '.repeat(65);
function setup(){
 const sql=new DatabaseSync(':memory:');
 sql.exec("CREATE TABLE library_items(id TEXT PRIMARY KEY,revision INTEGER)");
 sql.exec(readFileSync(new URL('deploy/pages/migrations/009-ai-pipeline-v2.sql',root),'utf8'));
 sql.exec("CREATE TABLE library_source_config(id TEXT,state TEXT); INSERT INTO library_source_config VALUES('europe-pmc','active')");
 const db={first:async(q,...a)=>sql.prepare(q).get(...a),run:async(q,...a)=>sql.prepare(q).run(...a),
   all:async(q,...a)=>q.includes('FROM ai_v2_vectors')?[]:sql.prepare(q).all(...a)};
 const env={AI_V2_BORDERLINE_REVIEW:'true',AI_V2_SCOPE_EVIDENCE:'true',AI_V2_RELAXED_EDITORIAL:'true'};
 const c=vm.createContext({db,env,source,crypto:webcrypto,URL,URLSearchParams,AbortSignal,Response,TextEncoder,TextDecoder,Intl,console});
 const run=s=>vm.runInContext(s,c);
 run(code);
 run(`v2PaidEnabled=()=>true;v2ExecutionWindow=()=>true;v2Anchors=async()=>[{vector:[1,0]}];
 v2Embed=async()=>[0.53,Math.sqrt(1-0.53**2)];v2PaidJSON=async()=>({relevant:true,quote:source.slice(0,70)})`);
 return {run,sql,env};
}
test('historical abstract is rescored, never directly accepted, and gets one daily vote',async()=>{
 const {run,sql,env}=setup();
 for(const id of ['PMC1','PMC2'])sql.prepare("INSERT INTO ai_v2_candidates(id,provider,title,url,abstract,payload,status,anchor_score,duplicate_score,feedback_reason,changed) VALUES(?,'europe-pmc','A','https://example.org',?,?,'rejected',0.53,0,'摘要母题不足或疑似重复',1)").run('pmc:'+id,source,JSON.stringify({pmcid:id,license:'CC BY'}));
 const recover=()=>run('rrBorderlineRecovery(db,env,Date.now())');
 const states=()=>sql.prepare('SELECT status FROM ai_v2_candidates ORDER BY id').all().map(r=>r.status);
 delete env.AI_V2_BORDERLINE_REVIEW;
 await recover();assert.deepEqual(states(),['rejected','rejected']);
 env.AI_V2_BORDERLINE_REVIEW='true';await recover();await recover();
 assert.deepEqual(states(),['queued','rejected']);
});
test('fabricated quotes, disabled billing and quota exhaustion cannot authorize review',async()=>{
 const {run}=setup();
 const vote=()=>run("rrBorderlineVote(db,env,'body','title',source)");
 run('v2PaidEnabled=()=>false');assert.equal(await vote(),null);
 run("v2PaidEnabled=()=>true;v2PaidJSON=async()=>({relevant:true,quote:'x'.repeat(40)})");
 assert.equal(await vote(),null);
 run("v2PaidJSON=async()=>{throw Error('unexpected second call')}");
 assert.equal(await vote(),null);
});
test('full text requires two supporting regions and keeps duplicate veto',async()=>{
 const {run}=setup();
 const check=()=>run("v2SemanticFull(db,env,[{vector:[1,0]}],'title',source,0.57)");
 run('v2Embed=async()=>[0.57,Math.sqrt(1-0.57**2)];db.all=async(q,m,after)=>after?[]:[{item:"a",vector:JSON.stringify(await v2Embed())}]');
 assert.equal((await check()).pass,false);
 run('db.all=async()=>[];let i=0;v2Embed=async()=>i++?[0,1]:[0.57,Math.sqrt(1-0.57**2)]');
 assert.equal((await check()).pass,false);
 run('v2Embed=async()=>[0.57,Math.sqrt(1-0.57**2)]');
 assert.equal((await check()).borderlineVote,true);
});
test('network backoff preserves four-attempt limit and XML identity checks',async()=>{
 const {run,sql}=setup();
 sql.exec("INSERT INTO ai_v2_candidates(id,provider,title,url,abstract,payload,status,changed) VALUES('a','europe-pmc','a','a','a','{}','metadata',0)");
 for(const delay of [1800,3600,7200,0]){
  await run("rrMetadataFailure(db,'a',0,'HTTP 503')");
  assert.equal(sql.prepare("SELECT next_attempt FROM ai_v2_candidates").get().next_attempt,delay);
 }
 assert.equal(sql.prepare('SELECT status FROM ai_v2_candidates').get().status,'rights');
 assert.equal(run("rrRetryBase('syntax error')"),21600);
 assert.throws(()=>run("curationParseXML('<!doctype html><html/>',{})"),/HTML/);
 assert.equal(run(`curationParseXML('  <?xml version="1.0"?><article/>',{}).reason`),'全文身份校验失败');
 assert.match(run('curationMediaReason({figures:2,tables:1})'),/图 2，表 1/);
});
test('MDPI recovery follows actual origin and keeps paused catalogs closed',async()=>{
 for(const score of [0.53,0.57])for(const origin of ['deepseek-active','mdpi-philosophies','doaj','unknown']){
  const {run,sql,env}=setup();
  env.AI_V2_MDPI_JATS='true';
  sql.exec("INSERT INTO library_source_config VALUES('doaj','paused'),('mdpi-philosophies','active')");
  const doi='10.3390/philosophies11020034';
  const payload={doi,publisher:'mdpi',publisherVerified:true,license:'CC BY',discoveryOrigin:{provider:origin}};
  sql.prepare("INSERT INTO ai_v2_candidates(id,provider,title,url,abstract,payload,status,anchor_score,duplicate_score,feedback_reason,changed) VALUES(?,'mdpi','A','https://example.org',?,?,'rejected',?,0,'语义相关性或查重未通过',1)").run('mdpi:'+doi,source,JSON.stringify(payload),score);
  await run(score<0.55?'rrBorderlineRecovery(db,env,Date.now())':'rrRecoverMarginal(db,env,Date.now())');
  assert.equal(sql.prepare('SELECT status FROM ai_v2_candidates').get().status,['doaj','unknown'].includes(origin)?'rejected':'queued',origin+score);
 }
});

test('catalog lane prefers healthy sources, not AI merit, and only spends quota on eligible bounded fallback',async()=>{
 for(const mode of ['held','success','slow','quota']){
  const {run,sql,env}=setup();
  env.AI={};env.AI_V2_FREE_VERIFIED='true';
  env.AI_COLLECTOR_PROFILE='production';env.AI_COLLECTOR_ADAPTIVE='true';env.AI_COLLECTOR_HIGH_THROUGHPUT='true';
  env.AI_V2_FIXED_CAPACITY='true';env.AI_V2_POLL_LOAD_VERIFIED='true';
  sql.exec("INSERT INTO library_source_config VALUES('doaj','active'),('openedition','active'),('hal-shs','active')");
  const when=Date.parse('2026-12-23T03:00:00Z'),stamp=when/1000;
  const add=(id,provider,changed,attempts,next,priority,reason='')=>sql.prepare("INSERT INTO ai_v2_candidates(id,provider,title,url,abstract,payload,status,changed,attempts,next_attempt,feedback_reason) VALUES(?,?,?,?,?,?,'metadata',?,?,?,?)").run(id,provider,'A','https://example.org','A',JSON.stringify({activeEditorial:{academic:{priority}}}),changed,attempts,next,reason);
  add('a','doaj',stamp-300,0,0,100);
  add('deferred','doaj',stamp-10,2,stamp+7200,100,'候选暂缓；全文接口返回 HTML');
  add('held','doaj',stamp-20,4,0,100,'OLH 自动访问受限；待官方授权');
  sql.exec("UPDATE ai_v2_candidates SET status='rights' WHERE id='held'");
  add('b','openedition',stamp-200,0,0,1);
  add('c','hal-shs',stamp-100,0,0,100);
  run(`let fixtureNow=${when},processed=[],quota=0;Date.now=()=>fixtureNow;
   v2IndexPublished=async()=>true;rrRecoverMarginal=async()=>null;rrBorderlineRecovery=async()=>null;
   v2Quota=async(db,p,day,cap)=>{if(p!=='catalog:doi-resolution'||cap!==72)throw Error('quota changed');if(quota>=${mode==='quota'?1:72})return false;quota++;return true;};
   v434PromoteCatalog=async(db,env,anchors,id)=>{processed.push(id);if(id==='b'){if('${mode}'==='slow')fixtureNow+=9000;return '${mode}'==='success';}return true;};`);
  await run('rrResolveOne(db,env,fixtureNow)');
  const expected=mode==='held'?['b','c']:['b'];
  assert.deepEqual(JSON.parse(run('JSON.stringify(processed)')),expected);
  assert.equal(run('quota'),expected.length);
 }
});

test('unhealthy source recovery is bounded and rights rows remain held',async()=>{
 const {run,sql,env}=setup();
 Object.assign(env,{AI:{},AI_V2_FREE_VERIFIED:'true',AI_COLLECTOR_PROFILE:'production',AI_COLLECTOR_ADAPTIVE:'true',AI_COLLECTOR_HIGH_THROUGHPUT:'true',AI_V2_FIXED_CAPACITY:'true',AI_V2_POLL_LOAD_VERIFIED:'true'});
 sql.exec("INSERT INTO library_source_config VALUES('doaj','active')");
 const stamp=1798000000;
 for(const [id,status,attempts,next,reason] of [['a','metadata',0,0,''],['b','rights',4,0,'OLH 自动访问受限'],['c','metadata',2,stamp+3600,'OLH DOI 未提供可信文章重定向']]){
  sql.prepare("INSERT INTO ai_v2_candidates(id,provider,title,url,abstract,payload,status,changed,attempts,next_attempt,feedback_reason) VALUES(?,'doaj','A','a','a','{}',?,?,?,?,?)").run(id,status,stamp-60,attempts,next,reason);
 }
 run(`let seen=[],claimed=new Set(),caps=[];v2IndexPublished=async()=>true;rrRecoverMarginal=async()=>null;rrBorderlineRecovery=async()=>null;v2Quota=async(db,p,day,cap)=>{caps.push([p,cap]);if(p.startsWith('catalog:health-recovery:')){const key=p+day;if(claimed.has(key))return false;claimed.add(key);}return true;};v434PromoteCatalog=async(db,env,a,id)=>{seen.push(id);return false;};`);
 await run('rrResolveOne(db,env,'+stamp*1000+')');await run('rrResolveOne(db,env,'+stamp*1000+')');
 assert.deepEqual(JSON.parse(run('JSON.stringify(seen)')),['a']);
 assert.deepEqual(JSON.parse(run('JSON.stringify(caps)')).slice(0,3).map(x=>x[1]),[1,18,72]);
 assert.equal(sql.prepare("SELECT status FROM ai_v2_candidates WHERE id='b'").get().status,'rights');
 assert.deepEqual(JSON.parse(await run('rrCatalogHealth(db,'+(stamp+21601)+').then(x=>JSON.stringify(x))')),[]);
});
