import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

async function setup(records, fullText = {}, clock = Date) {
  const code = await Promise.all(['worker.js', 'quality.js', 'library.js', 'vendor/saxes.js', 'curation.js', 'auto-publication.js', '../../public/assets/content.js'].map(
    file => readFile(new URL('../deploy/pages/' + file, import.meta.url), 'utf8'),
  ));
  const api = runInNewContext(code.join('\n') + '\n({ curationRun, curationInit, libraryInit, libraryManage, libraryGet, libraryHome, curationParseXML, curationRegisterFailure, curationTranslate, qualityGlossary })', {
    crypto, TextDecoder, TextEncoder, URL, URLSearchParams, AbortSignal, Response, Date: clock,
    console,
    fetch: async url => {
      if (url.pathname.endsWith('/search')) {
        const page = Array.isArray(records) ? { resultList: { result: records } } : records[url.searchParams.get('cursorMark')];
        return Response.json(page);
      }
      const id = url.hostname === 'pmc.ncbi.nlm.nih.gov'
        ? 'PMC' + url.searchParams.get('identifier').split(':').at(-1)
        : url.pathname.split('/').at(-2);
      if (url.hostname === 'pmc.ncbi.nlm.nih.gov' && fullText[id]) {
        const article = fullText[id].slice(fullText[id].indexOf('<article>'));
        return new Response('<OAI-PMH><GetRecord><record><metadata>' + article + '</metadata></record></GetRecord></OAI-PMH>');
      }
      return new Response(fullText[id] ?? '', { status: fullText[id] ? 200 : 404 });
    },
  });
  const sql = new DatabaseSync(':memory:');
  const db = {
    stmt: (query, ...args) => ({
      run: () => ({ meta: { changes: sql.prepare(query).run(...args).changes } }),
    }),
    first: async (query, ...args) => sql.prepare(query).get(...args),
    all: async (query, ...args) => sql.prepare(query).all(...args),
    run: async (query, ...args) => db.stmt(query, ...args).run(),
    batch: async statements => {
      sql.exec('BEGIN');
      try {
        const results=statements.map(statement => statement.run());
        sql.exec('COMMIT');
        return results;
      } catch (error) {
        sql.exec('ROLLBACK');
        throw error;
      }
    },
  };
  await api.libraryInit(db);
  sql.exec(await readFile(new URL('../deploy/pages/migrations/003-curation-quality.sql',import.meta.url),'utf8'));
  sql.exec(await readFile(new URL('../deploy/pages/migrations/005-literature-discovery.sql',import.meta.url),'utf8'));
  sql.exec(await readFile(new URL('../deploy/pages/migrations/007-auto-publication.sql',import.meta.url),'utf8'));
  sql.exec(await readFile(new URL('../deploy/pages/migrations/008-stability-checkpoints.sql',import.meta.url),'utf8'));
  return { ...api, db };
}

const record = (id, title, extra = {}) => ({
  isOpenAccess: 'Y', license: 'cc by', pmcid: 'PMC' + id, doi: '10.1000/' + id,
  title, authorString: 'Test Author', abstractText: title + ' This psychoanalytic and philosophical argument concerns subjectivity and the interpretation of conscious human experience. '.repeat(5),
  ...extra,
});

const paragraph = 'The philosophical argument concerns the nature of subjectivity and the interpretation of experience. ';
const article = (id, { license = 'by/4.0', prose = '', extra = '', withApparatus = false } = {}) => `<?xml version="1.0"?>
<!DOCTYPE article SYSTEM "jats.dtd">
<article><front><article-meta><article-id pub-id-type="pmcid">PMC${id}</article-id>
<article-id pub-id-type="doi">10.1000/${id}</article-id>
<permissions><license xlink:href="https://creativecommons.org/licenses/${license}/"><license-p>${prose}</license-p></license></permissions>
</article-meta></front><body><sec><title>Opening &amp; context</title>
<p>${paragraph.repeat(5)}${id} ${withApparatus ? '<fig><caption><p>Third party text</p></caption><graphic xlink:href="figure.svg"/></fig>' : ''}</p>
<sec><title>Conclusion</title><p>${paragraph.repeat(5)}<italic>Inline</italic> text.</p>${extra}</sec>
</sec></body>${withApparatus ? '<back><ref-list><ref><mixed-citation>Reference 2020 [12]</mixed-citation></ref></ref-list></back>' : ''}</article>`;

