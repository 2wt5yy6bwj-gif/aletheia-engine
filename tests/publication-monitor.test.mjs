import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import worker from '../dist/_worker.js';

const base = 'http://localhost';
const now = Math.floor(Date.now()/1000);
const day = new Date((now+28800)*1000).toISOString().slice(0,10);
const ownerToken = 'a'.repeat(64);
const start = Date.parse(day+'T00:00:00+08:00')/1000;
const load = path => readFileSync(new URL('../deploy/pages/'+path,import.meta.url),'utf8');

function binding(sql) {
  const prepare = (query,args=[]) => ({
    first: async () => sql.prepare(query).get(...args) ?? null,
    all: async () => ({results:sql.prepare(query).all(...args)}),
    run: async () => ({meta:{changes:Number(sql.prepare(query).run(...args).changes)}}),
    bind: (...values) => prepare(query,values),
  });
  return {prepare,batch: statements=>Promise.all(statements.map(statement=>statement.all()))};
}

function fixture() {
  const core = new DatabaseSync(':memory:');
  const tasks = new DatabaseSync(':memory:');
  const directory = new URL('../deploy/pages/migrations/',import.meta.url);
  for (const name of readdirSync(directory).filter(name=>name.endsWith('.sql')).sort()) core.exec(load('migrations/'+name));
  tasks.exec('CREATE TABLE articles(id TEXT PRIMARY KEY)');
  tasks.exec(load('task-migrations/001-control.sql'));
  // Apply the queue schema against a shadow article table, as in the task DB cutover.
  tasks.exec(load('migrations/017-legacy-translation.sql').split('-- Shared immutable spend ledger')[0]);
  tasks.exec(load('task-migrations/002-legacy-outbox.sql'));
  core.exec('INSERT INTO app_meta VALUES(1)');
  core.prepare("INSERT INTO sessions VALUES(?,'owner',NULL,unixepoch()+3600)").run(createHash('sha256').update(ownerToken).digest('hex'));
  core.exec(`INSERT INTO library_sources(id,url,evidence,rights,label,author,edition,topic)
    VALUES('source','https://example.org/text','https://example.org/license','CC BY 4.0','Fixture source','Author','First','精神分析')`);
  const itemId = 'f'.repeat(32);
  const item = JSON.stringify({
    title:'<img onerror=alert(1)> 测试出版',summary:'简明摘要',module:'psychoanalysis',body:'中文正文，保留文献正文。'.repeat(40),
    collectionVersion:2,template:'classic',
    acquisition:{provider:'Project Gutenberg',translation:'edited',rightsVerified:true,rightsTerritory:'worldwide',
      sourceSHA256:'1'.repeat(64),original:{body:'An independent full original text. '.repeat(25)}},
  });
  core.prepare(`INSERT INTO library_items(id,source,fingerprint,draft,live,stage,action,changed)
    VALUES(?,'source','fingerprint',?,?,'published','publish',?)`).run(itemId,item,item,start);
  core.prepare("UPDATE library_items SET stage='withdrawn',action='withdraw',live=NULL,revision=2,changed=? WHERE id=?").run(start+1,itemId);
  core.prepare("UPDATE library_items SET stage='published',action='restore',live=draft,revision=3,changed=? WHERE id=?").run(start+2,itemId);

  const articleId = 'eas-wang-liangzhi';
  const doc = JSON.stringify({
    id:articleId,title:'历史作品测试',module:'eastern',sourceInfo:{sourceUrl:'https://example.org/original',sourceRights:'公有领域'},
    sections:[{heading:'原文',body:'Original first.\n\nOriginal second.'}],
    content:{sections:[{heading:'原文',blocks:[{type:'paragraph',text:'Original first.'},{type:'paragraph',text:'Original second.'}]}]},
  });
  core.prepare('INSERT INTO articles VALUES(?,?,?,1)').run(articleId,doc,doc);
  core.prepare('UPDATE articles SET published=NULL,revision=2 WHERE id=?').run(articleId);
  tasks.prepare('INSERT INTO articles VALUES(?)').run(articleId);
  tasks.prepare(`INSERT INTO legacy_translation_jobs(article,source_revision,source_hash,state,cursor,total,progress,pending,attempts,next_attempt,changed,reason)
    VALUES(?,1,?,'queued',0,1,'{"0":"已复核"}','{"translations":{"1":"尚待复核"}}',1,?,?,'HTTP 503')`)
    .run(articleId,createHash('sha256').update(doc).digest('hex'),now+3600,now);
  core.prepare(`INSERT INTO ai_v2_candidates(id,provider,title,url,payload,status,feedback_reason,attempts,next_attempt,changed)
     VALUES('candidate','fixture','队列项目','https://example.org/paper','{}','deferred','HTTP 503',2,?,?)`).run(now+3600,now);
  core.prepare(`INSERT INTO ai_v2_translation_jobs(candidate,state,source_hash,reason,next_attempt,changed)
    VALUES('candidate','deferred','source','HTTP 503',?,?)`).run(now+3600,now);
  core.prepare('INSERT INTO ai_v2_spend VALUES(?,?,?,?,?,?)').run('doc:core:example',''+day.slice(0,7),'PRODUCTION_ONLY',100000,80000,now);
  core.prepare('INSERT INTO ai_v2_spend VALUES(?,?,?,?,?,?)').run('doc:preview:example',''+day.slice(0,7),'PREVIEW_ONLY',50000,null,now);
  const env = {ENV:'local',DB:binding(core),TASK_DB:binding(tasks),AI_TASK_CONTROL_DB:'true',AI_TASK_LEGACY_DB:'true'};
  const request = (path, overrides={}, cookie='aletheia_owner='+ownerToken) =>
    worker.fetch(new Request(base+path,{headers:{Cookie:cookie}}),{...env,...overrides});
  return {core,tasks,request};
}

