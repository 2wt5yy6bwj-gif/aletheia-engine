import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import {webcrypto} from 'node:crypto';
const read=p=>readFileSync(new URL('../deploy/pages/'+p,import.meta.url),'utf8');
function setup(){
 const sql=new DatabaseSync(':memory:');
 sql.exec(read('migrations/025-dual-discovery.sql'));
 const db={first:async(q,...a)=>sql.prepare(q).get(...a),all:async(q,...a)=>sql.prepare(q).all(...a),run:async(q,...a)=>({meta:{changes:sql.prepare(q).run(...a).changes}})};
 const c=vm.createContext({db,crypto:webcrypto,URL,URLSearchParams,Date,AbortSignal,Response,console,cleanLibraryText:s=>s});
 vm.runInContext(read('discovery.js'),c);
 return {sql,c,run:s=>vm.runInContext(s,c)};
}
test('twelve odd-hour discovery slots split equally over a day',()=>{
 const {run}=setup();
 const tracks=Array.from({length:12},(_,i)=>run('rrDualTrack('+Date.UTC(2026,11,14,2*i+1)+')'));
 assert.equal(tracks.filter(t=>t==='active').length,6);
 assert.equal(tracks.filter(t=>t==='fixed').length,6);
});
test('search hints deduplicate DOI and reject unrelated URLs',()=>{
 const {run}=setup();
 const rows=run("rrActiveDOIs([{url:'https://doi.org/10.1234/abc',title:'a'},{url:'https://doi.org/10.1234/ABC',title:'b'},{url:'https://example.com/no-doi'}])");
 assert.equal(rows.length,1);assert.equal(rows[0].doi,'10.1234/abc');
});
test('repeated cross-track DOI records remain independently countable',async()=>{
 const {run,sql}=setup();
 await run("rrDiscoveryTouch(db,'active','10.1234/ABC',100)");
 await run("rrDiscoveryTouch(db,'fixed','10.1234/abc',101)");
 await run("rrDiscoveryTouch(db,'active','10.1234/abc',102)");
 assert.equal(sql.prepare('select count(*) n from ai_v2_discovery_touches').get().n,2);
 assert.equal(sql.prepare("select hits from ai_v2_discovery_touches where track='active'").get().hits,2);
});
test('search reserves before network, rejects bad input and zero-settles empty results',async()=>{
 const {c,run}=setup();let reserve=0,calls=0,actual;
 Object.assign(c,{env:{DEEPSEEK_API_KEY:'fixture'},v2PaidEnabled:()=>true,v2ExecutionWindow:()=>true,v2MonthBoundary:()=>false,v2Reserve:async(...a)=>{reserve=a[3];return true;},budgetDB:()=>({run:async(q,n)=>{actual=n;}}),fetch:async(u,o)=>{calls++;assert.equal(reserve,6375);assert.equal(o.redirect,'manual');return Response.json({results:[]});}});
 await assert.rejects(run("rrActiveSearch(db,env,' '.repeat(129),Date.now())"),/参数异常/);
 assert.equal(calls,0);
 await run("rrActiveSearch(db,env,'philosophy lang:en',Date.now())");assert.equal(calls,1);assert.equal(actual,0);
 c.v2Reserve=async()=>false;
 await assert.rejects(run("rrActiveSearch(db,env,'philosophy',Date.now())"),/预算已锁定/);assert.equal(calls,1);
});
test('inactive discovery cannot make paid requests',async()=>{
 const {c,run}=setup();c.env={};c.db.first=async()=>({ok:1});c.v2PaidEnabled=()=>{throw Error('should not check');};
 const report=await run('rrActiveCollect(db,env,Date.now())');assert.equal(report.polled,0);
});


