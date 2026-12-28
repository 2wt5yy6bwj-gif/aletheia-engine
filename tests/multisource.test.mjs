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
const now=Date.parse('2026-11-24T17:00:00Z');
const c=vm.createContext({console,db,Date,crypto:webcrypto,TextEncoder,TextDecoder,AbortSignal,Response,URL,URLSearchParams,Intl,fetch:async()=>{throw Error('Unexpected external fetch')}});
vm.runInContext(execFileSync(process.execPath,['deploy/pages/build-library-cron.mjs'],{cwd:root,encoding:'utf8',maxBuffer:2000000}).replace('export default {\n  async scheduled','const scheduledWorker = {\n  async scheduled'),c);
const run=s=>vm.runInContext(s,c);
await run('libraryInit(db)');await run('curationInit(db)');
for(const f of ['009-ai-pipeline-v2.sql','010-ai-v2-budget-boundary.sql','012-ai-review-checkpoints.sql'])sql.exec(fs.readFileSync(join(root,'deploy/pages/migrations',f),'utf8'));
const abstract='An examination of philosophical subjectivity and the role of social recognition in the development of autonomous judgment. The central topic is a philosophical argument.';
const doi='10.1000/test-article';
c.payload={results:[{id:'abcdef0123456789abcdef0123456789',bibjson:{identifier:[{type:'doi',id:doi}],title:'Subjectivity and recognition',author:[{name:'Test Author'}],abstract,link:[{type:'fulltext',url:'https://untrusted.example/article'}],journal:{language:['EN']}}}]};
const rows=run('v434DOAJRecords(payload)');
assert.equal(rows.length,1);assert.equal(rows[0].doi,doi);assert.equal(rows[0].license_mode,'metadata');
assert.ok(!JSON.stringify(rows).includes('untrusted.example'));
c.xml='<OAI-PMH xmlns:dc="http://purl.org/dc/elements/1.1/"><ListRecords><record><header><identifier>20.500.13089/j1rw</identifier></header><metadata><dc:title>Subjectivity and recognition</dc:title><dc:creator>Test Author</dc:creator><dc:identifier>https://doi.org/'+doi+'</dc:identifier><dc:identifier>https://journals.openedition.org/philosophique/98</dc:identifier><dc:rights>All rights reserved</dc:rights><dc:description>'+abstract+'</dc:description></metadata></record><record><header status="deleted"><identifier>20.500.13089/j2rw</identifier></header><metadata><dc:title>Deleted</dc:title><dc:creator>Test</dc:creator><dc:identifier>https://journals.openedition.org/philosophique/99</dc:identifier></metadata></record><resumptionToken>next-page</resumptionToken></ListRecords></OAI-PMH>';
const oai=run('v434OAIRecords(xml)');assert.equal(oai.rows.length,1);assert.equal(oai.token,'next-page');assert.equal(oai.rows[0].license_mode,'metadata');
assert.throws(()=>run("v434OAIRecords('<!DOCTYPE unsafe><x/>')"),/不安全/);
c.book={id:1497,title:'The Republic',author:'Plato',catalogURL:'https://www.gutenberg.org/ebooks/1497',language:'en'};
assert.equal(run('v434GutenbergRecord(book).license_mode'),'metadata');
assert.equal(run("v434GutenbergRecord({...book,id:999999})"),null);
c.record=rows[0];c.now=now;
const id=await run('v434RegisterCatalog(db,record,now)');c.id=id;
assert.equal(sql.prepare('SELECT status FROM ai_v2_candidates WHERE id=?').get(id).status,'metadata');
c.requests=[];c.pmc={resultList:{result:[{pmcid:'PMC1234567',doi,title:'Subjectivity and recognition',authorString:'Test Author',abstractText:abstract,license:'cc by',isOpenAccess:'Y'}]}};
c.fetch=async(u,opt)=>{c.requests.push(String(u));return Response.json(c.pmc)};
run("v2Semantic=async()=>({pass:true,anchor:.7,duplicate:.1,gray:false})");
assert.equal(await run('v434PromoteCatalog(db,{},[],id,record,now)'),true);
const canonical=sql.prepare("SELECT * FROM ai_v2_candidates WHERE id='pmc:PMC1234567'").get();
assert.equal(canonical.provider,'europe-pmc');assert.equal(canonical.status,'queued');
assert.equal(JSON.parse(canonical.payload).discoveryOrigin.provider,'doaj');
assert.ok(c.requests.every(x=>x.startsWith('https://www.ebi.ac.uk/europepmc/webservices/rest/search?')));
c.record=oai.rows[0];c.oid=await run('v434RegisterCatalog(db,record,now)');
assert.equal(await run('v434PromoteCatalog(db,{},[],oid,record,now)'),true);
assert.equal(sql.prepare("SELECT count(*) n FROM ai_v2_candidates WHERE provider='europe-pmc'").get().n,1);
c.record={...rows[0],key:'wrong',doi:'10.1000/different'};c.wrong=await run('v434RegisterCatalog(db,record,now)');
assert.equal(await run('v434PromoteCatalog(db,{},[],wrong,record,now)'),false);
assert.equal(sql.prepare('SELECT status FROM ai_v2_candidates WHERE id=?').get(c.wrong).status,'metadata');
c.pmc.resultList.result[0].license='cc by-nc';
assert.equal(await run("v434ResolvePMC('10.1000/test-article')"),null);
assert.equal(sql.prepare('SELECT count(*) n FROM ai_v2_translation_jobs').get().n,0);
assert.equal(sql.prepare('SELECT count(*) n FROM library_items').get().n,0);
assert.equal(await run('v434CatalogRun(db,{},[],now)'),0);
console.log('PASS: DOAJ/OAI/Gutenberg metadata parsing, deleted record and XML rejection, exact DOI bridge, cross-source deduplication, incompatible license isolation, no paid jobs or public articles, flag off.');