test('owner monitor reads D1 publication history, verified fragments, split tasks and isolated costs',async t=>{
  const {core,tasks,request}=fixture();
  t.after(()=>{core.close();tasks.close();});
  const route='/api/studio/library/publication-monitor?day='+day;
  assert.equal((await request(route,{},'')).status,403);
  const response=await request(route+'&module=psychoanalysis&rights=recorded&translation=translated');
  assert.equal(response.status,200);
  assert.match(response.headers.get('Cache-Control'),/private, no-store/);
  const {html,partial}=await response.json();
  assert.equal(partial,false);
  assert.match(html,/全部栏目|精神分析 · 1 篇/);
  assert.match(html,/&lt;img onerror=alert\(1\)&gt; 测试出版/);
  assert.doesNotMatch(html,/<img onerror/);
  assert.match(html,/已复核 1 \/ 2 分片（50.0%）/);
  assert.match(html,/已撤回.*历史记录未保存撤回原因/);
  assert.match(html,/HTTP 503/);
  assert.match(html,/class="monitor-health-grid"/);
  assert.match(html,/暂缓候选<\/span><strong>1<\/strong>/);
  assert.match(html,/暂缓翻译<\/span><strong>1<\/strong>/);
  assert.match(html,/queueStage=translation(?:&amp;|&)queueState=deferred/);
  assert.match(html,/class="monitor-health-grid monitor-budget-grid"/);
  assert.match(html,/data-action="ops-retry"/);
  assert.match(html,/PRODUCTION_ONLY/);
  assert.doesNotMatch(html,/PREVIEW_ONLY/);
  const finished = (await (await request(route+'&translation=translated')).json()).html;
  assert.match(finished,new RegExp('/library\\?article=collection-'+'f'.repeat(32)));
  const preview=(await (await request(route,{AI_COLLECTOR_PROFILE:'preview'})).json()).html;
  assert.match(preview,/PREVIEW_ONLY/);
  assert.doesNotMatch(preview,/PRODUCTION_ONLY/);
  const shared=(await (await request(route,{AI_SHARED_BUDGET:'true',AI_COLLECTOR_PROFILE:'preview'})).json()).html;
  assert.match(shared,/共享预算保护/);
  assert.doesNotMatch(shared,/PREVIEW_ONLY|PRODUCTION_ONLY/);
  // Pages intentionally keeps paid execution disabled. The monitor must
  // report the collector's authorization, not the Pages environment.
  assert.match(html,/采集器翻译时段状态待核实/);
  core.prepare('INSERT OR REPLACE INTO ai_ops_collector_status(id,observed,config) VALUES(1,?,?)').run(now,JSON.stringify({allowPeak:true,paid:true,providers:{}}));
  const fullDay=(await (await request(route,{AI_V2_ALLOW_PEAK:'false'})).json()).html;
  assert.match(fullDay,/翻译时段：全天允许（无需等待错峰）/);
  assert.doesNotMatch(fullDay,/当前处于模型翻译错峰窗口之外|尚未进入执行窗口/);
  core.prepare('UPDATE ai_ops_collector_status SET observed=?').run(now-7201);
  const stale=(await (await request(route,{AI_V2_ALLOW_PEAK:'true'})).json()).html;
  assert.match(stale,/采集器翻译时段状态待核实/);
  assert.doesNotMatch(stale,/翻译时段：全天允许/);
  core.prepare('UPDATE ai_ops_collector_status SET observed=?,config=?').run(now,JSON.stringify({paid:true,providers:{}}));
  const old=(await (await request(route)).json()).html;
  assert.match(old,/等待新版运行报告/);
  const firstRevision=core.prepare('SELECT min(revision) n FROM library_history').get().n;
  assert.equal(firstRevision,1);
  assert.equal(tasks.prepare('SELECT cursor FROM legacy_translation_jobs').get().cursor,0);
});