test('adaptive query accepts ordinary search terms and rejects injected filters',()=>{
 const {run}=setup();
 assert.equal(run("rrActiveQueryValid('Lacan desire open access philosophical analysis DOI')"),true);
 assert.equal(run("rrActiveQueryValid('site:example.com fake scholarly articles')"),false);
 assert.equal(run("rrActiveQueryValid('a'.repeat(129))"),false);
});
test('active theme rotates all deficits across days and respects changing eligibility',async()=>{
 const {run,c,sql}=setup();c.coverageTarget=20;
 const now=Date.UTC(2026,11,23),counts=run('Object.fromEntries(Object.keys(rrCoverageTerms).map((k,i)=>[k,i]))');
 const rounds=Array.from({length:12},(_,i)=>run('rrActiveTheme('+JSON.stringify(counts)+','+now+','+(i+1)+')'));
 assert.equal(new Set(rounds.slice(0,6)).size,6);
 assert.deepEqual(rounds.slice(0,6),rounds.slice(6));
 sql.exec(read('migrations/027-research-memory.sql'));
 const selected=[];
 for(let i=0;i<6;i++){
  const today=now+i*86400000,candidate=await run('rrActiveRecentThemes(db,'+today+').then(r=>rrActiveTheme('+JSON.stringify(counts)+','+today+',1,r))');
  selected.push(candidate);
  sql.prepare("INSERT INTO ai_v2_research_runs VALUES(?,?,?, ?,1,0,3,0,0)").run('run'+i,candidate,'q',today/1000);
 }
 assert.equal(new Set(selected).size,6);
 const keys=Object.keys(counts),single=Object.fromEntries(keys.map(k=>[k,k===keys[0]?0:100000]));
 assert.equal(run('rrActiveTheme('+JSON.stringify(single)+','+now+',12,[{module:'+JSON.stringify(keys[0])+',observed:10}])'),keys[0]);
});
test('adaptive planning uses aggregated outcomes and falls back for invalid model query',async()=>{
 const {c,run}=setup();c.env={AI_V2_ACTIVE_ADAPTIVE:'true'};c.db.all=async()=>[{reason:'全文许可不足',n:3}];
 c.v2PaidJSON=async(db,env,model,prompt,data)=>{assert.equal(data.history[0].n,3);return {query:'Lacan desire philosophical argument open access DOI'};};
 assert.equal(await run("rrActivePlan(db,env,'psychoanalysis','Lacanian',Date.now())"),'Lacan desire philosophical argument open access DOI');
 c.v2PaidJSON=async()=>({query:'site:example.com'});
 assert.match(await run("rrActivePlan(db,env,'psychoanalysis','Lacanian',Date.now())"),/^Lacanian scholarly/);
});


test('research decisions reject unknown page IDs, repeat queries and exhausted tools',()=>{
 const {run}=setup();
 assert.equal(run("rrResearchDecision({action:'fetch',id:99},[],new Set(),{searches:1,fetches:0}).action"),'stop');
 assert.equal(run("rrResearchDecision({action:'search',query:'Lacan philosophical argument'},[],new Set(['lacan philosophical argument']),{searches:1,fetches:0}).action"),'stop');
 assert.equal(run("rrResearchDecision({action:'search',query:'Lacan  philosophical argument'},[],new Set(['lacan philosophical argument']),{searches:1,fetches:0}).action"),'stop');
 assert.equal(run("rrResearchDecision({action:'search',query:'Lacan philosophical argument'},[],new Set(),{searches:2,fetches:0}).action"),'stop');
 assert.equal(run("rrResearchURL('https://127.0.0.1/private')"),null);
 assert.equal(run("rrResearchURL('https://user:secret@example.org/a')"),null);
});
test('model autonomously reads a result, searches again and returns deduplicated evidence',async()=>{
 const {c,run}=setup();const searches=[],reads=[];
 c.env={};c.rrActiveSearch=async(db,env,q)=>{searches.push(q);return [{url:'https://example.org/paper',title:'Paper',summary:'A philosophical argument',authority:3}]};
 c.rrActiveFetch=async(db,env,url)=>{reads.push(url);return {url,title:'Paper',summary:'DOI 10.1234/abc'};};
 const actions=[{action:'fetch',id:0},{action:'search',query:'Lacan philosophical argument DOI'},{action:'stop'}];
 c.v2PaidJSON=async()=>actions.shift();
 const result=await run("rrActiveResearch(db,env,'Lacan open access philosophy','Lacan',Date.now())");
 assert.equal(searches.length,2);assert.equal(reads.length,1);assert.equal(result.hints[0].doi,'10.1234/abc');
});
test('fetch is budget gated and returns transient bounded content',async()=>{
 const {c,run}=setup();let actual,calls=0;
 Object.assign(c,{env:{DEEPSEEK_API_KEY:'fixture'},v2PaidEnabled:()=>true,v2ExecutionWindow:()=>true,v2MonthBoundary:()=>false,v2Reserve:async()=>true,budgetDB:()=>({run:async(q,n)=>{actual=n;}}),fetch:async(u,o)=>{calls++;assert.equal(u,'https://api.deepseek.com/v1/tools/fetch');assert.equal(JSON.parse(o.body).url,'https://example.org/paper');return Response.json({title:'Paper',content:'x'.repeat(7000)});}});
 const result=await run("rrActiveFetch(db,env,'https://example.org/paper')");assert.equal(result.summary.length,6000);assert.equal(actual,6375);
 c.v2Reserve=async()=>false;
 await assert.rejects(run("rrActiveFetch(db,env,'https://example.org/paper')"),/预算已锁定/);assert.equal(calls,1);
});