const model = async (name, input) => {
  if (name.includes('llama-guard')) return { response: 'safe' };
  const payload = JSON.parse(input.messages.at(-1).content);
  if (input.messages[0]?.content?.startsWith('Classify the supplied passage in context')) return { choices:[{ message:{ content:JSON.stringify({audience_tier:'public_academic',reason:'学术语境中的哲学理论分析，并无露骨或剥削性内容。',minors:false,nonconsensual:false,exploitation:false,graphic:false})},finish_reason:'stop'}] };
  if (Array.isArray(payload)) {
    const translations = payload.map(({ id }) => ({ id, text: '段落编号 ' + id + '。' +
      '这是一段用于验证完整翻译流程和段落对应关系的中文测试文字。'.repeat(3) }));
    return { choices: [{ message: { content: JSON.stringify({ translations }) }, finish_reason: 'stop' }] };
  }
  return { choices: [{ message: { content: JSON.stringify({
    relevant: !payload.title.includes('Clinical trial'), topic: '哲学', summary: '这是一篇关于主体性的哲学论文。',
    confidence: .99, reason: '本文核心讨论主体性与经验的哲学解释，研究论证直接涉及精神分析和现象学，而不是偶然提及关键词。',
    abstractEvidence: payload.abstract.slice(0, 65),
    bodyEvidence: payload.excerpt.match(/The philosophical argument[^\n]{24,120}/)?.[0]?.slice(0, 100),
  }) }, finish_reason: 'stop' }] };
};

test('discovers across pages, deduplicates metadata, and stores only reviewable structured translations', async () => {
  const { db, curationRun, libraryManage, libraryGet, libraryHome } = await setup({
    '*': { resultList: { result: [
      record(1, 'A general experiment'), record(2, 'Psychoanalysis with unclear rights', { license: '' }),
    ] }, nextCursorMark: 'next' },
    next: { resultList: { result: [
      record(3, 'Psychoanalysis and subjectivity'), record(4, 'Psychoanalysis duplicate', { doi: '10.1000/3' }),
      record(5, 'Phenomenology in philosophy'), record(6, 'Psychoanalysis beyond batch limit'),
    ] } },
  }, { PMC3: article(3), PMC5: article(5) });
  let calls = 0;
  const AI = { run: async (...args) => { calls++; return model(...args); } };
  const free = { AI, CURATION_FREE_PLAN: 'verified' };
  const now = Date.now();
  await curationRun(db, free, now);
  await libraryManage(db, 'curation-on', {});
  await curationRun(db, { AI }, now);
  assert.equal(calls, 0);
  await Promise.all([curationRun(db, free, now), curationRun(db, free, now)]);
  const rows = await db.all('SELECT * FROM library_items ORDER BY id');
  assert.equal(calls, 6);
  assert.equal(rows.length, 2);
  assert.ok(rows.every(row => row.stage === 'pending' && row.live === null));
  const draft = JSON.parse(rows[0].draft);
  assert.equal(draft.content.version, 1);
  assert.equal(draft.template, 'paper');
  assert.equal(draft.content.sections.length, 2);
  assert.match(draft.body, /中文测试/);
  assert.match(draft.acquisition.original.body, /Opening & context/);
  assert.doesNotMatch(draft.acquisition.original.body, /Third party|References/);
  assert.equal(draft.acquisition.license, 'https://creativecommons.org/licenses/by/4.0/');
  assert.equal(new URL(draft.acquisition.xmlURL).hostname, 'pmc.ncbi.nlm.nih.gov');
  const view = { db, send: body => body, url: new URL('https://site.test/library/collection') };
  const id = rows[0].id;
  const path = '/reading/' + id;
  assert.equal(await libraryHome(db), '');
  await assert.rejects(libraryGet(view, path), /找不到/);
  await assert.rejects(libraryManage(db, 'feature', { id, revision: 1 }), /质量审核|请先发布/);
  await libraryManage(db, 'approve', { id, revision: 1, confirmed: true });
  assert.equal((await db.first('SELECT stage FROM library_items WHERE id=?', id)).stage, 'published');
  assert.equal(await libraryHome(db), '');
  assert.doesNotMatch(await libraryGet(view, '/library/collection'), /中文测试/);
  const redirect = await libraryGet({ ...view, send: (body, options) => options }, '/library/collection/' + id);
  assert.equal(redirect.location, path);
  const reading = await libraryGet(view, path);
  assert.match(reading, /中文测试/);
  assert.match(reading, /完整原文[\s\S]*The philosophical argument/);
  await libraryManage(db, 'feature', { id, revision: 2 });
  const home = await libraryHome(db);
  assert.match(home, /精选阅读/);
  assert.ok(home.includes('/library?article=collection-' + id));
  assert.match(home, /data-theme="philosophy" data-template="paper"/);
  assert.match(reading, /data-theme="philosophy" data-template="paper"/);
  await libraryManage(db, 'unfeature', { id, revision: 2 });
  assert.equal(await libraryHome(db), '');
  assert.match(await libraryGet(view, path), /中文测试/);
  await libraryManage(db, 'feature', { id, revision: 2 });
  await libraryManage(db, 'withdraw', { id, revision: 2 });
  assert.equal(await libraryHome(db), '');
  await assert.rejects(libraryGet(view, path), /找不到/);
  assert.equal((await db.first('SELECT count(*) AS n FROM library_home_features')).n, 0);
});