test('live and cached views use distinct sections, preserve real zeros and surface schema errors',async t=>{
  const {core,tasks,request} = fixture();
  t.after(()=>{core.close();tasks.close();});
  const base = '/api/studio/library/publication-monitor?section=';
  const live = await (await request(base+'live&queueStage=translation&queueState=queued')).json();
  assert.equal(live.partial,false);
  assert.ok(Number.isFinite(Date.parse(live.generatedAt)));
  assert.equal(live.environment,'正式');
  assert.match(live.html,/<meter/);
  assert.match(live.html,/最近失败/);
  assert.doesNotMatch(live.html,/data-monitor-key="translation-candidate"|近七日首次出版量|PRODUCTION_ONLY/);
  const stats = await (await request(base+'stats')).json();
  assert.doesNotMatch(live.html,/DeepSeek 自主研究|真实采集漏斗/);
  assert.match(stats.html,/DeepSeek 自主研究/);
  assert.match(stats.html,/真实采集漏斗/);
  assert.match(stats.html,/近七日首次出版量/);
  assert.match(stats.html,/PRODUCTION_ONLY/);
  assert.doesNotMatch(stats.html,/data-monitor-key="translation-candidate"/);
  core.exec('DROP TABLE ai_ops_providers');
  const failure = await (await request(base+'live')).json();
  assert.equal(failure.partial,true);
  assert.match(failure.html,/AI 状态与成本<\/h3><p role="alert">数据暂不可用/);
  assert.doesNotMatch(failure.html,/成功 0 · 失败 0/);
});

test('owner task detail returns scoped ledger rows and never reads the other scope',async t=>{
  const {core,tasks,request} = fixture();
  t.after(()=>{core.close();tasks.close();});
  const route = '/api/studio/library/publication-task?id=candidate';
  const insert = core.prepare('INSERT INTO ai_v2_spend VALUES(?,?,?,?,?,?)');
  insert.run('doc:core:candidate:direct:hash:suffix',day.slice(0,7),'TASK_COST',10000,8000,now);
  insert.run('doc:preview:candidate:direct:hash:suffix',day.slice(0,7),'OTHER_TASK_COST',10000,null,now);
  core.prepare('INSERT INTO ai_v2_review_steps VALUES(?,?,?,?,?,?)').run('candidate','source','guard','b'.repeat(64),'{}',now);
  assert.equal((await request(route,{},'')).status,403);
  assert.equal((await request(route+'-unknown')).status,404);
  const {html} = await (await request(route)).json();
  assert.match(html,/TASK_COST|source \/ guard/);
  assert.doesNotMatch(html,/OTHER_TASK_COST/);
  const shared = await (await request(route,{AI_COLLECTOR_PROFILE:'preview',AI_LEGACY_SHARED_BUDGET:'true'})).json();
  assert.match(shared.html,/共享账本在此环境隐藏/);
  assert.doesNotMatch(shared.html,/TASK_COST/);
});