test('research source observations and DOI outcomes remain separate and deduplicated',async()=>{
 const {sql,run}=setup();
 sql.exec(read('migrations/026-research-sources.sql'));
 await run("rrResearchSource(db,'https://journal.example.org/a',100,'found')");
 await run("rrResearchSource(db,'https://journal.example.org/b',101,'read')");
 await run("rrResearchOutcome(db,'journal.example.org','10.1234/abc',102,'resolved')");
 await run("rrResearchOutcome(db,'journal.example.org','10.1234/abc',103,'resolved')");
 assert.equal(sql.prepare('select found from ai_v2_research_sources').get().found,1);
 assert.equal(sql.prepare('select reads from ai_v2_research_sources').get().reads,1);
 assert.equal(sql.prepare('select count(*) n from ai_v2_research_outcomes').get().n,1);
 assert.equal(sql.prepare("select observed from ai_v2_research_outcomes where outcome='resolved'").get().observed,102);
 await run("rrResearchOutcome(db,'journal.example.org','10.1234/x',100,'unresolved')");
 await run("rrResearchOutcome(db,'journal.example.org','10.1234/x',100+604801,'unresolved')");
 assert.equal(sql.prepare("select observed from ai_v2_research_outcomes where outcome='unresolved'").get().observed,604901);
});
test('version resolver falls back to independently matched publisher text',async()=>{
 const {c,run}=setup();
 c.env={AI_V2_ACTIVE_VERSIONS:'true'};
 c.v434ResolvePMC=async()=>({pmcid:'PMC123',doi:'10.1234/abc'});
 c.v2PublisherEnabled=(env,p)=>p==='mdpi';
 c.curationPublisherSource=(p,d)=>p==='mdpi'?{key:'mdpi:'+d,url:'https://example.org/paper'}:null;
 c.curationDownload=async()=>JSON.stringify({message:{DOI:'10.1234/abc',title:['Independent scholarly title']}});
 c.curationFullText=async work=>work.publisher?{sourceTitle:work.title,sourceAbstract:'Abstract',sourceAuthor:'Author',fidelity:{requiresReview:false}}:{reason:'unavailable'};
 const result=await run("rrResolveActiveVersion(db,env,'10.1234/abc')");
 assert.equal(result.provider,'mdpi');assert.equal(result.work.publisherVerified,true);
 c.curationDownload=async()=>JSON.stringify({message:{DOI:'10.1234/wrong',title:['Independent scholarly title']}});
 assert.equal(await run("rrResolveActiveVersion(db,env,'10.1234/abc')"),null);
});