// Publisher adapter is off by default. A DOI is never a grant of reuse rights.
const mdpiDOI='10.3390/philosophies10060131';
const mdpiTitle='Desire and subjectivity';
const p1='This philosophical argument examines the conditions of subjectivity and recognition in everyday human experience. '.repeat(6);
const p2='This analysis distinguishes the experience of desire from a merely descriptive account of individual preferences. '.repeat(6);
const mdpiXML=(doi=mdpiDOI,license='by/4.0',extra='',title=mdpiTitle)=>'<article xml:lang="en" article-type="research-article"><front><article-meta><article-id pub-id-type="doi">'+doi+'</article-id><title-group><article-title>'+title+'</article-title></title-group><contrib-group><contrib contrib-type="author"><name><surname>Author</surname><given-names>Test</given-names></name></contrib></contrib-group><abstract><p>'+abstract+'</p></abstract><permissions><license><license-p>Distributed under the terms of the Creative Commons Attribution license <ext-link xlink:href="https://creativecommons.org/licenses/'+license+'/">https://creativecommons.org/licenses/'+license+'/</ext-link>.</license-p></license></permissions></article-meta></front><body><sec><title>Argument</title><p>'+p1+'</p><p>'+p2+extra+'</p></sec></body></article>';
c.mdpi={provider:'doaj',key:'publisher-test',title:mdpiTitle,author:'Different metadata name',abstract,doi:mdpiDOI,url:'https://doaj.org/article/abcdef0123456789abcdef0123456789',license_mode:'metadata'};
c.mdpiWork={...c.mdpi,publisher:'mdpi',license:'CC BY',license_mode:'full_text'};
c.mdpiXML=mdpiXML();
const mdpiSource=run('curationMDPISource(mdpi.doi)');
assert.equal(mdpiSource.xmlURL,'https://mdpi-res.com/d_attachment/philosophies/philosophies-10-00131/article_deploy/philosophies-10-00131.xml');
assert.equal(mdpiSource.url,'https://www.mdpi.com/2409-9287/10/6/131');
assert.equal(run("curationMDPISource('10.3390/other10060131')"),null);
assert.equal(run("curationMDPISource('10.3390/h15060078').url"),'https://www.mdpi.com/2076-0787/15/6/78');
assert.equal(run("curationMDPISource('10.3390/h15060078').xmlURL"),'https://mdpi-res.com/d_attachment/humanities/humanities-15-00078/article_deploy/humanities-15-00078.xml');
assert.equal(run('v2AbstractFloor()'),0.60);
assert.equal(run('v2AbstractFloor(true)'),0.55);
assert.equal(run('v2FullDecision([.59,.58,.57],.588,0).pass'),false);
assert.equal(run('v2FullDecision([.61,.58,.57],.588,.92).pass'),false);
assert.equal(run('v2FullDecision([.61,.58,.57],.588,0).pass'),true);
assert.equal(run("curationMDPISource('10.3390/philosophies10060131?x=1')"),null);
assert.equal(run('v2ReviewProviders({})'),"('europe-pmc')");
assert.ok(run("v2ReviewProviders({AI_V2_MDPI_JATS:'true'})").includes("'mdpi'"));
const good=run('curationParseXML(mdpiXML,mdpiWork)');
assert.equal(good.reason,undefined);
assert.equal(good.sourceTitle,mdpiTitle);
assert.equal(good.sourceAuthor,'Test Author');
assert.equal(good.sourceAbstract,abstract);
assert.equal(good.fidelity.requiresReview,false);
for(const badXML of [mdpiXML('10.3390/philosophies10060132'),mdpiXML(mdpiDOI,'by-nc/4.0'),mdpiXML(mdpiDOI,'by/4.0','','Different title')]){
 c.badMDPI=badXML;assert.ok(run('curationParseXML(badMDPI,mdpiWork)').reason);
}
c.badMDPI=mdpiXML(mdpiDOI,'by/4.0','<inline-formula>1+1</inline-formula>');
assert.equal(run('curationParseXML(badMDPI,mdpiWork).fidelity.requiresReview'),true);
assert.equal(run("curationParseXML(mdpiXML,{...mdpiWork,publisherVerified:true,author:'Test Author',abstract:'changed'}).reason"),'ABSTRACT_MISMATCH');
{
 const parse=(xml,work=c.mdpiWork)=>{c.fixtureXML=xml;c.fixtureWork=work;return run('curationParseXML(fixtureXML,fixtureWork)');};
 const doi='10.3390/rel9060194',title='Philosophy '+ 'concept '.repeat(70)+'end';
 c.cross={message:{items:[{DOI:doi,title:[title],type:'journal-article',ISSN:['2077-1444'],author:[{family:'Author'}]}]}};
 assert.equal(run("rrCrossrefRecords(cross,{id:'mdpi-religions'})[0].title"),title);
 const xml=mdpiXML(doi,'by/4.0','',title),work={...c.mdpiWork,doi,title};
 assert.equal(parse(xml,work).sourceTitle,title);
 assert.equal(parse(xml,{...work,title:title.slice(0,180)}).warnings[0],'TITLE_TRUNCATED');
 assert.equal(parse(xml,{...work,title:title+'x'}).reason,'TITLE_MISMATCH');
 assert.equal(parse(xml,c.mdpiWork).reason,'DOI_MISMATCH');
 assert.equal(parse(xml.replace(' xml:lang="en"','').replace(/<abstract>.*?<\/abstract>/s,''),work).warnings.join(','),'MISSING_LANG,MISSING_ABSTRACT');
 const cells=Array.from({length:5},(_,i)=>Array.from({length:4},(_,j)=>i===2&&j===2?'':i+' | '+j+' & text'));
 const table='<table-wrap><table>'+cells.map((row,i)=>{
   const t=i?'td':'th';return '<tr>'+row.map(v=>'<'+t+'>'+v.replace('&','&amp;')+'</'+t+'>').join('')+'</tr>';
 }).join('')+'</table></table-wrap>';
 const tableDOI='10.3390/philosophies11020034';
 const check=(t,license='by/4.0')=>parse(mdpiXML(tableDOI,license,t),{...c.mdpiWork,doi:tableDOI});
 const full=check(table);
 assert.equal(full.fidelity.requiresReview,false);
 const paragraphs=run('curationFullUnits')(full).slice(-5);
 assert.equal(paragraphs.length,5);
 for(const [i,row] of cells.entries())for(const cell of row)assert.ok(paragraphs[i].text.includes(cell));
 assert.ok(paragraphs.every(u=>u.kind==='p'));
 assert.equal(run('fidelityGroups')(paragraphs,paragraphs).flat().length,5);
 const grid=JSON.parse(JSON.stringify(full.appendix[0].grid));
 assert.deepEqual([grid.headers,...grid.rows].map(r=>r.map(v=>v.text)),cells);
 for(const bad of [table+table,table+'<graphic/>',table+'<media/>',table.replace('<td>','<td colspan="2">'),table.replace(/<td>.*?<\/td>/,''),table+'<fig/>',table+'<supplementary-material/>',table+'<inline-formula/>']){
   assert.equal(check(bad).fidelity.textTable,undefined);
   assert.equal(check(bad).fidelity.requiresReview,true);
 }
 assert.ok(check(table,'by-nc/4.0').reason);
 c.replay={work:c.mdpiWork,units:good.units,lite:{anchor:'aesthetics'},red:{reason:'This is a synthetic test for independent quote verification.',abstractEvidence:abstract.slice(0,60),bodyEvidence:p1.slice(0,60),evidence:p2.slice(0,60)}};
 const replay=()=>run('v2CheckScopeQuotes(replay.work,replay.units,replay.lite,replay.red)');
 assert.ok(replay().quality);
 c.replay.red.bodyEvidence='This fabricated quotation is absent from the body.';
 assert.equal(replay().status,'rejected');
 if(process.env.ALETHEIA_QUOTE_JSON){
   c.replay=JSON.parse(fs.readFileSync(process.env.ALETHEIA_QUOTE_JSON,'utf8'));
   const result=replay();
   assert.ok(result.quality,result.reason);
   console.log('单篇引文核验通过',c.replay.work.title);
 }
 if(process.env.MDPI_LIVE==='1'){
   for(const id of [doi,tableDOI]){
     const meta=await (await fetch('https://api.crossref.org/works/'+id)).json();
     c.rawTitle=meta.message.title[0];
     const w={...c.mdpiWork,doi:id,title:run('discoveryClean(rawTitle,1000)')};
     const src=run('curationMDPISource('+JSON.stringify(id)+')');
     const raw=await (await fetch(src.xmlURL)).text();
     const live=parse(raw,w);
     assert.equal(live.license,'https://creativecommons.org/licenses/by/4.0/',live.reason);
     if(id===doi){
       assert.ok(w.title.length>180);
       assert.ok(parse(raw,{...w,title:w.title.slice(0,180)}).warnings.includes('TITLE_TRUNCATED'));
     }else{
       assert.equal(live.fidelity.requiresReview,false);
       assert.equal(live.fidelity.textTable,'TEXT_TABLE_REVIEW 5×4');
       console.table(live.appendix.find(a=>a.kind==='table').grid);
     }
   }
 }
}
c.mdpiId=await run('v434RegisterCatalog(db,mdpi,now)');
c.requests=[];
c.fetch=async u=>{c.requests.push(String(u));return String(u)===mdpiSource.xmlURL?new Response(c.mdpiXML):Response.json({resultList:{result:[]}});};
assert.equal(await run('v434PromoteCatalog(db,{},[],mdpiId,mdpi,now)'),false);
assert.ok(c.requests.every(x=>x.startsWith('https://www.ebi.ac.uk/')));
c.requests=[];
assert.equal(await run("v434PromoteCatalog(db,{AI_V2_MDPI_JATS:'true'},[],mdpiId,mdpi,now)"),true);
assert.deepEqual(c.requests,[mdpiSource.xmlURL]);
const publisher=sql.prepare('SELECT * FROM ai_v2_candidates WHERE id=?').get(mdpiSource.key);
assert.equal(publisher.provider,'mdpi');assert.equal(publisher.status,'queued');
assert.equal(JSON.parse(publisher.payload).author,'Test Author');
assert.equal(JSON.parse(publisher.payload).publisherVerified,true);
assert.equal(sql.prepare('SELECT count(*) n FROM ai_v2_translation_jobs').get().n,0);
assert.equal(sql.prepare('SELECT count(*) n FROM library_items').get().n,0);
console.log('PASS: gated MDPI JATS acquisition, DOI/title/license/author and version verification, media isolation, no publication bypass.');