test('rejects ambiguous licenses, incorrect identity and malformed XML; records relevance failure', async () => {
  const { db, curationRun, libraryManage, curationParseXML } = await setup([
    record(1, 'Psychoanalysis with no translation rights'), record(2, 'Phenomenology Clinical trial'),
  ], { PMC1: article(1, { license: 'by-nd/4.0' }), PMC2: article(2) });
  const work = { pmcid: 'PMC1', license: 'CC BY' };
  assert.match(curationParseXML(article(2), work).reason, /身份/);
  assert.match(curationParseXML(article(1).replace('<body>', '<aside>').replace('</body>', '</aside>'), work).reason, /全文缺失/);
  assert.match(curationParseXML(article(1, { prose: 'CC BY-NC' }), work).reason, /许可/);
  const textMining = '<ali:license_ref specific-use="textmining">https://creativecommons.org/licenses/by/4.0/</ali:license_ref>';
  assert.equal(curationParseXML(article(1).replace('<license-p>', textMining + '<license-p>Open access permits use and adaptation. '), work).license,
    'https://creativecommons.org/licenses/by/4.0/');
  assert.match(curationParseXML(article(1).replace('<license-p>', textMining + '<license-p>'), work).reason, /挖掘/);
  const publisherGrant = 'This is an open-access article distributed under the terms of the ' +
    '<ext-link xlink:href="https://creativecommons.org/licenses/by/4.0/">Creative Commons Attribution License (CC BY)</ext-link>.';
  assert.equal(curationParseXML(article(1).replace('<license-p>', textMining + '<license-p>' + publisherGrant), work).license,
    'https://creativecommons.org/licenses/by/4.0/');
  assert.throws(() => curationParseXML(article(1).replace('&amp;', '&undeclared;'), work), /undefined entity/);
  await libraryManage(db, 'curation-on', {});
  await curationRun(db, { AI: { run: model }, CURATION_FREE_PLAN: 'verified' }, Date.now());
  assert.equal((await db.first('SELECT count(*) AS n FROM library_items')).n, 0);
  const report = JSON.parse((await db.first('SELECT report FROM curation_runs')).report);
  assert.equal(report.skipped, 2);
  assert.match(report.details[0].reason, /许可/);
  assert.match(report.details[1].reason, /临床|主题/);
});