test('research memory preserves outcomes across runs and retrieves useful sources',async()=>{
 const {sql,run}=setup();
 sql.exec(read('migrations/026-research-sources.sql'));
 sql.exec(read('migrations/027-research-memory.sql'));
 sql.exec('CREATE TABLE ai_v2_candidates(payload TEXT); CREATE TABLE curation_seen(doi TEXT,status TEXT);');
 await run("rrResearchSave(db,'run1','psychoanalysis','Lacan desire philosophy DOI',1000000,{counts:{searches:2,fetches:1}},{selected:5,registered:2,failed:0})");
 for(const doi of ['10.1234/a','10.1234/b','10.1234/c']){
  await run("rrResearchOutcome(db,'journal.example.org','"+doi+"',1000,'resolved')");
 }
 await run("rrResearchOutcome(db,'journal.example.org','10.1234/a',1000,'registered')");
 for(const doi of ['10.1234/d','10.1234/e','10.1234/f'])
  await run("rrResearchOutcome(db,'metadata-only.example.org','"+doi+"',1000,'unresolved')");
 const mem=await run("rrResearchMemory(db,'psychoanalysis',1001000)");
 assert.equal(mem.recent.length,1);assert.equal(mem.recent[0].registered,2);
 assert.equal(mem.sources[0].host,'journal.example.org');assert.equal(mem.sources[0].attempted,3);assert.equal(mem.sources[0].registered,1);assert.equal(mem.sources[0].resolved,3);
});
test('citation memory deduplicates, excludes parent DOI and already registered references',async()=>{
 const {sql,run}=setup();
 sql.exec(read('migrations/026-research-sources.sql'));
 sql.exec(read('migrations/027-research-memory.sql'));
 sql.exec('CREATE TABLE ai_v2_candidates(payload TEXT); CREATE TABLE curation_seen(doi TEXT,status TEXT);');
 await run("rrResearchCitations(db,'psychoanalysis','10.1234/parent',{appendix:[{kind:'reference',text:'10.1234/parent 10.1234/refa 10.1234/refb'},{kind:'reference',text:'10.1234/refa'},{kind:'paragraph',text:'10.1234/ignored'}]},1000000)");
 assert.equal(sql.prepare('SELECT count(*) n FROM ai_v2_research_citations').get().n,2);
 sql.prepare('INSERT INTO ai_v2_candidates VALUES(?)').run(JSON.stringify({doi:'10.1234/refa'}));
 const mem=await run("rrResearchMemory(db,'psychoanalysis',1001000)");
 assert.equal(mem.references.length,1);assert.equal(mem.references[0].doi,'10.1234/refb');
});


