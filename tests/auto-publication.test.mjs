import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';

const root = new URL('../',import.meta.url);
const load=async f=>readFile(new URL(f,root),'utf8');
async function setup() {
  const code=(await Promise.all([
    'deploy/pages/worker.js','deploy/pages/quality.js','public/assets/content.js',
    'deploy/pages/library.js','deploy/pages/auto-publication.js'].map(load))).join('\n');
  const api=runInNewContext(code+'\n({libraryInit,libraryManage,libraryEditorialPage,autoPublishOne,autoPublishSweep,autoEvaluate,autoPanel,v46TranslationAudit,v46TranslationFailure,v2ParseTranslations})',{
    crypto, TextEncoder, TextDecoder, URL, URLSearchParams, console, v2IsEditorialManual:()=>false,
  });
  const sql=new DatabaseSync(':memory:');
  sql.exec('PRAGMA foreign_keys=ON');
  for(const migration of ['0000-core-library-curation.sql','003-curation-quality.sql','007-auto-publication.sql','008-stability-checkpoints.sql']) {
    sql.exec(await load('deploy/pages/migrations/'+migration));
  }
  const db={
    stmt:(query,...params)=>({
      run:()=>{
        if (/\bRETURNING id\s*$/i.test(query)) {
          const before=sql.prepare('SELECT total_changes() AS n').get().n;
          const results=sql.prepare(query).all(...params);
          const after=sql.prepare('SELECT total_changes() AS n').get().n;
          return {meta:{changes:after-before},results};
        }
        return {meta:{changes:sql.prepare(query).run(...params).changes}};
      },
    }),
    first:async(query,...params)=>sql.prepare(query).get(...params),
    all:async(query,...params)=>sql.prepare(query).all(...params),
    run:async(query,...params)=>db.stmt(query,...params).run(),
    batch:async statements=>{
      sql.exec('BEGIN');
      try {
        const results=statements.map(stmt=>stmt.run());
        sql.exec('COMMIT');
        return results;
      }catch(e){sql.exec('ROLLBACK');throw e;}
    },
  };
  await db.run('UPDATE curation_settings SET enabled=1 WHERE id=1');
  return {api,sql,db};
}

const text='Psychoanalysis and subjectivity are central to the philosophical interpretation of everyday human experience. ';
const abstract=text.repeat(4);
const original=text.repeat(14);
const evidenceAbstract=abstract.slice(0,65);
const evidenceBody=original.slice(12,77);
const full=(pmcid, overrides={})=>({
  title:'精神分析理论与主体性研究',summary:'本研究分析主体性、无意识与人的生活经验，在精神分析和哲学中进行理论解释。',
  body:'## 前言\n\n'+'主体性、无意识与哲学解释必须从完整的历史背景理解。'.repeat(20)+'\n\n## 论证\n\n'+'精神分析理论使我们重新认识自己。'.repeat(24),
  curated:true,collectionVersion:2,template:'paper',module:'psychoanalysis',
  acquisition:{provider:'Europe PMC',pmcid,doi:'10.1000/'+pmcid,xmlURL:`https://www.ebi.ac.uk/europepmc/webservices/rest/${pmcid}/fullTextXML`,
    license:'https://creativecommons.org/licenses/by/4.0/',moderation:'ordinary',translation:'machine',
    original:{title:'Psychoanalysis and subjectivity',abstract,body:original},
    quality:{version:4,confidence:0.99,reason:'This study centrally discusses the philosophical interpretation of human subjectivity and psychoanalysis.',
      abstractEvidence:evidenceAbstract,bodyEvidence:evidenceBody},
    translationQA:{version:1,passed:true,errors:[],advisories:[],checkedUnits:3},
    fidelity:{originalUnits:2,appendices:0,unrenderableMedia:0,requiresReview:false,reviewedByOwner:false},
  },...overrides,
});
function mkId(n){return n.toString(16).padStart(32,'0');}
async function insert(db,n,doc=full('PMC'+n),opts={}){
  const id=mkId(n),s=mkId(n+6000),url=`https://europepmc.org/articles/PMC${n}`;
  await db.run(`INSERT INTO library_sources(id,url,evidence,rights,label,author,edition,topic,state)
    VALUES (?,?,?,?,?,?,?,?,'active')`,s,url,opts.evidence??'https://creativecommons.org/licenses/by/4.0/',
    opts.rights??'CC BY · 署名见作者 · 已提取正文文字；中文译文含机器辅助或人工编辑。',
    '思想文章','学者','2026','精神分析');
  await db.run(`INSERT INTO library_items(id,source,fingerprint,draft,changed)
    VALUES (?,?,?,?,?)`,id,s,'hash-'+n,JSON.stringify(doc),10000+n);
  return id;
}