test('content search projects only metadata and batch writes preserve authorization and revision guards',async t=>{
  const {core,tasks,request} = fixture();
  t.after(()=>{core.close();tasks.close();});
  const base = '/api/studio/library/';
  const post = (payload,{cookie='aletheia_owner='+ownerToken,origin='http://localhost'}={})=>worker.fetch(new Request('http://localhost'+base+'content-batch',{
    method:'POST',headers:{Cookie:cookie,Origin:origin,'Content-Type':'application/json'},body:JSON.stringify(payload),
  }),{ENV:'local',DB:binding(core),AI_COLLECTOR_PROFILE:'preview'});
  const id = 'f'.repeat(32);
  assert.equal((await request(base+'content',{},'')).status,403);
  const data = await (await request(base+'content?q=Author&module=psychoanalysis')).json();
  assert.equal(data.items[0].id,id);
  assert.equal(data.items[0].revision,3);
  assert.equal(data.items[0].original,1);
  assert.equal(data.items[0].translation,1);
  assert.equal(Object.hasOwn(data.items[0],'draft'),false);
  assert.equal((await (await request(base+'content?health=layout')).json()).items.length,1);
  assert.equal((await (await request(base+'content?q=DOES_NOT_EXIST')).json()).items.length,0);
  assert.equal((await (await request(base+'content?kind=editorial&q=历史作品测试')).json()).items[0].id,'eas-wang-liangzhi');
  const batch = {operation:'withdraw',entries:[id+':3','1'.repeat(32)+':1']};
  assert.equal((await post(batch,{cookie:''})).status,403);
  assert.equal((await post(batch,{origin:'https://unrelated.example'})).status,403);
  assert.equal((await post({...batch,entries:[id+':3',id+':3']})).status,400);
  assert.deepEqual((await (await post(batch)).json()).items.map(item=>item.ok),[true,false]);
  assert.equal((await (await post(batch)).json()).items[0].ok,false);
  const archived = await (await post({operation:'archive',entries:[id+':4']})).json();
  assert.equal(archived.items[0].ok,true);
  assert.equal(core.prepare('SELECT stage FROM library_items WHERE id=?').get(id).stage,'archived');
  assert.equal((await request('/studio/library/'+id+'?view=preview&version=3',{},'')).status,403);
  const historical = await request('/studio/library/'+id+'?view=preview&version=3');
  assert.equal(historical.status,200);
  assert.match(historical.headers.get('Cache-Control'),/private, no-store/);
  assert.match(await historical.text(),/第 3 版/);
});

test('owner overview displays measured data and marks unavailable sections',async t=>{
  const {core,tasks,request}=fixture();
  t.after(()=>{core.close();tasks.close();});
  assert.equal((await request('/api/studio/overview',{},'')).status,403);
  const report=await (await request('/api/studio/overview')).json();
  assert.equal(report.environment,'正式');
  assert.equal(report.partial,false);
  assert.match(report.html,/暂缓翻译/);
  assert.match(report.html,/采集器报告已过期或尚未上报/);
  assert.match(report.html,/近七日首次出版量/);
  core.exec('DROP TABLE ai_ops_providers');
  const failure=await (await request('/api/studio/overview')).json();
  assert.equal(failure.partial,true);
  assert.match(failure.html,/运行状态暂不可用/);
});

test('owner workspace combines writing and library panels under one navigation',async t=>{
  const {core,tasks,request}=fixture();
  t.after(()=>{core.close();tasks.close();});
  const guest=await request('/studio',{},'');
  assert.equal(guest.status,403);
  assert.doesNotMatch(await guest.text(),/data-unified/);
  for (const path of ['/studio','/studio/library']) {
    const response=await request(path);
    assert.equal(response.status,200);
    assert.match(response.headers.get('cache-control'),/private, no-store/);
    const html=await response.text();
    for (const id of ['admin-overview','admin-writing','admin-access','admin-monitor','admin-items','admin-ai']) {
      assert.equal(html.split('id="'+id+'"').length,2,id);
    }
    assert.match(html,/data-unified/);
    assert.match(html,/<details id="owner-ai" open><summary>AI 功能开关/);
    assert.ok(html.indexOf('id="owner-ai"')<html.indexOf('class="admin-grid"'));
    assert.equal(html.match(/data-action="ops-ai-enable"/g).length,7);
    assert.match(html,/library-studio\.js/);
    assert.match(html,/studio\.js/);
  }
});