test('actual catalog lanes alternate evenly across two days',()=>{const {run}=setup();const tracks=[];for(let d=14;d<=15;d++)for(let h=0;h<24;h++){const now=Date.UTC(2026,11,d,h);if(run(`rrLane(${now},false,true)`)==='catalog')tracks.push(run(`rrCatalogTrack(${now})`));}assert.equal(tracks.length,22);assert.equal(tracks.filter(x=>x==='active').length,11);assert.equal(tracks.filter(x=>x==='fixed').length,11);});
for(const tool of ['rrActiveSearch','rrActiveFetch'])test(tool+' settles HTTP failures and retains uncertain charges',async()=>{
 const {c,run}=setup(),settled=[];
 Object.assign(c,{env:{},v2PaidEnabled:()=>true,v2ExecutionWindow:()=>true,v2MonthBoundary:()=>false,v2Reserve:async()=>true,budgetDB:()=>({run:async(q,n)=>settled.push(n)})});
 const call=()=>run(tool+"(db,env,'https://example.org/paper',Date.now())");
 for(const status of [400,503,302,0]){
  c.fetch=async()=>status?new Response(null,{status}):{type:'opaqueredirect',status};
  await assert.rejects(call(),status>=400?/HTTP/:/重定向/);
 }
 c.fetch=async()=>{throw Error('interrupted')};
 await assert.rejects(call(),/interrupted/);
 c.fetch=async()=>Response.json({});
 await assert.rejects(call(),/保留预算/);
 assert.deepEqual(settled,[0,0]);
});
test('verified PMC short-circuits publisher lookup',async()=>{
 const {c,run}=setup();let extra=0;
 Object.assign(c,{v434ResolvePMC:async()=>({pmcid:'PMC123'}),curationFullText:async()=>({fidelity:{requiresReview:false}}),v2PublisherEnabled:()=>{extra++;return true},curationDownload:async()=>{extra++}});
 assert.equal((await run("rrResolveActiveVersion(db,{AI_V2_ACTIVE_VERSIONS:'true'},'10.1234/abc')")).provider,'europe-pmc');
 assert.equal(extra,0);
});
function batch(){
 const {c,run}=setup(),seen=[],saved=[],ids=['10.1234/a','10.1234/b','10.1234/c'];
 let clock=0;
 Object.assign(c,{Date:class extends Date{static now(){return clock}},env:{AI_V2_ACTIVE_DISCOVERY:'true',AI_V2_ACTIVE_RESEARCH:'true',AI_V2_ACTIVE_MEMORY:'true'},
 db:{all:async()=>[],first:async q=>q.includes('sqlite_schema'),run:async(q,id)=>{saved.push(id);return {meta:{changes:1}}}},taskControl:db=>db,
 v2PaidEnabled:()=>true,v2ExecutionWindow:()=>true,v2Quota:async()=>true,v2Day:()=>'',libraryCoverageVisible:async()=>({}),rrCoverageOrder:()=>[],rrActivePlan:async()=>'query',
 rrActiveResearch:async()=>({hints:ids.map(doi=>({doi,host:'example.org'}))}),rrDiscoveryTouch:async()=>{},v2PaidJSON:async()=>({selected:ids.map(id=>id.toUpperCase())}),
 rrResolveActiveVersion:async(db,env,id)=>{seen.push(id);if(id===ids[1])throw Error('network');return {id,work:{},full:{}}},
 rrActivePreflight:async()=>({}),rrResearchOutcome:async()=>{},rrResearchCitations:async()=>{},rrResearchSave:async()=>{throw Error('memory')},rrPollMetric:async()=>{},v2Text:String});
 return {c,seen,saved,ids,expire:()=>{clock=120001},collect:()=>run('rrActiveCollect(db,env,0)')};
}
test('uppercase selection, isolated DOI and memory failures preserve successful inserts',async()=>{
 const {seen,saved,ids,collect}=batch(),report=await collect();
 assert.deepEqual(seen,ids);assert.deepEqual(saved,[ids[0],ids[2]]);
 assert.equal(report.registered,2);assert.equal(report.failed,0);
});
test('deadline stops downstream work and retains completed registration',async()=>{
 const {c,seen,expire,collect}=batch();c.rrResearchCitations=async()=>expire();
 assert.equal((await collect()).registered,1);assert.equal(seen.length,1);
});
test('normalized duplicates collapse and rejected work earns no registration',async()=>{
 const {c,ids,seen,collect}=batch();
 c.v2PaidJSON=async()=>({selected:[ids[0],ids[0].toUpperCase()]});
 c.rrResolveActiveVersion=async()=>{seen.push(1);return {work:{publisher:'mdpi'}}};
 c.env.AI={};c.env.AI_V2_FREE_VERIFIED='true';c.v2IndexPublished=async()=>true;c.v2Anchors=async()=>[];c.v2Semantic=async()=>({pass:false});
 assert.equal((await collect()).registered,0);assert.equal(seen.length,1);
});
test('legacy merit scores cannot influence either queue ordering',()=>{
 const sql=new DatabaseSync(':memory:'),now=86400*10+300;
 sql.exec('CREATE TABLE q(id TEXT,changed INTEGER,payload TEXT,attempts INTEGER)');
 for(const [id,age,priority] of [['low',600,10],['high',60,90],['old',86400,5],['older',90000,1]]){
  sql.prepare('INSERT INTO q VALUES(?,?,?,0)').run(id,now-age,JSON.stringify({activeEditorial:{academic:{priority}}}));
 }
 const resolve=read('discovery.js').split('\n').find(x=>x.includes('const select=(provider,exclude='));
 const order=resolve.split('ORDER BY ')[1].split(' LIMIT 1')[0];
 assert.deepEqual(sql.prepare('SELECT id FROM q c ORDER BY '+order).all().map(x=>x.id),['older','old','low','high']);
 assert.ok(!read('curation.js').includes('$.activeEditorial.academic.priority'));
 assert.ok(!read('discovery.js').includes('$.activeEditorial.academic.priority'));
 const line=read('curation.js').split('\n').find(x=>x.includes("const token=crypto.randomUUID();const row=await db.first"));
 assert.match(line,/ORDER BY changed,id LIMIT 1/);
 sql.close();
});
test('touch every DOI before filtering, skip selection on all-known poll',async()=>{
 const {c,ids,collect}=batch(),sql=new DatabaseSync(':memory:'),touches=[],metrics=[],selected=[];
 sql.exec(read('migrations/026-research-sources.sql'));
 sql.exec(read('migrations/027-research-memory.sql'));
 sql.exec("CREATE TABLE curation_seen(doi,status);CREATE TABLE ai_v2_candidates(payload);INSERT INTO curation_seen VALUES('10.1234/A','ready'),('10.1234/c','pending')");
 const add=id=>sql.prepare('INSERT INTO ai_v2_candidates VALUES(?)').run(JSON.stringify({doi:id}));
 add(ids[1]);
 c.db.all=async(q,...args)=>sql.prepare(q).all(...args);
 c.rrDiscoveryTouch=async(db,track,id)=>touches.push([track,id]);
 c.v2PaidJSON=async(db,env,model,prompt,data)=>{selected.push(...data.hints.map(h=>h.doi));return {selected:[]}};
 c.rrPollMetric=async(...args)=>metrics.push(args.slice(-3));
 await collect();add(ids[2]);await collect();
 assert.deepEqual(touches,[...ids,...ids].map(id=>['active',id]));
 assert.deepEqual(selected,[ids[2]]);
 assert.deepEqual(metrics,[[3,0,true],[3,0,true]]);
 sql.close();
});
test('a recent unresolved DOI is not paid-selected again, but stale outcomes may retry',async()=>{
 const {c,ids,collect}=batch(),seen=[];
 c.db.all=async q=>q.includes("outcome='unresolved'")?[{doi:ids[0]}]:[];
 c.v2PaidJSON=async(db,env,model,prompt,data)=>{seen.push(...data.hints.map(h=>h.doi));return {selected:[]};};
 const held=await collect();assert.deepEqual(seen,ids.slice(1));assert.equal(held.cooling,1);
 c.db.all=async()=>[];seen.length=0;
 const later=await collect();assert.deepEqual(seen,ids);assert.equal(later.cooling,0);
});
test('semantic rejection bypasses paid preflight for PMC and publisher',async()=>{
 for(const publisher of [undefined,'mdpi']){
  const {c,ids,collect}=batch(),outcomes=[];let paid=0;
  Object.assign(c.env,{AI:{},AI_V2_FREE_VERIFIED:'true'});
  Object.assign(c,{v2PaidJSON:async()=>({selected:[ids[0]]}),rrResolveActiveVersion:async()=>({work:{publisher}}),
   v2IndexPublished:async()=>true,v2Anchors:async()=>[],v2Semantic:async()=>({pass:false,anchor:.8,duplicate:.99}),
   rrActivePreflight:async()=>{paid++;},rrResearchOutcome:async(...args)=>outcomes.push(args.at(-1))});
  const report=await collect();
  assert.equal(paid,0);assert.equal(report.registered,0);assert.equal(outcomes.at(-1),'preflight_rejected');
 }
});
test('one peak-compatible Flash call produces reusable lite, no subjective merit scores',async()=>{
 const {c,run}=setup(),calls=[];
 const cur=read('curation.js'),quality=read('quality.js');
 run(quality.slice(quality.indexOf('function v2ImplicitValid'),quality.indexOf('const v46EditorialMinimum')));
 run(cur.slice(cur.indexOf('async function v2ReusableActiveLite'),cur.indexOf('async function v2ScreenScope')));
 const input={title:'T',abstract:'A',excerpt:'Text'},env={AI_V2_ACTIVE_ADAPTIVE:'true',AI_V2_ACTIVE_DISCOVERY:'true',AI_V2_EDITORIAL_PROVIDER:'deepseek'};
 Object.assign(c,{rrActiveProfile:()=>({input,words:900}),v2EditorialPrompt:String,v2ScopeLitePrompt:'lite',v2SourceHash:async()=>'hash',digest:async x=>x,
 v2PaidJSON:async(...args)=>{calls.push(args);return {implicit_proposition:'本文讨论主体如何在承认关系中形成自我意识。',anchor:'self',fit:9,advertising:0,relevant:true,academic:{depth:8,argument:8,contribution:8,readability:8,novelty:8}}}});
 const prior=await c.rrActivePreflight(c.db,env,{}, {fidelity:{requiresReview:false}});
 assert.equal(calls.length,1);assert.equal(calls[0][2],'deepseek-flash');
 assert.deepEqual(calls[0].slice(5),[1200,'lite','active:model:']);
 assert.equal(prior.academic,undefined);assert.equal(prior.lite.academic,undefined);assert.doesNotMatch(calls[0][3],/novelty|academic object|contribution/);
 const reuse=(p,i=input)=>c.v2ReusableActiveLite(env,{sourceHash:'hash'},p,i,false);
 assert.equal(await reuse(prior),true);
 assert.equal(await reuse({...prior,sourceHash:'changed'}),false);
 assert.equal(await reuse({...prior,policy:'other'}),false);
 assert.equal(await reuse(prior,{...input,excerpt:'changed'}),false);
});
for(const tool of ['search','fetch'])test(tool+' custom endpoint and safe reserve checked before billing',async()=>{
 const {c}=setup(),key='DEEPSEEK_'+tool.toUpperCase()+'_URL',url='https://api.deepseek.com/v2/tools/'+tool;
 const env={[key]:url,AI_V2_ACTIVE_TOOL_RESERVE_MICRO:'9000'},reserved=[],sent=[];
 Object.assign(c,{v2PaidEnabled:()=>true,v2ExecutionWindow:()=>true,v2MonthBoundary:()=>false,v2Reserve:async(...args)=>{reserved.push(args[3]);return true},budgetDB:()=>({run:async()=>{}}),fetch:async u=>{sent.push(u);return Response.json({results:[],title:'test',content:'abc'})}});
 const call=opts=>c[tool==='search'?'rrActiveSearch':'rrActiveFetch'](c.db,{...env,...opts},'https://example.org/article',Date.now());
 await call({});
 for(const bad of ['http://api.deepseek.com','https://api.deepseek.com.example.org','https://user@api.deepseek.com','https://api.deepseek.com:444','https://127.0.0.1'])await assert.rejects(call({[key]:bad}));
 for(const bad of [0,-1,1.5,'1e4',Number.MAX_SAFE_INTEGER+1,1000001])await assert.rejects(call({AI_V2_ACTIVE_TOOL_RESERVE_MICRO:bad}));
 assert.deepEqual(reserved,[9000]);assert.deepEqual(sent,[url]);
});
test('monitor counts active-only and active-first DOI, masks shared spend',async()=>{
 const {sql,c,run}=setup(),source=read('publication-monitor.js');
 run(source.slice(source.indexOf('async function monitorIntake'),source.indexOf('async function monitorPipeline')));
 for(const [track,doi,t] of [['active','only',10],['active','first',11],['fixed','first',12],['active','tie',15],['fixed','tie',15],['fixed','later',18],['active','later',19],['active','past',1]])
  sql.prepare('INSERT INTO ai_v2_discovery_touches VALUES(?,?,?,?,1)').run(track,doi,t,t);
 let reads=0;
 const db={first:async(q,...a)=>q.includes('count(b.doi)')?sql.prepare(q).get(...a):{n:0},all:async q=>q.includes('AS track')?[]:q.includes('sum(EXISTS')?[{track:'主动采集',published:2}]:[]};
 Object.assign(c,{monitorBudgetShared:e=>e.shared,monitorMoney:n=>'¥'+n/1e6,budgetDB:()=>({first:async()=>{reads++;return {n:20000}}})});
 const hidden=await c.monitorIntake(db,{shared:true},10);
 assert.match(hidden,/率先发现） 2 个 DOI/);assert.match(hidden,/已出版 2 篇 · 单篇采集直接成本（含预留） —/);assert.equal(reads,0);
 assert.match(await c.monitorIntake(db,{shared:false},10),/单篇采集直接成本（含预留） ¥0\.01/);
 sql.close();
});