// Old unpublished draft recovery is opt-in and revision-fenced.
const repairWork={pmcid:'PMC9876543',doi:'10.1000/repair-test',title:'Subjectivity and recognition',abstract,author:'Test Author',license:'CC BY',license_mode:'full_text'};
c.repairWork=repairWork;
const repairItem=(await run("digest('europe-pmc:'+repairWork.pmcid)")).slice(0,32);
const repairURL='https://europepmc.org/articles/'+repairWork.pmcid;
const repairLicense='https://creativecommons.org/licenses/by/4.0/';
const oldDraft=JSON.stringify({curated:true,collectionVersion:2,title:'旧译稿',acquisition:{provider:'Europe PMC',pmcid:repairWork.pmcid,doi:repairWork.doi,original:{title:repairWork.title,abstract:repairWork.abstract,body:p1+p2},translation:'machine'}});
sql.prepare("INSERT INTO library_sources(id,url,evidence,rights,label,author,edition,topic,state,checked,result) VALUES(?,?,?,?,?,?,?,'哲学','active',?,'Europe PMC 自动策展')").run(repairItem,repairURL,repairLicense,'CC BY · attribution',repairWork.title,repairWork.author,'JATS',Math.floor(now/1000));
sql.prepare("INSERT INTO library_items(id,source,fingerprint,draft,changed) VALUES(?,?,?,?,?)").run(repairItem,repairItem,'repair-fingerprint',oldDraft,Math.floor(now/1000));
assert.equal(await run('v2QueuePendingRepair(db,{},now)'),null);
assert.equal(await run("v2QueuePendingRepair(db,{AI_V2_PENDING_REPAIR:'true'},now)"),null);
c.repairEnv={AI_V2_PENDING_REPAIR:'true',AI_V2_SEMANTIC_QA:'true'};
const repairID=await run('v2QueuePendingRepair(db,repairEnv,now)');
assert.equal(repairID,'repair:'+repairItem+':1');
assert.equal(await run('v2QueuePendingRepair(db,repairEnv,now)'),null);
const recovery=sql.prepare('SELECT * FROM ai_v2_candidates WHERE id=?').get(repairID);
assert.equal(recovery.status,'metadata');
c.recovery=JSON.parse(recovery.payload);
assert.equal((await run('v2PendingRepairTarget(db,recovery)')).id,repairItem);
assert.equal(await run("v2PendingRepairTarget(db,{...recovery,doi:'10.1000/wrong'})"),undefined);
assert.equal(sql.prepare('SELECT draft FROM library_items WHERE id=?').get(repairItem).draft,oldDraft);
sql.prepare("UPDATE library_items SET revision=revision+1,action='edit' WHERE id=?").run(repairItem);
assert.equal(await run('v2PendingRepairTarget(db,recovery)'),undefined);
assert.equal(await run('v2QueuePendingRepair(db,repairEnv,now)'),null);
assert.equal(sql.prepare('SELECT count(*) n FROM ai_v2_translation_jobs').get().n,0);
assert.equal(sql.prepare("SELECT count(*) n FROM library_items WHERE live IS NOT NULL").get().n,0);
console.log('PASS: old pending draft recovery is opt-in, preserves source draft and stops on concurrent owner edits.');