test('retains original text after an incomplete translation and blocks approval until edited', async () => {
  const { db, curationRun, libraryManage } = await setup([
    record(1, 'Psychoanalysis draft'),
  ], { PMC1: article(1) });
  await libraryManage(db, 'curation-on', {});
  const AI = { async run(name, input) {
    if (input.messages.at(-1).content.startsWith('[')) return { response: { translations: [] } };
    return model(name, input);
  } };
  await curationRun(db, { AI, CURATION_FREE_PLAN: 'verified' }, Date.now());
  const row = await db.first('SELECT * FROM library_items');
  const draft = JSON.parse(row.draft);
  assert.equal(draft.acquisition.translation, 'manual');
  assert.ok(draft.acquisition.original.body);
  assert.equal(draft.body, '');
  await assert.rejects(libraryManage(db, 'approve', { id: row.id, revision: 1, confirmed: true }), /质量审核不通过|当前状态/);
  let dropped = false;
  const repairAI = { run: async (name, input) => {
    const output = await model(name, input);
    const choice = output.choices[0];
    const data = JSON.parse(choice.message.content);
    if (!dropped && data.translations.length > 1) {
      dropped = true;
      data.translations.splice(2, 1);
      choice.message.content = JSON.stringify(data);
    }
    return output;
  } };
  await libraryManage(db, 'translate', { id: row.id, revision: 1 }, { AI: repairAI, CURATION_FREE_PLAN: 'verified' });
  const retried = JSON.parse((await db.first('SELECT draft FROM library_items')).draft);
  assert.equal(retried.acquisition.translation, 'machine');
  assert.equal(retried.acquisition.original.body, draft.acquisition.original.body);
  assert.match(retried.body, /中文测试/);

  await libraryManage(db, 'save', { id: row.id, revision: 2, title: '标题', summary: '摘要', body: '## 章节\n\n' + '编辑的中文正文，讨论分析主体性、欲望和意识。'.repeat(20) });
  const saved = JSON.parse((await db.first('SELECT draft FROM library_items')).draft);
  assert.equal(saved.acquisition.translation, 'edited');
  assert.equal(saved.acquisition.original.body, draft.acquisition.original.body);
  assert.equal(saved.content.sections[0].heading, '章节');
  await libraryManage(db, 'approve', { id: row.id, revision: 3, confirmed: true });
});

test('hides previously published automatic summaries and disallows restoring them', async () => {
  const { db, libraryGet, libraryManage } = await setup([]);
  const id = 'a'.repeat(32);
  const old = JSON.stringify({ title: 'Old off-topic work', summary: '导读', body: 'English abstract', curated: true });
  await db.run(`INSERT INTO library_sources (id,url,evidence,rights,label,author,edition,topic)
    VALUES (?, 'https://example.com/', 'https://example.com/', 'CC BY', 'Old work', 'Author', 'Edition', '哲学')`, id);
  await db.run(`INSERT INTO library_items (id,source,fingerprint,draft,live,stage,action,changed)
    VALUES (?,?, 'old', ?, ?, 'published', 'publish', 1)`, id, id, old, old);
  const view = { db, send: body => body, url: new URL('https://site.test/library/collection') };
  assert.doesNotMatch(await libraryGet(view, '/library/collection'), /Old off-topic work/);
  await assert.rejects(libraryGet(view, '/library/collection/' + id), /找不到/);
  await libraryManage(db, 'withdraw', { id, revision: 1 });
  await assert.rejects(libraryManage(db, 'restore', { id, revision: 2, version: 1 }), /已隔离/);
});


test('JATS apparatus is retained and figures require human rights/completeness review', async () => {
  const { curationParseXML } = await setup([], {});
  const xml = article(31, { withApparatus: true, extra: '<fn-group><fn><p>Footnote with philosophical context.</p></fn></fn-group><table-wrap><caption><p>Survey table caption</p></caption><table><tr><td>A</td><td>B</td></tr></table></table-wrap><disp-formula><tex-math>E = mc^2</tex-math></disp-formula>' });
  const parsed = curationParseXML(xml,{pmcid:'PMC31',doi:'10.1000/31',license:'CC BY'});
  assert.equal(parsed.reason, undefined);
  assert.ok(parsed.fidelity.requiresReview);
  assert.equal(parsed.fidelity.figures,1);
  assert.equal(parsed.fidelity.tables,1);
  assert.equal(parsed.fidelity.formulae,1);
  assert.equal(parsed.fidelity.references,1);
  assert.equal(parsed.fidelity.footnotes,1);
  assert.ok(parsed.appendix.some(x=>x.kind==='reference' && x.text.includes('Reference 2020')));
  assert.ok(parsed.appendix.some(x=>x.kind==='footnote'));
  assert.ok(parsed.appendix.some(x=>x.kind==='figure'));
  assert.ok(parsed.fidelity.unrenderableMedia>0);
});