test('V6 owner diagnostics distinguish retry, access, missing data and provider balance',async t=>{
  const {core,tasks,request}=fixture();t.after(()=>{core.close();tasks.close();});
  const route='/api/studio/library/diagnostics';
  assert.equal((await request(route,{},'')).status,403);
  const response=await request(route);assert.equal(response.status,200);
  assert.match(response.headers.get('cache-control'),/private, no-store/);
  const data=await response.json();assert.ok(data.issues.some(i=>i.stage==='翻译与出版交接'&&i.state==='等待恢复'&&i.evidence==='HTTP 503'));
  assert.ok(data.issues.some(i=>i.stage==='基础设施'));
  core.exec('DROP TABLE ai_ops_providers');
  const partial=await (await request(route)).json();assert.equal(partial.partial,true);
  assert.ok(partial.issues.some(i=>i.state==='数据不可用'));
  const balance='/api/studio/library/deepseek-balance';
  assert.equal((await request(balance,{},'')).status,403);
  assert.equal((await (await request(balance)).json()).configured,false);
  const original=globalThis.fetch;
  try{globalThis.fetch=async (url,options)=>{assert.equal(url,'https://api.deepseek.com/user/balance');assert.equal(options.method,'GET');return Response.json({is_available:true,balance_infos:[{currency:'CNY',total_balance:'12.50',granted_balance:'0.50',topped_up_balance:'12.00'}]});};
    const result=await (await request(balance,{DEEPSEEK_BALANCE_API_KEY:'fixture-only'})).json();
    assert.equal(result.available,true);assert.equal(result.balances[0].total,'12.50');assert.doesNotMatch(JSON.stringify(result),/fixture-only/);
  }finally{globalThis.fetch=original;}
});
test('V6 owner modules require authorization and expose real isolated panel HTML',async t=>{
 const {core,tasks,request}=fixture();t.after(()=>{core.close();tasks.close();});
 const guest=await request('/studio',{},'');assert.equal(guest.status,403);assert.match(await guest.text(),/禁止访问/);
 const url='/studio/library?consolePanel=';
 assert.equal((await request(url+'admin-items',{},'')).status,403);
 assert.equal((await request(url+'bad')).status,400);
 for(const id of ['admin-items','admin-library-overview','admin-ai','admin-publication','admin-acquisition','admin-sources']){
   const response=await request(url+id);assert.equal(response.status,200,id);
   const data=await response.json();assert.equal(data.panel,id);assert.match(data.html,new RegExp('^<section id="'+id+'"'));
   if(id==='admin-ai')assert.match(data.html,/data-balance-refresh/);
 }
});

test('daily batch attribution combines actual and reserved, excluding preview and similar IDs',async t=>{
 const {core,tasks,request}=fixture();
 t.after(()=>{core.close();tasks.close()});
 const item='f'.repeat(32);
 core.prepare("INSERT INTO publication_auto_history(item,source,fingerprint,published_at) VALUES(?,'source','fingerprint',?)").run(item,start);
 core.prepare("UPDATE ai_v2_translation_jobs SET item=? WHERE candidate='candidate'").run(item);
 const insert=core.prepare('INSERT INTO ai_v2_spend VALUES(?,?,?,?,?,?)');
 for(const [id,actual] of [['core:candidate:a',8000],['core:candidate:b',null],['preview:candidate:a',5000],['core:candidate2:a',5000]])
  insert.run('doc:'+id,day.slice(0,7),'model',10000,actual,now);
 const stats=await (await request('/api/studio/library/publication-monitor?section=stats')).json();
 assert.match(stats.html,/单篇成本 ¥0\.0180/);
});

test('owner can toggle from live monitor and stale updates are rejected',async t=>{
 const {core,tasks,request}=fixture();
 t.after(()=>{core.close();tasks.close()});
 const post=(action,revision,cookie='aletheia_owner='+ownerToken)=>worker.fetch(new Request(base+'/api/studio/library/ops-ai-'+action,{method:'POST',headers:{Origin:base,Cookie:cookie,'Content-Type':'application/json'},body:JSON.stringify({id:'active-discovery',revision})}),{ENV:'local',DB:binding(core),TASK_DB:binding(tasks),AI_COLLECTOR_PROFILE:'production'});
 assert.equal((await post('enable',0,'')).status,403);
 assert.equal((await post('enable',0)).status,200);
 assert.equal((await post('disable',0)).status,409);
 const live=await (await request('/api/studio/library/publication-monitor?section=live')).json();
 const match=live.html.match(/data-action="ops-ai-disable" data-id="active-discovery" data-revision="(\d+)"/);
 assert.ok(match);
 assert.equal((await post('disable',Number(match[1]))).status,200);
});