const frontiersDOI='10.3389/fpsyg.2026.1823367';
const frontiersSource=run("curationFrontiersSource('"+frontiersDOI+"')");
const frontiersTitle='Relational emotional neglect in contexts of abundance: a developmental, relational, and psychoanalytic perspective';
c.frontiers={...rows[0],key:'frontiers-test',provider:'doaj',doi:frontiersDOI,title:frontiersTitle};
c.frontiersId=await run('v434RegisterCatalog(db,frontiers,now)');
c.frontiersEnv={AI_V2_FRONTIERS_JATS:'true',AI_V2_SEMANTIC_QA:'true'};
c.frontiersXML=mdpiXML(frontiersDOI,'by/4.0','',frontiersTitle).replace('<front>','<front><journal-meta><journal-id journal-id-type="publisher-id">Front. Psychol.</journal-id></journal-meta>');
c.fetch=async u=>{c.requests.push(String(u));return String(u)===frontiersSource.xmlURL?new Response(c.frontiersXML):Response.json({resultList:{result:[]}});};
assert.equal(frontiersSource.xmlURL,'https://www.frontiersin.org/journals/psychology/articles/'+frontiersDOI+'/xml');
assert.equal(run("curationFrontiersSource('10.3389/fnins.2026.1823367')"),null);
assert.equal(run("curationFrontiersSource('"+frontiersDOI+"?extra=1')"),null);
c.requests=[];
assert.equal(await run("v434PromoteCatalog(db,{AI_V2_FRONTIERS_JATS:'true'},[],frontiersId,frontiers,now)"),false);
assert.equal(c.requests.length,1);
assert.ok(!run("v2ReviewProviders({AI_V2_FRONTIERS_JATS:'true'})").includes('frontiers'));
c.requests=[];
assert.equal(await run('v434PromoteCatalog(db,frontiersEnv,[],frontiersId,frontiers,now)'),true);
assert.equal(c.requests.length,2);
assert.ok(c.requests[0].startsWith('https://www.ebi.ac.uk/'));
assert.equal(c.requests[1],frontiersSource.xmlURL);
const frontiersRow=sql.prepare('SELECT * FROM ai_v2_candidates WHERE id=?').get(frontiersSource.key);
assert.equal(frontiersRow.status,'queued');
assert.equal(frontiersRow.provider,'frontiers');
assert.ok(run('v2ReviewProviders(frontiersEnv)').includes("'frontiers'"));
c.frontiersWork=JSON.parse(frontiersRow.payload);
c.frontiersRow=frontiersRow;
assert.equal(run('v2PublisherRowValid(frontiersRow,frontiersWork)'),true);
assert.equal(run("v2PublisherRowValid({...frontiersRow,provider:'europe-pmc'},frontiersWork)"),false);
for(const bad of [c.frontiersXML.replace('Front. Psychol.','Wrong journal'),
                  c.frontiersXML.replace(frontiersDOI,'10.3389/fpsyg.2026.1823368'),
                  c.frontiersXML.replaceAll('/by/4.0/','/by-nc/4.0/'),
                  c.frontiersXML.replace('</body>','</body><back><supplementary-material/></back>')]){
 c.invalidFrontiers=bad;
 const result=run('curationParseXML(invalidFrontiers,frontiersWork)');
 assert.ok(result.reason||result.fidelity.requiresReview);
}
assert.equal(sql.prepare("SELECT count(*) n FROM ai_v2_translation_jobs").get().n,0);
assert.equal(sql.prepare("SELECT count(*) n FROM library_items WHERE live IS NOT NULL").get().n,0);
if(process.env.FRONTIERS_REAL_XML){
 c.realFrontiers=fs.readFileSync(process.env.FRONTIERS_REAL_XML,'utf8');
 const real=run('curationParseXML(realFrontiers,{...frontiersWork,publisherVerified:false})');
 assert.equal(real.reason,undefined);
 assert.equal(real.license,'https://creativecommons.org/licenses/by/4.0/');
 assert.equal(real.fidelity.requiresReview,false);
 assert.equal(real.sourceAuthor,'Renata Nicurgo');
 assert.ok(real.units.length>=20);
 console.log('PASS: live publisher JATS match, '+real.units.length+' structured units and '+real.appendix.length+' appendix items, no manual-media gate.');
}
console.log('PASS: journal-constrained publisher fallback, no-network arbitrary DOI, exact provenance and fail-closed rights/media; no publication bypass.');