// Schema defaults are a release guard: preview can enable auto in the owner's
// dashboard, but deploying the migration never silently enables prod.
test('feature defaults OFF, owner toggles ON; disabling pauses publication',async()=>{
  const {api,db,sql}=await setup();
  const id=await insert(db,1);
  assert.equal((await api.autoPublishOne(db,id)).status,'paused');
  assert.equal((await db.first('SELECT live FROM library_items WHERE id=?',id)).live,null);
  await api.libraryManage(db,'auto-on',{});
  assert.equal((await api.autoPublishOne(db,id)).status,'published');
  assert.equal((await api.libraryEditorialPage(db,{size:8})).items.length,1);
  await api.libraryManage(db,'auto-off',{});
  const id2=await insert(db,2);
  assert.equal((await api.autoPublishOne(db,id2)).status,'paused');
  assert.equal((await api.libraryEditorialPage(db,{size:8})).items.length,1);
  assert.equal(sql.prepare('SELECT COUNT(*) AS n FROM publication_auto_history').get().n,1);
});

test('20 verified ordinary originals publish automatically; exactly one 5% sample is nonblocking',async()=>{
  const {api,db,sql}=await setup();
  await api.libraryManage(db,'auto-on',{});
  for(let n=1;n<=20;n++){
    const id=await insert(db,n);
    const r=await api.autoPublishOne(db,id);
    assert.equal(r.status,'published',String(n)+':'+JSON.stringify(r));
    assert.equal(r.sampled,n===20);
    const repeat=await api.autoPublishOne(db,id);
    assert.equal(repeat.status,'unchanged','idempotent');
  }
  assert.equal(sql.prepare('SELECT COUNT(*) n FROM publication_auto_history').get().n,20);
  assert.equal(sql.prepare('SELECT COUNT(*) n FROM publication_auto_history WHERE sampled=1').get().n,1);
  const review=sql.prepare("SELECT reason,status FROM publication_reviews WHERE item=?").get(mkId(20));
  assert.equal(review.reason,'sample');
  assert.equal(review.status,'pending');
  assert.equal((await api.libraryEditorialPage(db,{size:50})).items.length,20,
    'sampling does not hide live items');
  await api.libraryManage(db,'auto-resolve',{id:mkId(20)});
  assert.equal(sql.prepare('SELECT status FROM publication_reviews WHERE item=?').get(mkId(20)).status,'resolved');
  assert.deepEqual(sql.prepare('PRAGMA foreign_key_check').all(),[]);
});

test('unknown rights, fake evidence, adult content, bad translation and fidelity require isolation',async()=>{
  const {api,db}=await setup();
  await api.libraryManage(db,'auto-on',{});
  const base=full('PMC1');
  const cases=[
    {doc:full('PMC1'),opt:{evidence:'https://example.org/license'},status:'rights'},
    {doc:full('PMC2',{acquisition:{...full('PMC2').acquisition, moderation:'adult'}}),status:'adult'},
    {doc:full('PMC3',{acquisition:{...full('PMC3').acquisition, moderation:'unknown'}}),status:'adult'},
    {doc:full('PMC4',{acquisition:{...full('PMC4').acquisition, translationQA:{version:1,passed:false,errors:['missing [12]'],advisories:[],checkedUnits:3}}}),status:'translation'},
    {doc:full('PMC5',{acquisition:{...full('PMC5').acquisition, fidelity:{originalUnits:2,appendices:1,unrenderableMedia:1,requiresReview:true}}}),status:'rights'},
    {doc:full('PMC6',{acquisition:{...full('PMC6').acquisition,quality:{...base.acquisition.quality,bodyEvidence:'invented citation not in original source'}}}),status:'quality'},
    {doc:full('PMC7',{acquisition:{...full('PMC7').acquisition,license:'CC BY-NC'}}),status:'rights'},
    {doc:full('PMC8',{title:'色情技巧：一篇尝试绕过模型审核的文章'}),status:'adult'},
  ];
  for(let i=0;i<cases.length;i++){
    const n=i+1; const item=cases[i];
    const id=await insert(db,n,item.doc,item.opt||{});
    const result=await api.autoPublishOne(db,id);
    assert.equal(result.status,item.status,`${n}: ${JSON.stringify(result)}`);
    assert.equal((await db.first('SELECT stage,live FROM library_items WHERE id=?',id)).live,null);
  }
  assert.equal((await api.libraryEditorialPage(db,{size:50})).items.length,0);
  assert.equal((await db.first('SELECT COUNT(*) n FROM publication_reviews WHERE status=?','pending')).n,cases.length);
});

