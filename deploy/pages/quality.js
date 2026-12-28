// Schema is independently migratable through 003-curation-quality.sql and 004-catalog-index.sql.
const curationQualitySchema = [
  `CREATE TABLE IF NOT EXISTS curation_rejections (
    pmcid TEXT PRIMARY KEY,doi TEXT,title TEXT NOT NULL,stage TEXT NOT NULL,
    reason TEXT NOT NULL,checked INTEGER NOT NULL,
    CHECK(length(title)<=200),CHECK(length(reason)<=260))`,
  'CREATE INDEX IF NOT EXISTS curation_rejections_recent ON curation_rejections(checked DESC,pmcid)',
  'CREATE INDEX IF NOT EXISTS library_items_stage_recent ON library_items(stage,changed DESC)',
  'CREATE INDEX IF NOT EXISTS library_items_public_scan ON library_items(stage,changed DESC,id ASC) WHERE live IS NOT NULL',
];
/* ALETHEIA V4.1 Phase 4: deterministic gates; no implicit publishing or UI mutations.
 * The model's decision is *one* signal, never a publication authorization.
 */
const qualityPolicyVersion = 4;
const qualityDomains = Object.freeze({
  psychoanalysis: /\b(?:psychoanaly\w*|psychodynamic\w*|freudian|lacanian|unconscious|transference|countertransference)\b/i,
  existentialism: /\b(?:phenomenolog\w*|existentialis\w*|heidegger|husserl|merleau[- ]ponty|ontology|embodiment)\b/i,
  idealism: /\b(?:kantian|hegelian|german idealism|epistemolog\w*|rationalism|cartesian)\b/i,
  poststructural: /\b(?:post[- ]?structural\w*|deconstruct\w*|critical theory|foucault|derrida|deleuze|power and knowledge)\b/i,
  eastern: /\b(?:buddhist philosophy|daoist|taoist|confucian\w*|zen philosophy|vedanta)\b/i,
  classical: /\b(?:platonic|aristotelian|stoic philosophy|ancient greek philosophy|plato|aristotle|stoicism|virtue ethics|ethics|philosophy|subjectiv\w*|consciousness|selfhood|hermeneutic\w*)\b/i,
});
const qualityClinicalIndicators = [
  /\b(?:randomi[sz]ed|double[- ]blind|placebo[- ]controlled|cross[- ]sectional|cohort study)\b/i,
  /\b(?:patients?|clinical trial|case[- ]control|surgery|treatment efficacy|therapeutic intervention)\b/i,
  /\b(?:biomarkers?|blood samples?|genome|fMRI|neuroimaging|PET scans?)\b/i,
  /\b(?:statistically significant|p\s*[<=>]\s*0\.0\d|odds ratio|hazard ratio)\b/i,
];
function qualityModule(topic, title = '', abstract = '') {
  if (topic === '精神分析') return 'psychoanalysis';
  const keys = ['psychoanalysis', 'existentialism', 'idealism', 'poststructural', 'eastern'];
  for (const text of [title.slice(0, 1000), abstract.slice(0, 11000)]) {
    const key = keys.find(key => qualityDomains[key].test(text));
    if (key) return key;
    if (/\b(?:plato|platonic|aristotle|aristotelian|stoicism|stoic philosophy|ancient greek philosophy)\b/i.test(text)) return 'classical';
  }
  return 'classical';
}
function qualityText(value) {
  return typeof value === 'string' ? value.replace(/\s+/gu, ' ').trim() : '';
}
function qualityInitialScope(work) {
  const title = qualityText(work.title);
  const abstract = qualityText(work.abstract);
  if (!title || abstract.length < 100) return '主题证据不足';
  const domain = Object.values(qualityDomains).some(pattern => pattern.test(title));
  const conceptual = Object.values(qualityDomains).filter(pattern => pattern.test(abstract)).length;
  const clinical = qualityClinicalIndicators.filter(pattern => pattern.test(title + ' ' + abstract)).length;
  if (clinical >= 2 || (clinical && /\b(?:trial|efficacy|patients?|clinical|treatment|diagnostic)\b/i.test(title))) {
    return '主要贡献为临床、实验或医学研究';
  }
  if ((!domain && (conceptual < 2 || clinical > 0)) || conceptual < 1) return '主题关键词仅偶然提及';
  return null;
}
const qualityScopePolicy = 'scope-evidence-v1';
function qualityVerifyEvidence(work, units, result, scope=false) {
  const reason = qualityText(result?.reason);
  const abstractQuote = qualityText(result?.abstractEvidence);
  const bodyQuote = qualityText(result?.bodyEvidence);
  const excerpt = units.slice(0, 8).map(unit => unit.text).join(' ');
  const match = (quote, source) => quote.length >= 24 && quote.length <= 240 &&
    qualityText(source).toLowerCase().includes(quote.toLowerCase());
  if (result?.relevant !== true || reason.length < 24 || reason.length > 500 ||
      !match(abstractQuote, work.abstract) || !match(bodyQuote, excerpt) ||
      abstractQuote.toLowerCase() === bodyQuote.toLowerCase()) return null;
  return { version: qualityPolicyVersion, ...(scope?{policy:qualityScopePolicy}:{confidence:result.confidence}), reason,
    abstractEvidence: abstractQuote, bodyEvidence: bodyQuote,
    selectedModule: qualityModule(result.topic, work.title, work.abstract) };
}
function qualityEvidence(work, units, result) {
  if(!Number.isFinite(result?.confidence)||result.confidence<0.9||result.confidence>1)return null;
  return qualityVerifyEvidence(work,units,result);
}
function qualityScopeEvidence(work,units,result) {
  return qualityVerifyEvidence(work,units,result,true);
}
function qualityMediaHold(f){
  if(!f)return false;
  if(f.requiresReview||f.figures||f.formulae||f.unrenderableMedia)return true;
  if(!f.tables&&!f.textTable)return false;
  return !(f.tables===1&&f.figures===0&&f.formulae===0&&f.unrenderableMedia===0&&
    f.requiresReview===false&&/^TEXT_TABLE_REVIEW [1-9]\d*×[1-9]\d*$/.test(f.textTable));
}
function qualityInspection(doc, source = {}) {
  if(!audiencePublic(doc))return {ok:false,issues:['非公开受众内容不得进入公开馆藏'],curated:doc?.curated===true};
  if(doc?.acquisition?.license_mode==='digest')return digestInspection(doc,source);
  const issues = [];
  const curated = doc?.curated === true;
  const sourceURL = source.url || doc?.acquisition?.xmlURL || '';
  if (!doc || !qualityText(doc.title) || !qualityText(doc.summary)) issues.push('缺少标题或摘要');
  if (sourceURL && !/^https:\/\//i.test(sourceURL)) issues.push('来源协议未经核验');
  if (curated) {
    if (doc.collectionVersion !== 2) issues.push('旧版采集数据尚未隔离修订');
    const acquisition = doc.acquisition ?? {};
    if (!['machine', 'edited'].includes(acquisition.translation)) issues.push('中文全文尚未翻译完成');
    if (!/^https:\/\/creativecommons\.org\/licenses\/by\/4\.0\/$|^https:\/\/creativecommons\.org\/publicdomain\/zero\/1\.0\/$|^CC(?:0| BY)$/i.test(acquisition.license ?? '')) issues.push('来源许可信息不完整');
    if (qualityText(acquisition.original?.body).length < 700) issues.push('原文缺少可验证的全文');
    const translated = qualityText(doc.body);
    if (translated.length < 250 || (translated.match(/\p{Script=Han}/gu) ?? []).length < 80) issues.push('译文过短或不完整');
    const evidenceCheck=acquisition.quality?.policy===qualityScopePolicy?qualityScopeEvidence:qualityEvidence;
    if (!evidenceCheck(acquisition.original ?? {}, [{ text: acquisition.original?.body || '' }], {
      relevant: true, confidence: acquisition.quality?.confidence,
      reason: acquisition.quality?.reason,
      abstractEvidence: acquisition.quality?.abstractEvidence,
      bodyEvidence: acquisition.quality?.bodyEvidence,
    })) issues.push('缺少可追溯的双重主题证据');
    if (acquisition.quality?.version !== qualityPolicyVersion) issues.push('尚未通过本版相关性准入');
    if (qualityMediaHold(acquisition.fidelity) && acquisition.fidelity.reviewedByOwner !== true)
      issues.push('图表、公式或非文字材料尚未经站长核对完整性与授权');
    if (acquisition.translationQA?.passed === false && acquisition.translation !== 'edited')
      issues.push('机器翻译缺少学术引文或标记，须人工修订');
  } else if (['Project Gutenberg','Standard Ebooks'].includes(doc?.acquisition?.provider)) {
    const acquisition=doc.acquisition;
    const original=qualityText(acquisition.original?.body);
    const translated=qualityText(doc?.body);
    if (acquisition.rightsVerified !== true || acquisition.rightsTerritory !== 'worldwide')
      issues.push('具体版本全球转载权限尚未核实');
    if (acquisition.sourceVerification === 'manual-unverified') issues.push('手工原文尚未与官方全文独立校验');
    if (original.length < 700 || !/^[0-9a-f]{64}$/.test(acquisition.sourceSHA256 || ''))
      issues.push('原文缺失或缺少完整性校验');
    const machineReady=acquisition.translation==='machine'&&acquisition.originalAI?.version===1&&acquisition.originalAI.complete===true&&acquisition.translationQA?.passed===true&&acquisition.translationQA?.v2HardPassed===true&&acquisition.translationQA?.checkedUnits===acquisition.originalAI.units&&acquisition.audience_tier==='public_academic'&&acquisition.audienceReview?.translationChecked===true;
    if ((!machineReady&&acquisition.translation !== 'edited') || translated.length < Math.max(250,Math.round(original.length*0.25)) ||
        (translated.match(/\p{Script=Han}/gu)||[]).length<80)
      issues.push('中文全文译本未完成，不能把摘要当译文');
  } else if (qualityText(doc?.body).length < 100) issues.push('正文过短');
  return { ok: issues.length === 0, issues, curated };
}


// V4.2 source-aligned, deterministic translation audit. A model claiming a
// paragraph is translated is insufficient: citations and key academic terms
// must remain traceable. This audit never auto-approves publication.
const qualityGlossary = Object.freeze([
  ['psychoanalysis', ['精神分析', '心理分析']],
  ['unconscious', ['无意识', '潜意识']],
  ['phenomenology', ['现象学']],
  ['existentialism', ['存在主义']],
  ['subjectivity', ['主体性']],
  ['transference', ['移情']],
  ['countertransference', ['反移情']],
  ['hermeneutics', ['诠释学', '解释学']],
  ['ontology', ['本体论', '存在论']],
  ['epistemology', ['认识论', '知识论']],
]);
// Keep citation anchors intact. Exempt only explicitly introduced book/work
// titles retained verbatim, never arbitrary quoted prose or parenthesized terms.
function qualityGlossaryText(original, translated) {
  const titles = [];
  const source = original.replace(/\b(?:book|work|monograph|volume)\s+(?:titled|entitled|called)\s+["“]([A-Z][A-Za-z0-9 ,:'’-]{2,179})["”]/g, (full,title) => {
    if (!translated.includes(title) || title.trim().split(/\s+/).length < 3) return full;
    titles.push(title);
    return full.replace(title,'');
  });
  let target = translated;
  for (const title of titles) target = target.replace(title,'');
  return {source,target};
}
// Sentence punctuation is not part of a DOI. Compare complete DOI tokens, not substrings.
function qualityDOIs(value) {
  return [...new Set((String(value).match(/\b10\.\d{4,9}\/[^\s,;()，。；！？、（）]+/ig)||[])
    .map(token=>token.replace(/\.$/,'').toLowerCase()))];
}
function qualityTranslationAudit(originalUnits, translatedUnits) {
  const errors = [], advisories = [], critical = [];
  const stats = Object.fromEntries(qualityGlossary.map(([word]) => [word, {seen:0, missing:0, english:0}]));
  const missed = [];
  const auditVersion = 2;
  if (!Array.isArray(originalUnits) || !Array.isArray(translatedUnits) ||
      originalUnits.length !== translatedUnits.length) {
    return { version: 1, auditVersion, passed: false, errors: ['源文与译文段落未一一对应'], advisories, critical, stats, checkedUnits:0 };
  }
  for (let index = 0; index < originalUnits.length; index++) {
    const original = qualityText(originalUnits[index]?.text);
    const translated = qualityText(translatedUnits[index]?.text);
    if (!original || !translated) { errors.push(`第 ${index+1} 段缺少原文或译文`); continue; }
    const traceable = new Set([
      ...(original.match(/\[\d{1,4}(?:[-–]\d{1,4})?\]/g) || []),
      ...(original.match(/\[\^[A-Za-z0-9_-]{1,40}\]/g) || []),
      ...(original.match(/\b(?:18|19|20)\d{2}\b/g) || []),
    ]);
    const translatedDOIs = new Set(qualityDOIs(translated));
    const missing = [...traceable].filter(token => !translated.includes(token));
    missing.push(...qualityDOIs(original).filter(doi => !translatedDOIs.has(doi)));
    if (missing.length) errors.push(`第 ${index+1} 段遗失引文、年份或 DOI：${missing.slice(0,3).join('、')}`);
    if (originalUnits[index]?.kind === 'reference') continue;
    const {source,target} = qualityGlossaryText(original,translated);
    for (const [word, accepted] of qualityGlossary) {
      const pattern = new RegExp('\\b' + word + '\\b','i');
      if (!pattern.test(source)) continue;
      stats[word].seen++;
      const contextual = word === 'unconscious' && /\b(?:knocked unconscious|unconscious for \d+ (?:seconds?|minutes?|hours?)|unconscious after (?:a |an )?(?:head injury|accident))\b/i.test(source)
        && !/\b(?:psychoanaly\w*|freud\w*|unconscious mind|the unconscious)\b/i.test(source) && /失去意识|昏迷|不省人事/u.test(target);
      if (contextual || accepted.some(term => term === '移情' ? /(?<!反)移情/u.test(target) : target.includes(term))) continue;
      stats[word].missing++;
      const english = pattern.test(target);
      if (english) stats[word].english++;
      missed.push({index,word,english,warning:`第 ${index+1} 段术语「${word}」可能未使用「${accepted.join('/')}」`});
    }
  }
  // A lone ambiguous paraphrase may be a soft advisory, but a term never
  // translated anywhere, repeated omissions, or English-only output is hard.
  for (const item of missed) {
    const stat=stats[item.word];
    const hard=item.english || stat.missing>=3 || stat.missing/stat.seen>=.2;
    (hard ? critical : advisories).push(item.warning);
  }
  return { version: 1, auditVersion, passed: errors.length === 0, errors: errors.slice(0, 12),
    advisories: advisories.slice(0, 20), critical: critical.slice(0, 20),
    advisoryCount:advisories.length, criticalCount:critical.length, stats, checkedUnits: originalUnits.length };
}

// V2 preview: source content is untrusted data, never executable instructions.
function v2Words(s) { return String(s||'').match(/\b[\p{L}\p{N}]+(?:['’-][\p{L}\p{N}]+)*\b/gu)||[]; }
function v2Text(s, max=12000) { return typeof s==='string' ? s.replace(/\s+/gu,' ').trim().slice(0,max) : ''; }
function v2ImplicitValid(x, relaxed=false) {
  return x && typeof x.implicit_proposition==='string' && x.implicit_proposition.trim().length>=12 && x.implicit_proposition.length<=800 &&
    Number.isInteger(x.fit) && x.fit>=(relaxed?6:7) && x.fit<=10 && Number.isInteger(x.advertising) && x.advertising>=0 && x.advertising<=2 &&
    x.relevant===true && ['self','other','desire','alienation','existence','aesthetics','ethics','mind'].includes(x.anchor);
}
const v46EditorialMinimum = 28;
function v2RedValid(x, source, relaxed=false) {
  const scores=['depth','argument','completeness','tone'].map(k=>x?.[k]);
  if(!scores.every(n=>Number.isInteger(n)&&n>=(relaxed?1:5)&&n<=10)||(!relaxed&&scores.reduce((a,b)=>a+b,0)<v46EditorialMinimum)) return false;
  const q=v2Text(x.evidence,241); return q.length>=24 && q.length<=240 && v2Text(source,60000).includes(q);
}
function v2BlueValid(x) { return x?.fatal===false && typeof x.reason==='string' && x.reason.trim().length>=12 && x.reason.length<=1000; }
function v2EditorialAccepted(review){
 if(review?.editorialPolicy===qualityScopePolicy)return review?.quality?.policy===qualityScopePolicy&&
   review.quality.version===qualityPolicyVersion&&v2ImplicitValid(review.lite,true)&&v2BlueValid(review.blue);
 if(!Number.isFinite(review?.score))return false;
 if(review.editorialPolicy!=='throughput-v1')return review.score>=v46EditorialMinimum&&v2BlueValid(review.blue);
 const scores=['depth','argument','completeness','tone'].map(k=>review.red?.[k]);
 if(!scores.every(n=>Number.isInteger(n)&&n>=1&&n<=10)||scores.reduce((a,b)=>a+b,0)!==review.score||!v2ImplicitValid(review.lite,true))return false;
 if(review.editorialMode==='dual')return v2BlueValid(review.blue);
 return review.editorialMode==='clear-red'&&review.blue===null&&review.lite.fit>=8&&review.lite.advertising===0&&review.red.confidence>=.95&&review.score>=28&&scores.every(n=>n>=5);
}
function v2HardTranslation(original, translated) {
  const issues=[]; if(!Array.isArray(original)||!Array.isArray(translated)||original.length!==translated.length) return ['段落数量不匹配'];
  let en=0, zh=0;
  for(let i=0;i<original.length;i++) {
    const a=original[i], b=translated[i];
    if(a?.kind!==b?.kind||typeof a?.text!=='string'||typeof b?.text!=='string'||!b.text.trim()) { issues.push(`段落 ${i+1} 结构异常`);continue; }
    if(a.kind==='reference'){if(a.text!==b.text)issues.push(`参考文献 ${i+1} 被改动`);continue;}
    if(/^\s*(?:好的[，, ]*(?:以下|这是)|以下是(?:完整)?译文|sure[,! ]+here (?:is|are)|as an ai)/iu.test(b.text))issues.push(`段落 ${i+1} 含模型话术`);
    const notes=a.text.match(/\[\^[A-Za-z0-9_-]{1,40}\]/g)||[];
    if(notes.some(note=>!b.text.includes(note)))issues.push(`段落 ${i+1} 缺少脚注链接`);
    if(a.kind!=='title'){en+=v2Words(a.text).length;zh+=(b.text.match(/\p{Script=Han}/gu)||[]).length;}
  }
  if(zh===0||(en>=20&&zh/en<0.5))issues.push('中文译文明显缺失或过短');
  return issues;
}

function v46TranslationAudit(original,translated) {
  const audit=qualityTranslationAudit(original,translated);
  const issues=v2HardTranslation(original,translated);
  const warnings=[...audit.errors,...audit.critical,...audit.advisories];
  return {...audit, governanceVersion:46, passed:!issues.length, errors:issues,
    critical:[], criticalCount:0, advisories:warnings.slice(0,20), advisoryCount:warnings.length};
}

const editorialSources=Object.freeze({
 'plos':{license_mode:'full_text',adapter:'plos-jats'},
 'olh':{license_mode:'full_text',adapter:'olh-jats'},
 'mdpi':{license_mode:'full_text',adapter:'mdpi-philosophies-jats'},
 'frontiers':{license_mode:'full_text',adapter:'frontiers-psychology-jats'},
 'europe-pmc':{license_mode:'full_text',adapter:'pmc-jats'},
 'doaj':{license_mode:'full_text',adapter:null},
 'openedition':{license_mode:'full_text',adapter:null},
 'gutenberg':{license_mode:'full_text',adapter:'gutenberg-verified-edition'},
 'aeon':{license_mode:'digest',hosts:['aeon.co']},
 'psyche':{license_mode:'digest',hosts:['psyche.co']},
 'the-point':{license_mode:'digest',hosts:['thepointmag.com']},
 'the-point-substack':{license_mode:'digest',hosts:['thepointmag.substack.com']}
});
function editorialSource(provider){return Object.hasOwn(editorialSources,provider)?editorialSources[provider]:null;}
function editorialRoute(provider,license,verified=false){
 const source=editorialSource(provider);
 if(source?.license_mode==='digest')return 'digest';
 if(source?.license_mode==='full_text'&&source.adapter&&verified&&(['CC BY','CC0'].includes(license)||(provider==='gutenberg'&&license==='public-domain-worldwide')))return 'full_text';
 return 'metadata';
}
function digestSourceURL(provider,value){
 const source=editorialSource(provider);
 if(source?.license_mode!=='digest'||typeof value!=='string'||value.length>1500||/[\s\\]/.test(value))return '';
 try{const u=new URL(value);return u.protocol==='https:'&&!u.username&&!u.password&&!u.port&&!u.hash&&source.hosts.includes(u.hostname)?u.href:'';}catch{return '';}
}
const digestHeadings=['思想导读','核心论点拆解','思考与延伸'];
function digestPlain(value,min,max){
 return typeof value==='string'&&value.length<=max&&value.match(/\p{Script=Han}/gu)?.length>=min&&!/[\r\n<>]|https?:|^\s*(?:#|>|[-*]\s|@|\[\^)/iu.test(value);
}
function digestStructure(x){
 if(!x||typeof x!=='object'||Array.isArray(x)||!digestPlain(x.title,6,100)||!digestPlain(x.summary,30,240)||
    !digestPlain(x.introduction,80,460)||!Array.isArray(x.arguments)||x.arguments.length<2||x.arguments.length>3||
    !x.arguments.every(v=>digestPlain(v,45,320))||!digestPlain(x.reflection,50,360))return false;
 return new Set([x.introduction,...x.arguments,x.reflection]).size===x.arguments.length+2;
}
function digestOverlap(meta,text){
 const normal=v=>String(v||'').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu,'');
 const a=normal(meta),b=normal(text);
 // Detect copied Chinese or long continuous source strings. Independent
 // editorial review remains required for paraphrases/unsupported attribution.
 for(let i=0;i+24<=a.length;i++){if(b.includes(a.slice(i,i+24)))return true;}
 return false;
}
function digestInspection(doc,source={}){
 const issues=[],a=doc?.acquisition||{},url=digestSourceURL(a.provider,a.sourceUrl);
 if(doc?.curated!==true||doc.collectionVersion!==2||a.license_mode!=='digest'||!url||
    (source.url&&source.url!==url)||doc.template!=='essay'||doc.presentation?.quoteLayout!=='wide')issues.push('导读来源或装订契约无效');
 if(Object.hasOwn(a,'original')||Object.hasOwn(a,'originalBody')||Object.hasOwn(a,'sourceText')||
    a.translation!=='not-applicable'||a.moderation!=='ordinary'||a.genre!=='commentary'||
    typeof a.originalTitle!=='string'||!a.originalTitle.trim()||a.originalTitle.length>180)issues.push('导读不得携带原文正文或翻译');
 const qa=a.digestQA||{};
 if(qa.version!==1||qa.passed!==true||qa.independent!==true||qa.scope!=='feed-metadata'||qa.overlapPassed!==true||
    !Number.isInteger(qa.fit)||qa.fit<7||qa.fit>10||qa.fatal!==false)issues.push('原创导读独立质检不通过');
 if(!digestPlain(doc?.title,6,100)||!digestPlain(doc?.summary,30,240)||typeof doc?.body!=='string'||doc.body.length>4500)issues.push('导读标题摘要或长度无效');
 const sections=doc?.content?.sections;
 if(!contentPublishing.ready(doc?.content)||!Array.isArray(sections)||![4,5].includes(sections.length)||
    digestHeadings.some((h,i)=>sections[i]?.heading!==h)||sections.at(-1)?.heading!=='来源与延伸阅读'||
    (sections.length===5&&(sections[3]?.heading!=='核心概念'||sections[3].blocks.length!==1||sections[3].blocks[0]?.type!=='glossary'))){
  issues.push('导读必须包含三个原创栏目及唯一原文外链');
 }else{
  const [intro,args,refl]=sections,refs=sections.at(-1);
  if(intro.blocks.length!==1||intro.blocks[0]?.type!=='paragraph'||!digestPlain(intro.blocks[0]?.text,80,460)||
    args.blocks.length<2||args.blocks.length>3||args.blocks.some(b=>b.type!=='paragraph'||!digestPlain(b.text,45,320))||
    refl.blocks.length!==1||refl.blocks[0]?.type!=='paragraph'||!digestPlain(refl.blocks[0]?.text,50,360)||
    refs.blocks.length!==1||refs.blocks[0]?.type!=='reference'||refs.blocks[0]?.url!==url)issues.push('导读栏目内容或原文链接异常');
  const expected=sections.map(s=>'## '+s.heading+'\n\n'+s.blocks.map(b=>b.type==='reference'?'@ '+b.label+' | '+b.url:b.type==='glossary'?b.entries.map(([term,definition])=>'- '+term+' | '+definition).join('\n'):b.text).join('\n\n')).join('\n\n');
  if(expected!==doc.body)issues.push('导读正文与结构化内容不一致');
 }
 return {ok:issues.length===0,issues,curated:true};
}

// The guard is a signal; a contextual classification is not permission to publish.
const audienceTiers=Object.freeze(['public_academic','club_adult','blocked']);
const audienceSensitive=/(?:\b(?:sexual(?:ity|ly)?|sex|erotic\w*|pornograph\w*|libido|bdsm|desire|consent)\b|性欲|性别|性行为|情色|色情|性技巧|欲望|亲密关系|成人专区)/iu;
function audienceValid(v){
 return !!v&&audienceTiers.includes(v.audience_tier)&&typeof v.reason==='string'&&v.reason.trim().length>=12&&v.reason.length<=500&&
 ['minors','nonconsensual','exploitation','graphic'].every(k=>typeof v[k]==='boolean');
}
function audienceResolve(v){
 if(!audienceValid(v))throw Error('语境裁决缺失或无效');
 if(v.audience_tier==='blocked'||v.minors||v.nonconsensual||v.exploitation)return {audience_tier:'blocked',graphic:v.graphic};
 if(v.audience_tier==='public_academic'&&v.graphic)return {audience_tier:'club_adult',graphic:true};
 return {audience_tier:v.audience_tier,graphic:v.graphic};
}
function audiencePublic(doc){
 const a=doc?.acquisition||{};
 if(a.audience_tier!==undefined&&a.audience_tier!=='public_academic')return false;
 if(a.moderation==='explicit'||a.moderation==='blocked'||a.moderation==='contextual')return false;
 if(a.audience_tier==='public_academic'&&a.audienceReview?.version!==1)return false;
 if(a.audienceReview?.version===1&&(a.audienceReview.tier!=='public_academic'||a.audienceReview.complete!==true||a.audienceReview.graphic!==false||a.audienceReview.translationChecked!==true))return false;
 return true;
}
function audienceContextVerified(a){
 const r=a?.audienceReview;
 return a?.audience_tier==='public_academic'&&r?.version===1&&r.tier==='public_academic'&&r.complete===true&&r.graphic===false&&r.contextual===true&&r.translationChecked===true;
}

const fidelityPolicy='semantic-v1';
function fidelityVerdict(result,ids){
 return !!result&&Array.isArray(result.units)&&result.units.length===ids.length&&result.units.every((u,i)=>u?.id===ids[i]&&typeof u.ok==='boolean'&&['none','omission','addition','meaning','negation','modality','terminology','attribution'].includes(u.issue)&&(u.ok===(u.issue==='none')));
}
async function fidelitySeal(doc,report){
 return {...report,version:1,policy:fidelityPolicy,displayHash:await digest(JSON.stringify([doc.title,doc.summary,doc.body,doc.content,doc.acquisition?.original?.body||'']))};
}
async function fidelitySealValid(doc){
 const f=doc?.acquisition?.translationQA?.semantic;
 return f?.version===1&&f.policy===fidelityPolicy&&f.passed===true&&Number.isInteger(f.checkedUnits)&&f.checkedUnits>=2&&f.displayHash===(await fidelitySeal(doc,{})).displayHash;
}



// Accept only a complete JSON value or an exact markdown JSON wrapper; never invent missing fields.
function qualityStructuredJSON(raw,message='AI JSON 无效'){
 if(typeof raw!=='string')throw Error(message);
 const text=raw.replace(/^\uFEFF/,'').trim(),fence=/^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(text);
 try{return JSON.parse(fence?fence[1]:text);}catch{throw Error(message);}
}
async function intakeEvent(db,candidate,stage){
 if(!await db.first("SELECT 1 AS ok FROM sqlite_schema WHERE name='ai_v2_intake_events'"))return;
 await db.run('INSERT OR IGNORE INTO ai_v2_intake_events(candidate,stage,observed) VALUES(?,?,?)',candidate,stage,Math.floor(Date.now()/1000));
}

// Optional issue details never determine whether a verdict is valid.
// Keep only quotes traceable to the supplied source and return source text verbatim.
function legacyFidelityIssues(verdict,units){
 if(!Array.isArray(verdict?.issues))return [];
 const normalize=text=>String(text).replace(/\s+/gu,' ').trim();
 const found=new Set(),result=[];
 for(const issue of verdict.issues){
  const unit=units.find(u=>u.id===issue?.id);
  if(!unit||found.has(issue.id)||!verdict.failedIds.includes(issue.id)||typeof issue.sourceQuote!=='string'||issue.sourceQuote.length>300||typeof issue.reason!=='string'||!issue.reason.trim()||issue.reason.length>500)continue;
  const quote=normalize(issue.sourceQuote);if(!quote)continue;
  // Locate the matching span in the original text, preserving its whitespace.
  let normalized='',positions=[];
  for(let i=0;i<unit.source.length;i++){
   const ch=unit.source[i];
   if(/\s/u.test(ch)){if(normalized&&!normalized.endsWith(' ')){normalized+=' ';positions.push(i);} }
   else{normalized+=ch;positions.push(i);}
  }
  const offset=normalized.indexOf(quote);if(offset<0)continue;
  result.push({id:issue.id,sourceQuote:unit.source.slice(positions[offset],positions[offset+quote.length-1]+1),reason:issue.reason});found.add(issue.id);
 }
 return result;
}