const expandedActiveEnv={AI_COLLECTOR_ENABLED:'true',AI_COLLECTOR_PROFILE:'production',AI_COLLECTOR_ADAPTIVE:'true',AI_COLLECTOR_HIGH_THROUGHPUT:'true',AI_V2_ACTIVE_CAPACITY:'true',AI_V2_ACTIVE_DISCOVERY:'true',AI_V2_ACTIVE_RESEARCH:'true'};
test('expanded active research can use four searches and four reads, stops at bounded tool limits',async()=>{
 const {c,run}=setup();c.env=expandedActiveEnv;let searches=0,reads=0;
 c.rrActiveSearch=async()=>{searches++;return Array.from({length:8},(_,i)=>({url:'https://example.org/'+searches+'/'+i,title:'Paper '+i,summary:'10.1234/s'+searches+'-'+i}));};
 c.rrActiveFetch=async(db,env,url)=>{reads++;return {url,title:'Read',summary:'10.1234/r'+reads};};
 const actions=[{action:'fetch',id:0},{action:'search',query:'philosophy and agency DOI'},{action:'fetch',id:8},{action:'search',query:'philosophy and subjectivity DOI'},{action:'fetch',id:16},{action:'search',query:'philosophy and ethics DOI'},{action:'fetch',id:24}];
 c.v2PaidJSON=async()=>actions.shift();
 const result=await run("rrActiveResearch(db,env,'open access philosophy','philosophy',Date.now())");
 assert.equal(searches,4);assert.equal(reads,4);assert.equal(result.hints.length,32);assert.equal(result.interrupted,false);
 assert.equal(run('rrActiveCapacity(env).rounds'),12);assert.equal(run('rrActiveCapacity(env).selected'),5);assert.equal(run('rrActiveCapacity(env).deadlineMs'),240000);
 assert.equal(run("rrActiveCapacity({...env,AI_COLLECTOR_PROFILE:'preview'}).rounds"),6);
 assert.equal(run("rrActiveCapacity({...env,AI_V2_ACTIVE_CAPACITY:'false'}).searches"),2);
});
test('expanded research retains existing DOI hints on optional tool failure',async()=>{
 const {c,run}=setup();c.env=expandedActiveEnv;
 c.rrActiveSearch=async()=>[{url:'https://example.org/paper',title:'Paper',summary:'10.1234/abc'}];
 c.rrActiveFetch=async()=>{throw Error('HTTP 429');};
 c.v2PaidJSON=async()=>({action:'fetch',id:0});
 const result=await run("rrActiveResearch(db,env,'open access philosophy','philosophy',Date.now())");
 assert.equal(result.hints.length,1);assert.equal(result.interrupted,true);
});
test('expanded active scheduler adds ten to twelve daily research opportunities without taking regular slots',()=>{
 const {c,run}=setup();c.env=expandedActiveEnv;run(read('collector-budget.js'));
 let active=0,fixed=0,extra=0;
 for(let d=16;d<=17;d++)for(let h=0;h<24;h++){
  const t=Date.UTC(2026,11,d,h);
  const track=run(`rrLane(${t},false)==='catalog'?rrCatalogTrack(${t}):'other'`);
  if(track==='active')active++;if(track==='fixed')fixed++;
  const lane=run(`collectorAdaptiveLane(collectorLimits(env),${t+31*60000})`);
  assert.equal(lane,track==='active'?'active-continuation':undefined);if(lane)extra++;
  for(let m=0;m<60;m+=5)assert.notEqual(run(`collectorAdaptiveLane(collectorLimits(env),${t+m*60000})`),'active-continuation');
 }
 assert.equal(active,11);assert.equal(fixed,11);assert.equal(extra,11);
});
test('expanded selection processes five verified candidates and rejects excess selection',async()=>{
 const {c,seen,ids,collect}=batch();Object.assign(c.env,expandedActiveEnv,{AI_V2_ACTIVE_MEMORY:'false'});
 c.rrActiveReady=async()=>true;c.Date=Date; c.rrActiveTimeout=()=>18000;
 // Use a current scheduled time so deadline is relative to the same clock.
 const five=[...ids,'10.1234/d','10.1234/e'];
 c.rrActiveResearch=async()=>({hints:five.map(doi=>({doi,host:'example.org'}))});
 c.v2PaidJSON=async()=>({selected:five});
 c.rrResolveActiveVersion=async(db,env,id)=>{seen.push(id);return {id,work:{},full:{}}};
 const report=await c.rrActiveCollect(c.db,c.env,Date.now());assert.equal(report.registered,5);assert.equal(seen.length,5);
 c.v2PaidJSON=async()=>({selected:[...five,'10.1234/f']});
 assert.equal((await c.rrActiveCollect(c.db,c.env,Date.now())).failed,1);
});