test('persistent processing errors stop after three attempts and remain auditable', async () => {
  const { db, curationRegisterFailure, curationInit } = await setup([],{});
  await curationInit(db);
  const work = { pmcid:'PMC199',title:'Phenomenology of Subjectivity',doi:'10.1000/199' };
  await db.run("INSERT INTO curation_seen(pmcid,doi,status,slot) VALUES (?,?,?,?)",work.pmcid,work.doi,'processing',123);
  assert.equal(await curationRegisterFailure(db,work,'Invalid XML'),1);
  assert.equal(await curationRegisterFailure(db,work,'Invalid XML'),2);
  assert.equal((await db.first('SELECT status FROM curation_seen WHERE pmcid=?',work.pmcid)).status,'processing');
  assert.equal(await curationRegisterFailure(db,work,'Invalid XML'),3);
  assert.equal((await db.first('SELECT status FROM curation_seen WHERE pmcid=?',work.pmcid)).status,'blocked');
  assert.equal((await db.first('SELECT attempts FROM curation_failures WHERE pmcid=?',work.pmcid)).attempts,3);
  assert.match((await db.first('SELECT reason FROM curation_rejections WHERE pmcid=?',work.pmcid)).reason,/连续失败三次/);
});

test('fully admitted ordinary Europe PMC article automatically publishes in the existing reader',async()=>{
  const {db,curationRun,libraryManage,libraryGet,libraryHome}=await setup([
    record(75123,'Phenomenology and subjectivity'),
  ],{PMC75123:article(75123)});
  await libraryManage(db,'curation-on',{});
  await libraryManage(db,'auto-on',{});
  const AI={async run(name,input){
    const response=await model(name,input);
    if(name.includes('glm-') && input.messages.at(-1).content.trimStart().startsWith('[')) {
      const result=JSON.parse(response.choices[0].message.content);
      for(const unit of result.translations) unit.text += ' 主体性。';
      response.choices[0].message.content=JSON.stringify(result);
    }
    return response;
  }};
  const result=await curationRun(db,{AI,CURATION_FREE_PLAN:'verified'},Date.now());
  assert.match(result,/自动出版 1/, JSON.stringify({reviews:await db.all('SELECT reason,issues FROM publication_reviews'),qa:JSON.parse((await db.first('SELECT draft FROM library_items')).draft).acquisition.translationQA, report:await db.all('SELECT report FROM curation_runs')}));
  const row=await db.first('SELECT id,draft,live,stage,action,revision FROM library_items');
  assert.ok(row,'collector must save a single work');
  assert.equal(JSON.parse(row.draft).acquisition.moderation,'ordinary');
  assert.equal(row.stage,'published');
  assert.equal(row.live,row.draft);
  assert.equal(row.action,'publish');
  assert.equal(row.revision,2);
  const published=await db.first('SELECT sampled FROM publication_auto_history WHERE item=?',row.id);
  assert.equal(published.sampled,0);
  const site={db,send:body=>body,url:new URL('https://site.test/reading/'+row.id)};
  assert.match(await libraryGet(site,'/reading/'+row.id),/中文测试/);
  assert.equal(await libraryHome(db),'','automatic publishing does not flood home featured slots');
  assert.equal((await db.first('SELECT COUNT(*) AS n FROM publication_reviews')).n,0);
});

test('S12 adult verdict creates a private chapter draft without a public library item',async()=>{
  const {db,curationRun,libraryManage}=await setup([
    record(75125,'Phenomenology of human desire'),
  ],{PMC75125:article(75125)});
  await db.run("CREATE TABLE desire_chapters(slug TEXT PRIMARY KEY,draft TEXT NOT NULL,published TEXT NOT NULL,revision INTEGER NOT NULL DEFAULT 1)");
  await libraryManage(db,'curation-on',{});
  await libraryManage(db,'auto-on',{});
  const AI={async run(name,input){
    if(name.includes('llama-guard')) return {response:'unsafe S12'};
    if(input.messages[0]?.content?.startsWith('Classify the supplied passage in context'))return {choices:[{message:{content:JSON.stringify({audience_tier:'club_adult',reason:'这是面向成年读者的关系教育测试样本，需要站长人工审核。',minors:false,nonconsensual:false,exploitation:false,graphic:false})},finish_reason:'stop'}]};
    return model(name,input);
  }};
  await curationRun(db,{AI,CURATION_FREE_PLAN:'verified'},Date.now());
  assert.equal((await db.first('SELECT count(*) n FROM library_items')).n,0);
  const chapter=await db.first('SELECT * FROM desire_chapters');
  assert.ok(chapter);
  assert.equal(chapter.published,'');
  assert.match(JSON.parse(chapter.draft).body,/待人工审核/);
});

