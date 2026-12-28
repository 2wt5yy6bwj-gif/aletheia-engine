import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
const root = new URL('../', import.meta.url);
const read = path=>readFile(new URL(path,root),'utf8');
const discovery=await read('deploy/pages/discovery.js');
const quality=await read('deploy/pages/quality.js');
const sqlBase=await read('deploy/pages/migrations/0000-core-library-curation.sql');
const sqlDiscovery=await read('deploy/pages/migrations/005-literature-discovery.sql');
function setup(responses={}) {
  const sqlite=new DatabaseSync(':memory:');
  sqlite.exec(sqlBase);
  sqlite.exec(sqlDiscovery);
  const urls=[];
  const curationDownload=async url=>{
    urls.push(url);
    const u=new URL(url);
    const payload=responses[u.hostname];
    if(payload instanceof Error) throw payload;
    if(!payload) throw new Error('unavailable');
    return JSON.stringify(payload);
  };
  const context={ URL, URLSearchParams, TextEncoder, curationDownload, console,
    cleanLibraryText:v=>v.normalize('NFC').replace(/\s+/gu,' ').trim(),
    time:()=>Math.floor(Date.now()/1000),json:JSON.stringify,
    escapeHTML:v=>String(v).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;') };
  const api=runInNewContext(quality+'\n'+discovery+'\n({discoveryCandidate,discoveryDOI,discoveryRun,discoveryPanel,qualityTranslationAudit})',context);
  const db={
    first:async (sql,...params)=>sqlite.prepare(sql).get(...params),
    all:async (sql,...params)=>sqlite.prepare(sql).all(...params),
    run:async (sql,...params)=>({meta:{changes:sqlite.prepare(sql).run(...params).changes}}),
  };
  return{api,db,sqlite,urls};
}
const goodCrossref={ DOI:'10.1111/philo.001',title:['A Phenomenology of Subjectivity'],
  author:[{given:'Simone',family:'Scholar'}],published:{'date-parts':[[2024,2,3]]}};
const badCrossref={ DOI:'10.1111/medical.002',title:['Clinical trial in Phenomenology Surgery'],
  author:[{given:'False',family:'Lead'}],published:{'date-parts':[[2025]]}};
const goodOpenAlex={doi:'https://doi.org/10.1111/philo.001',display_name:'A Phenomenology of Subjectivity',publication_year:2024,
  authorships:[{author:{display_name:'Simone Scholar'}}]};
const anotherOpenAlex={doi:'https://doi.org/10.1111/philo.003',display_name:'Lacanian Psychoanalysis and the Unconscious',publication_year:2023,
  authorships:[{author:{display_name:'Analyst'}}]};
test('two metadata-only providers deduplicate and cannot create published articles',async()=>{
  const{api,db,sqlite,urls}=setup({
    'api.crossref.org':{message:{items:[goodCrossref,badCrossref]}},
    'api.openalex.org':{results:[goodOpenAlex,anotherOpenAlex]},
  });
  await db.run('UPDATE curation_settings SET enabled=1 WHERE id=1');
  const now=Date.now();
  assert.match(await api.discoveryRun(db,{},now),/新增 2/);
  const rows=await db.all('SELECT * FROM curation_discoveries ORDER BY doi');
  assert.equal(rows.length,2);
  assert.ok(rows.every(r=>r.stage==='candidate' && r.rights==='unverified'));
  assert.equal((await db.first('SELECT COUNT(*) AS n FROM library_items')).n,0);
  assert.equal((await db.first('SELECT COUNT(*) AS n FROM curation_discovery_runs')).n,1);
  assert.equal(urls.length,2);
  assert.equal(await api.discoveryRun(db,{},now),'今日已检查候选来源');
  assert.match(await api.discoveryPanel(db),/Lacanian Psychoanalysis/);
  sqlite.close();
});
test('candidate rejection blocks clinical topics and suspicious DOI metadata',()=>{
  const{api,sqlite}=setup();
  assert.equal(api.discoveryCandidate({title:'Clinical Trial in Phenomenology Surgery',doi:'10.1000/123',author:'A',year:2022}),null);
  assert.equal(api.discoveryCandidate({title:'A Comprehensive Philosophy of Mind',doi:'javascript:alert(1)',author:'A',year:2022}),null);
  assert.equal(api.discoveryCandidate({title:'A study of biomarkers',doi:'10.1000/123',author:'A',year:2022}),null);
  assert.equal(api.discoveryDOI('https://doi.org/10.1000/foo'), '10.1000/foo');
  sqlite.close();
});
test('partial upstream outage records error without exposing article; one retry only',async()=>{
  const{api,db,sqlite}=setup({
    'api.crossref.org':{message:{items:[goodCrossref]}},
    'api.openalex.org':new Error('429: rate limited'),
  });
  await db.run('UPDATE curation_settings SET enabled=1 WHERE id=1');
  const now=Date.now();
  assert.match(await api.discoveryRun(db,{},now),/错误 1/);
  assert.equal((await db.first('SELECT status FROM curation_discovery_runs')).status,'partial');
  assert.equal((await db.first('SELECT COUNT(*) AS n FROM library_items')).n,0);
  await db.run('UPDATE curation_discovery_runs SET started=started-4000');
  assert.match(await api.discoveryRun(db,{},now),/错误 1/);
  assert.equal((await db.first('SELECT attempts FROM curation_discovery_runs')).attempts,2);
  assert.equal(await api.discoveryRun(db,{},now),'今日已检查候选来源');
  sqlite.close();
});
test('citation anchors and glossary are checked against each aligned translation',()=>{
  const{api,sqlite}=setup();
  const units=[{text:'Psychoanalysis [12] in 1999 and phenomenology.'}];
  const bad=api.qualityTranslationAudit(units,[{text:'精神分析与现象学。'}]);
  assert.equal(bad.passed,false);
  assert.ok(bad.errors.some(e=>e.includes('[12]')));
  const good=api.qualityTranslationAudit(units,[{text:'1999 年的精神分析 [12] 与现象学。'}]);
  assert.equal(good.passed,true);
  assert.equal(good.errors.length,0);
  sqlite.close();
});

test('V4.2.5 approved alternative terms are allowed; English-only or wrong core translations are flagged',()=>{
  const api=runInNewContext(quality+'\n({qualityTranslationAudit})');
  const original=[{kind:'p',text:'Ontology and epistemology, unconscious and transference.'}];
  assert.equal(api.qualityTranslationAudit(original,[{text:'存在论、知识论、潜意识与移情。'}]).critical.length,0);
  const wrong=api.qualityTranslationAudit(original,[{text:'Ontology 与知识论、潜意识及反移情。'}]);
  assert.equal(wrong.critical.length,2);
});

test('V4.2.7 glossary distinguishes isolated paraphrase from repeated or untranslated terms',()=>{
  const api=runInNewContext(quality+'\n({qualityTranslationAudit})');
  const orig=Array.from({length:6},()=>({text:'Subjectivity is relevant.'}));
  const tr=Array.from({length:6},()=>({text:'主体性是相关概念。'}));
  tr[0]={text:'这一概念很重要。'};
  let qa=api.qualityTranslationAudit(orig,tr);
  assert.equal(qa.auditVersion,2); assert.equal(qa.criticalCount,0); assert.equal(qa.advisoryCount,1);
  assert.equal(qa.stats.subjectivity.seen,6); assert.equal(qa.stats.subjectivity.missing,1);
  tr[0]={text:'Subjectivity 是相关概念。'};
  qa=api.qualityTranslationAudit(orig,tr); assert.equal(qa.criticalCount,1); assert.equal(qa.advisoryCount,0);
  tr[0]=tr[1]={text:'这个概念很重要。'};
  qa=api.qualityTranslationAudit(orig,tr); assert.equal(qa.criticalCount,2); assert.equal(qa.advisoryCount,0);
  qa=api.qualityTranslationAudit([{text:'Subjectivity matters.'}],[{text:'这很重要。'}]);
  assert.equal(qa.criticalCount,1); assert.equal(qa.advisoryCount,0);
});

test('V4.2.7 only explicit unchanged work titles are exempt; clinical unconscious is contextual',()=>{
  const api=runInNewContext(quality+'\n({qualityTranslationAudit})');
  const check=(a,b)=>api.qualityTranslationAudit([{text:a}],[{text:b}]);
  assert.equal(check('The book titled "Phenomenology of Spirit" (1807).','这部著作为 "Phenomenology of Spirit"（1807）。').criticalCount,0);
  assert.equal(check('The term "phenomenology" is important.','这个词很重要。').criticalCount,1);
  assert.equal(check('The book titled "Phenomenology of Spirit" discusses phenomenology.','著作 "Phenomenology of Spirit" 讨论这一概念。').criticalCount,1);
  assert.equal(check('The patient was unconscious for 10 minutes.','病人昏迷了10分钟。').criticalCount,0);
  assert.equal(check('Freud discusses the unconscious.','弗洛伊德讨论昏迷。').criticalCount,1);
  assert.equal(check('The book titled "Phenomenology of Spirit" (1807).','著作 "Phenomenology of Spirit"。').passed,false);
});