for(const publisher of ['plos','olh']){
 assert.equal(run('editorialSource')(publisher).adapter,publisher+'-jats');
 for(const license of ['CC BY','CC0'])assert.equal(run('editorialRoute')(publisher,license,true),'full_text');
 assert.equal(run('editorialRoute')(publisher,'CC BY',false),'metadata');
 assert.equal(run('editorialRoute')(publisher,'CC BY-NC',true),'metadata');
}
{
 const env={AI_V2_CF_BLUE_VERIFIED:'true',CURATION_FREE_PLAN:'verified',AI:{},GROQ_API_KEY:'fixture',AI_V2_BLUE_PROVIDER:'cloudflare'};
 const calls=[];
 const blue=()=>run('v2FreeJSON')(db,env,'blue','test',{});
 c.v2ProviderJSON=async()=>{calls.push('groq');return {fatal:false}};
 for(const message of ['独立复核日限额','模型暂停或熔断；稍后重试','HTTP 503','模型安全拒绝','备用审稿结构异常','备用审稿 JSON 无效']){
   calls.length=0;
   c.v2CloudBlue=async()=>{calls.push('cf');throw Error(message)};
   if(/限额|熔断|503/.test(message)){await blue();assert.deepEqual(calls,['cf','groq']);}
   else {await assert.rejects(blue);assert.deepEqual(calls,['cf']);}
 }
 env.AI_V2_BLUE_PROVIDER='groq';
 c.v2ProviderJSON=async()=>{throw Error('AI 免费限额，稍后重试')};
 c.v2CloudBlue=async()=>({fatal:true});
 assert.equal((await blue()).fatal,true);
}