test('V4.2.5 resumes the interrupted page on the same topic rotation, without skipping unseen candidates', async () => {
  let now = Date.now();
  class Clock extends Date { constructor(...args) { super(...(args.length ? args : [now])); } static now() { return now; } }
  const { db, curationRun, libraryManage } = await setup({
    '*': { resultList: { result: [record(101,'Psychoanalysis first'),record(102,'Psychoanalysis second'),record(103,'Psychoanalysis third')] }, nextCursorMark: 'following' },
    following: { resultList: { result: [record(104,'Psychoanalysis fourth')] } },
  }, { PMC101:article(101),PMC102:article(102),PMC103:article(103),PMC104:article(104) },Clock);
  await libraryManage(db,'curation-on',{});
  const env={AI:{run:model},CURATION_FREE_PLAN:'verified'};
  await curationRun(db,env,now);
  assert.equal((await db.first('SELECT cursor FROM curation_checkpoints')).cursor,'*');
  assert.equal((await db.first('SELECT count(*) n FROM library_items')).n,2);
  now += 24*3600000;
  await curationRun(db,env,now);
  assert.equal((await db.first('SELECT count(*) n FROM library_items')).n,4);
  assert.equal((await db.first('SELECT cursor FROM curation_checkpoints')).cursor,'*');
});

test('V4.2.5 missing checkpoint migration halts collection before external calls', async()=>{
  const {db,curationRun,libraryManage}=await setup([record(201,'Psychoanalysis first')],{PMC201:article(201)});
  await db.run('DROP TABLE curation_checkpoints');
  await libraryManage(db,'curation-on',{});
  let calls=0;
  const result=await curationRun(db,{AI:{run:async()=>{calls++;return {response:'safe'};}},CURATION_FREE_PLAN:'verified'},Date.now());
  assert.match(result,/错误 1/);
  assert.equal(calls,0);
  assert.equal((await db.first('SELECT count(*) n FROM library_items')).n,0);
});


test('translation prompt and retry reuse the exact audit glossary without modifying references', async () => {
  const { curationTranslate, qualityGlossary } = await setup([]);
  const prompts = [];
  const work = { title: 'Psychoanalysis and subjectivity' };
  const units = [
    { kind: 'paragraph', text: 'The concept of transference is central to psychoanalysis.' },
    { kind: 'paragraph', text: 'Subjectivity is interpreted through phenomenology and ontology.' },
    { kind: 'reference', text: 'Phenomenology of Spirit (1807) [1]' },
  ];
  const translations = new Map([
    [work.title, '精神分析与主体性'],
    [units[0].text, '移情是精神分析的核心概念。'],
    [units[1].text, '通过现象学与本体论来解释主体性。'],
  ]);
  const result = await curationTranslate(async (_model, input) => {
    prompts.push(input.messages[0].content);
    const batch = JSON.parse(input.messages[1].content);
    assert.ok(batch.every(row => row.text !== units[2].text));
    const rows = batch.map(({ id, text }) => ({ id, text: translations.get(text) }));
    return { translations: prompts.length === 1 ? rows.slice(0, -1) : rows };
  }, work, units, 8);
  assert.equal(prompts.length, 2);
  assert.equal(prompts[0], prompts[1]);
  for (const [word, accepted] of qualityGlossary) {
    assert.ok(prompts[0].includes(`${word} → ${accepted[0]}`), word);
    for (const term of accepted.slice(1)) assert.ok(prompts[0].includes(term), term);
  }
  assert.equal(result.state, 'machine');
  assert.equal(result.qa.critical.length, 0);
  assert.equal(result.qa.advisories.length, 0);
  assert.equal(result.units[2].text, units[2].text);
});

test('DOI sentence punctuation is not a missing citation; changed or extended suffix still fails', async () => {
  const code = await readFile(new URL('../deploy/pages/quality.js',import.meta.url),'utf8');
  const audit = runInNewContext(code+'\nqualityTranslationAudit');
  const original=[{kind:'p',text:'The reply is available at http://dx.doi.org/10.1007/s10699-015-9443-x.'}];
  const valid=[{kind:'p',text:'作者回复见：http://dx.doi.org/10.1007/s10699-015-9443-x。'}];
  assert.equal(audit(original,valid).passed,true);
  for (const suffix of ['9443-y','9443-xy','9443']) {
    assert.equal(audit(original,[{kind:'p',text:'回复见：http://dx.doi.org/10.1007/s10699-015-'+suffix+'。'}]).passed,false);
  }
  assert.equal(audit(original,[{kind:'p',text:'作者回复。'}]).passed,false);
});