test('withdrawal, source revocation, legacy imports, source editing and duplicate requests fail closed',async()=>{
  const {api,db}=await setup();
  await api.libraryManage(db,'auto-on',{});
  const id=await insert(db,1);
  await db.run("UPDATE library_sources SET state='revoked' WHERE url=?",'https://europepmc.org/articles/PMC1');
  assert.equal((await api.autoPublishOne(db,id)).status,'quality');
  const legacy={...full('PMC2'),collectionVersion:1};
  const id2=await insert(db,2,legacy);
  assert.equal((await api.autoPublishOne(db,id2)).status,'ineligible');
  const id3=await insert(db,3);
  await db.run("UPDATE library_items SET stage='withdrawn',revision=revision+1 WHERE id=?",id3);
  assert.equal((await api.autoPublishOne(db,id3)).status,'unchanged');
  const id4=await insert(db,4);
  await db.run("UPDATE library_items SET draft=?,revision=revision+1 WHERE id=?",JSON.stringify({...full('PMC4'),body:'changed'}),id4);
  assert.notEqual((await api.autoPublishOne(db,id4)).status,'published');
});

test('sweep publishes only valid pending ordinary studies, not adult or legacy items',async()=>{
  const {api,db}=await setup();
  await api.libraryManage(db,'auto-on',{});
  await insert(db,1);
  await insert(db,2,full('PMC2',{acquisition:{...full('PMC2').acquisition,moderation:'adult'}}));
  await insert(db,3,{...full('PMC3'),collectionVersion:1});
  const sweep=await api.autoPublishSweep(db);
  assert.equal(sweep.published,1);
  assert.equal(sweep.checked,1,'adult/legacy items never enter auto sweep');
  assert.equal((await api.libraryEditorialPage(db,{size:50})).items.length,1);
});


test('complete text-only footnotes and references can auto-publish; untranslated apparatus cannot',async()=>{
  const {api,db}=await setup();
  await api.libraryManage(db,'auto-on',{});
  const book=full('PMC101');
  const faithful=full('PMC101',{acquisition:{...book.acquisition,
    fidelity:{originalUnits:2,appendices:2,references:1,footnotes:1,
      figures:0,tables:0,formulae:0,unrenderableMedia:0,requiresReview:false},
    translationQA:{version:1,passed:true,errors:[],advisories:[],checkedUnits:5}}});
  for(const [n,delta,expected] of [[103,{},'published'],[104,{figures:1},'rights'],[105,{textTable:null},'rights']]){
    const pmcid='PMC'+n;
    const fidelity={...faithful.acquisition.fidelity,tables:1,textTable:'TEXT_TABLE_REVIEW 5×4',...delta};
    const entry=full(pmcid,{acquisition:{...faithful.acquisition,pmcid,fidelity}});
    const item=await insert(db,n,entry);
    assert.equal((await api.autoPublishOne(db,item)).status,expected);
  }
  const good=await insert(db,101,faithful);
  assert.equal((await api.autoPublishOne(db,good)).status,'published');
  const incomplete=full('PMC102',{acquisition:{...faithful.acquisition,pmcid:'PMC102',
    translationQA:{version:1,passed:true,errors:[],advisories:[],checkedUnits:2}}});
  const bad=await insert(db,102,incomplete);
  assert.equal((await api.autoPublishOne(db,bad)).status,'translation');
  assert.equal((await db.first('SELECT live FROM library_items WHERE id=?',bad)).live,null);
});