{
 const doi='10.16995/ane.236', host='https://www.asianetworkexchange.org';
 c.olhWork={publisher:'olh',doi,license:'CC BY',license_mode:'full_text',title:mdpiTitle};
 const xml=mdpiXML(doi);
 const primary=host+'/article/id/7835/download/xml/';
 const landing=host+'/article/'+doi+'/';
 const oai=host+'/api/oai/';
 const redirects=(location)=>new Response(null,{status:302,headers:{location}});
 let calls=[];
 const invoke=()=>run('curationFullText(olhWork)');
 c.fetch=async u=>{
  const url=String(u);calls.push(url);
  if(url==='https://doi.org/'+doi)return redirects(landing.replace('https:','http:'));
  if(url===landing)return redirects('/article/id/7835/');
  if(url===primary)return new Response(xml);
  throw Error('unexpected fetch '+url);
 };
 const direct=await invoke();
 assert.equal(direct.reason,undefined);
 assert.equal(direct.xmlURL,primary);
 assert.deepEqual(calls,['https://doi.org/'+doi,landing,primary]);
 const plural=landing.replace('/article/','/articles/');
 c.fetch=async u=>{
   const url=String(u);
   if(url==='https://doi.org/'+doi)return redirects(plural);
   if(url===plural)return redirects('/article/id/7835/');
   if(url===primary)return new Response(xml);
   throw Error('unexpected '+url);
 };
 assert.equal((await invoke()).xmlURL,primary);
 for(const invalid of ['https://evil.example/article/id/7835/','https://www.asianetworkexchange.org.evil.example/article/id/7835/',host+'/article/id/7835/?x=1']){
  calls=[];c.fetch=async u=>{calls.push(String(u));return redirects(invalid);};
  await assert.rejects(invoke(),/重定向未经验证/);
  assert.equal(calls.length,1);
 }
 const oaiWrapper=x=>'<OAI-PMH><GetRecord><record><metadata>'+x.replace(/^<\?xml.*?\?>\s*/,'')+'</metadata></record></GetRecord></OAI-PMH>';
 for(const [body,ok] of [[xml,true],[xml.replace(/<body>[\s\S]*?<\/body>/,''),false],[xml.replaceAll(doi,'10.16995/ane.999'),false],[xml.replaceAll('/by/4.0/','/by-nc/4.0/'),false]]){
  c.fetch=async u=>{
   const url=String(u);
   if(url==='https://doi.org/'+doi)return redirects(host+'/article/id/7835/');
   if(url===primary)return new Response('<html>not XML</html>');
   if(url.startsWith(oai+'?')){
    assert.equal(new URL(url).searchParams.get('identifier'),'oai:ane:id:7835');
    return new Response(oaiWrapper(body));
   }
   throw Error('unexpected '+url);
  };
  const result=await invoke();
  assert.equal(!result.reason,ok);
  if(ok)assert.ok(result.xmlURL.startsWith(oai+'?'));
 }
 calls=[];c.fetch=async u=>{
  calls.push(String(u));if(calls.length===1)return redirects(host+'/article/id/7835/');
  return new Response(null,{status:403});
 };
 await assert.rejects(invoke(),/HTTP 403/);
 assert.equal(calls.length,2);
 calls=[];c.fetch=async u=>{
  calls.push(String(u));if(calls.length===1)return redirects(host+'/article/id/7835/');
  return new Response('<!doctype html><html>Access Denied by Anubis</html>');
 };
 await assert.rejects(invoke(),/自动访问受限/);
 assert.equal(calls.length,2);
 console.log('PASS: OLH resolves official DOI redirects; exact full JATS only, not metadata stubs, and explicit denials remain closed.');
}