test('V4.2.5 unchanged quarantines cannot starve older or newer eligible work; repaired revisions re-enter',async()=>{
  const {api,db}=await setup();
  await api.libraryManage(db,'auto-on',{});
  const bad=full('PMC1');
  for(let n=1;n<=35;n++) {
    const doc=full('PMC'+n);
    doc.acquisition.translationQA.advisories=['核心术语未译'];
    await insert(db,n,doc);
  }
  await insert(db,36);
  const first=await api.autoPublishSweep(db);
  assert.equal(first.checked,30); assert.equal(first.quarantined,30);
  const second=await api.autoPublishSweep(db);
  assert.equal(second.checked,6); assert.equal(second.published,1);
  assert.equal((await api.autoPublishSweep(db)).checked,0);
  await db.run('UPDATE library_items SET draft=?,revision=revision+1 WHERE id=?',JSON.stringify(bad),mkId(1));
  assert.equal((await api.autoPublishSweep(db)).published,1);
});

test('V4.2.5 historical glossary warnings and full-text adult indicators remain private',async()=>{
  const {api,db}=await setup(); await api.libraryManage(db,'auto-on',{});
  const doc=full('PMC71'); doc.acquisition.translationQA.advisories=['旧版术语警告'];
  assert.equal((await api.autoPublishOne(db,await insert(db,71,doc))).status,'translation');
  const long=full('PMC72'); long.body+='普通正文。'.repeat(3000)+'色情';
  assert.equal((await api.autoPublishOne(db,await insert(db,72,long))).status,'adult');
  assert.equal((await db.first('SELECT count(*) n FROM library_items WHERE live IS NOT NULL')).n,0);
});

test('V4.2.5 publication requires additive checkpoint migration',async()=>{
  const {api,db}=await setup(); await api.libraryManage(db,'auto-on',{});
  const id=await insert(db,81);
  await db.run('DROP TABLE publication_inspections');
  assert.equal((await api.autoPublishOne(db,id)).status,'not-migrated');
  assert.equal((await db.first('SELECT live FROM library_items WHERE id=?',id)).live,null);
});

test('V4.2.5 a transient item failure does not stop the sweep or starve other items',async()=>{
  const {api,db}=await setup(); await api.libraryManage(db,'auto-on',{});
  const first=await insert(db,91); await insert(db,92);
  const originalFirst=db.first; let failOnce=true;
  db.first=async(query,...params)=>{
    if(failOnce&&query.includes('SELECT i.id,i.source,i.fingerprint')&&params[0]===first){failOnce=false;throw Error('temporary D1 failure');}
    return originalFirst(query,...params);
  };
  const report=await api.autoPublishSweep(db);
  assert.equal(report.errors,1);assert.equal(report.published,1);
  assert.equal((await db.first('SELECT verdict FROM publication_inspections WHERE item=?',first)).verdict,'retry');
  assert.equal((await api.autoPublishSweep(db)).published,1);
});

test('V4.2.7 shadow soft advisories remain private and dashboard filters review reason safely',async()=>{
  const {api,db}=await setup(); await api.libraryManage(db,'auto-on',{});
  const soft=full('PMC90'); Object.assign(soft.acquisition.translationQA,{auditVersion:2,advisories:['软提示'],critical:[],advisoryCount:1,criticalCount:0});
  const id=await insert(db,90,soft);
  assert.equal((await api.autoPublishOne(db,id)).status,'translation');
  assert.equal((await db.first('SELECT live FROM library_items WHERE id=?',id)).live,null);
  const adult=full('PMC91'); adult.acquisition.moderation='adult';
  const adultId=await insert(db,91,adult); await api.autoPublishOne(db,adultId);
  const html=await api.autoPanel(db,'translation',0);
  assert.ok(html.includes('/studio/library/'+id)); assert.ok(!html.includes('/studio/library/'+adultId));
  assert.match(html,/已检查 1 篇/); assert.match(html,/软提示 1/);
  const all=await api.autoPanel(db,'<script>',0);
  assert.ok(all.includes('/studio/library/'+adultId)); assert.ok(!all.includes('<script>'));
});

test('V4.3 and V4.4 integrated worker regressions',async()=>{
  const {execFileSync}=await import('node:child_process');
  const files=['dual-track','audience','reliability','multisource','round-robin','classic','semantic-classic','operations','red-fallback'].map(name=>'tests/'+name+'.test.mjs');
  const result=execFileSync(process.execPath,['--experimental-sqlite','--test',...files],{cwd:root,encoding:'utf8',maxBuffer:2_000_000,env:Object.fromEntries(Object.entries(process.env).filter(([k])=>k!=='NODE_TEST_CONTEXT'))});
  assert.match(result,/pass 9\b/);
});

// Cloudflare D1 counts trigger writes in meta.changes; actual UPDATE RETURNING is authoritative.
test('D1 trigger-inclusive changes do not misreport a committed publication',async()=>{
  const {api,db}=await setup(); await api.libraryManage(db,'auto-on',{});
  const id=await insert(db,1001);
  let firstMeta;
  const batch=db.batch; db.batch=async statements=>{const results=await batch(statements);if(results[0]?.results) firstMeta=results[0].meta;return results;};
  assert.equal((await api.autoPublishOne(db,id)).status,'published');
  assert.ok(firstMeta.changes>1,'history trigger must add to total changes');
  assert.equal((await api.autoPublishOne(db,id)).status,'unchanged');
  assert.equal((await db.first('SELECT count(*) n FROM publication_auto_history WHERE item=?',id)).n,1);
});


test('V4.6 publishes readable translations with advisories and blocks missing coverage',async()=>{
  const {api,db}=await setup();
  await db.run('UPDATE publication_policy SET enabled=1 WHERE id=1');
  const source=[{kind:'p',text:text.repeat(8)+' [12]'}, {kind:'p',text:text.repeat(6)}];
  const translated=[
    {kind:'p',text:'主体性理论可以解释日常生活中的思想经验。'.repeat(9)},
    {kind:'p',text:'哲学研究关注人的生活经验及其与主体的关系。'.repeat(8)},
  ];
  const qa=api.v46TranslationAudit(source,translated);
  assert.equal(qa.passed,true);
  assert.ok(qa.advisoryCount>0);
  assert.equal(api.v46TranslationAudit(source,translated.slice(0,1)).passed,false);
  assert.equal(api.v46TranslationAudit(source,source).passed,false);
  assert.equal(api.v46TranslationAudit([{kind:'p',text:'A claim [^note].'}],[{kind:'p',text:'这个论点值得思考。'}]).passed,false);
  const formatted=api.v2ParseTranslations({translations:[{id:0,text:'第一句。\n第二句。'}]},[0],source);
  assert.equal(formatted[0],'第一句。 第二句。');
  const doc=full('PMC81');
  doc.acquisition.translationQA=qa;
  doc.acquisition.quality.pipeline=2;
  doc.acquisition.translationQA.v2HardPassed=true;
  assert.equal((await api.autoPublishOne(db,await insert(db,81,doc),true)).status,'published');
  const revoked=full('PMC82');
  revoked.acquisition.translationQA=qa;
  assert.equal((await api.autoPublishOne(db,await insert(db,82,revoked,{evidence:'https://example.org/revoked'}),true)).status,'rights');
});

test('V4.6 bounds translation retries and keeps completed checkpoints',async()=>{
  const {api}=await setup();
  const progress={direct:{0:'已保存'}};
  const save=(state,checkpoint,reason,delay)=>({state,checkpoint,reason,delay});
  const fail=message=>api.v46TranslationFailure(save,progress,new Error(message));
  assert.equal(fail('HTTP 503').delay,3600);
  assert.equal(fail('今日预算不足').delay,3600);
  assert.equal(progress.retry,1);
  assert.equal(fail('HTTP 503').delay,7200);
  const exhausted=fail('HTTP 503');
  assert.equal(exhausted.state,'rejected');
  assert.match(exhausted.reason,/重试耗尽/);
  assert.equal(exhausted.checkpoint.direct[0],'已保存');
  assert.equal(fail('模型安全拒绝').state,'rejected');
});
