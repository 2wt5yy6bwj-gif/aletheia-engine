/* Owner-only publication reporting. Read the same bindings as the publishing paths. */
const monitorEsc = value => escapeHTML(String(value ?? ''));
const monitorDate = value => value ? new Date(value * 1000 + 28800000).toISOString().slice(0, 16).replace('T', ' ') : '未记录';
const monitorDayStart = day => Date.parse(day + 'T00:00:00+08:00') / 1000;
const monitorMoney = value => '¥' + (Number(value) / 1e6).toFixed(4);
const monitorModule = value => coverageLabels[value] || coverageLabels.unassigned;
const monitorRows = (db, statements) => db.batch(statements).then(results => results.map(result => result.results));

function monitorFilters(params) {
  const today = v2BjtDay();
  const raw = params.get('day') || '';
  const day = /^\d{4}-\d{2}-\d{2}$/.test(raw) && Number.isFinite(monitorDayStart(raw)) &&
    v2BjtDay(monitorDayStart(raw) * 1000) === raw && raw <= today ? raw : today;
  const module = params.get('module') || '';
  const rights = params.get('rights') || '';
  const translation = params.get('translation') || '';
  return {day, module: [...modules, 'daily-life', 'unassigned'].includes(module) ? module : '',
    rights: ['recorded', 'missing'].includes(rights) ? rights : '',
    translation: ['translated', 'other'].includes(translation) ? translation : '',
    page: monitorPage(params.get('page')), queue: monitorPage(params.get('queue')),
    queueStage:['candidate','translation','library'].includes(params.get('queueStage'))?params.get('queueStage'):'',
    queueState:/^[a-z]{1,20}$/.test(params.get('queueState')||'')?params.get('queueState'):''};
}

function monitorPage(value) {
  return Math.max(1, Math.min(10000, parseInt(value, 10) || 1));
}

const monitorCollectionEvents = `
  WITH events AS (
    SELECT h.item, h.changed, h.live
    FROM library_history h
    WHERE h.live IS NOT NULL AND h.changed>=? AND h.changed<?
    AND NOT EXISTS (SELECT 1 FROM library_history old
      WHERE old.item=h.item AND old.revision<h.revision AND old.live IS NOT NULL)
  ), records AS (
    SELECT h.item id,h.changed,
      CASE
        WHEN json_extract(h.live,'$.module') IN ('${modules.join("','")}') THEN json_extract(h.live,'$.module')
        WHEN json_extract(h.live,'$.acquisition.quality.selectedModule') IN ('${modules.join("','")}') THEN json_extract(h.live,'$.acquisition.quality.selectedModule')
        WHEN s.topic='精神分析' THEN 'psychoanalysis' ELSE 'classical' END module,
      trim(coalesce(nullif(json_extract(h.live,'$.acquisition.license'),''),s.rights,'')) rights,
      coalesce(json_extract(h.live,'$.acquisition.translation'),'') translation,
      json_extract(h.live,'$.title') title, s.url source, s.label,
      length(coalesce(json_extract(h.live,'$.body'),'')) characters,
      CASE WHEN i.stage='published' AND s.state<>'revoked' AND ${libraryPublicCapture}
        THEN i.live END publicationSnapshot,
      s.evidence,s.state,i.stage,s.rights sourceRights
    FROM events h JOIN library_items i ON i.id=h.item JOIN library_sources s ON s.id=i.source
  )`;

function monitorSource(url, label) {
  if (!/^https?:\/\//i.test(url || '')) return monitorEsc(label || '未登记');
  return `<a href="${monitorEsc(url)}" rel="noreferrer">${monitorEsc(label || '查看原文')}</a>`;
}

async function monitorPublications(db, filters) {
  const {day, module, rights, translation, page} = filters;
  const today = v2BjtDay(), end = monitorDayStart(today) + 86400;
  const recent = end - 7 * 86400, selected = monitorDayStart(day);
  // The date lookup and trend each use a bounded range. Older dates do not widen the trend scan.
  const ranges = day >= v2BjtDay(recent * 1000) ? [[recent, end]] : [[selected, selected + 86400], [recent, end]];
  const matches = ` WHERE (?='' OR module=?) AND (?='' OR (rights<>'')=(?='recorded'))
    AND (?='' OR (translation IN ('machine','edited'))=(?='translated'))`;
  const args = [module,module,rights,rights,translation,translation];
  const collectionCounts = ranges.map(([from,to]) => db.stmt(monitorCollectionEvents + `
    SELECT date(changed,'unixepoch','+8 hours') day,module,count(*) n
    FROM records GROUP BY day,module`,from,to));
  const editorial = ranges.map(([from,to]) => db.stmt(`
    SELECT h.article id,h.changed,h.published,a.published current
    FROM article_history h JOIN articles a ON a.id=h.article
    WHERE h.action='publish' AND h.changed>=? AND h.changed<?
    AND h.article NOT IN (SELECT value FROM json_each(?))
    AND NOT EXISTS(SELECT 1 FROM article_history old
      WHERE old.article=h.article AND old.revision<h.revision AND old.published IS NOT NULL)`,
  from,to,JSON.stringify([...legacyArticleIds,...source.articles.map(article=>article.id)])));
  const result = await monitorRows(db,[...collectionCounts,...editorial,
    db.stmt(monitorCollectionEvents+' SELECT count(*) n FROM records'+matches,selected,selected+86400,...args)]);
  const counts = new Map();
  const add = (day,module,n) => counts.set(day+module,(counts.get(day+module)||0)+n);
  for (const row of result.slice(0,ranges.length).flat()) add(row.day,row.module,row.n);
  const manual = [];
  for (const row of result.slice(ranges.length, -1).flat()) {
    const doc = editorialReading(JSON.parse(row.published),true);
    if (!doc) continue;
    const date = v2BjtDay(row.changed*1000), section = modules.includes(doc.module) ? doc.module : 'unassigned';
    add(date,section,1);
    const inSeries = section === 'psychoanalysis' && doc.series === dailyLifeSeries;
    if(inSeries)add(date,'daily-life',1);
    if (date !== day || (module && (module==='daily-life' ? !inSeries : section !== module))) continue;
    const recorded = Boolean(doc.sourceInfo?.sourceRights?.trim()), translated = doc.readingScope==='selection';
    if ((rights && recorded !== (rights==='recorded')) || (translation && translated !== (translation==='translated'))) continue;
    const body = doc.sections.map(section=>section.body || '').join('\n');
    manual.push({id:row.id,changed:row.changed,module:section,title:doc.title,manual:true,
      rights:doc.sourceInfo?.sourceRights,source:doc.sourceInfo?.sourceUrl,
      translation:translated?'edited':'',characters:[...body].length,readTime:doc.readTime,
      visible:row.current && Boolean(editorialReading(JSON.parse(row.current)))});
  }
  const total = result.at(-1)[0].n + manual.length;
  const offset = (page-1)*25;
  // At most all matching editorial rows can shift the collection page boundary.
  const collectionOffset = Math.max(0,offset-manual.length);
  const collection = await db.all(monitorCollectionEvents+' SELECT * FROM records'+matches+
    ' ORDER BY changed DESC,id LIMIT ? OFFSET ?',selected,selected+86400,...args,
    offset+25-collectionOffset,collectionOffset);
  // Include earlier editorial records when computing the merged offset.
  const items = [...collection,...manual].sort((a,b)=>b.changed-a.changed || Number(Boolean(a.manual))-Number(Boolean(b.manual)) ||
    (a.id < b.id ? -1 : Number(a.id > b.id))).slice(offset-collectionOffset,offset-collectionOffset+25);
  const dates = Array.from({length:7},(_,index)=>v2BjtDay((end-(7-index)*86400)*1000));
  const sections = [...modules,'unassigned'];
  const totals = dates.map(date=>sections.reduce((n,key)=>n+(counts.get(date+key)||0),0));
  const trend = monitorBars(dates.map((date,index)=>[date,totals[index]]),'近七日首次出版量');
  const link = (next, label) => {
    const query = new URLSearchParams({...filters,...next});
    return `<a data-monitor-link href="/studio/library?${monitorEsc(query.toString())}#admin-monitor">${monitorEsc(label)}</a>`;
  };
  function report(date) {
    const total = sections.reduce((n,key)=>n+(counts.get(date+key)||0),0);
    return `<details data-monitor-key="day-${date}"${date===day?' open':''}>
      <summary>${date} · 新增 ${total} 篇</summary>
      <ul class="publication-monitor-counts">${[...sections,'daily-life'].map(key=>`<li>${link({day:date,module:key,page:1,rights:'',translation:''},monitorModule(key)+' '+(counts.get(date+key)||0))}</li>`).join('')}</ul>
      ${link({day:date,module:'',page:1,rights:'',translation:''},'查看当天全部记录')}</details>`;
  }
  return `<section><h3>新增出版日报</h3><p>按北京时间及可核验的首次出版记录统计。撤回保留历史记录，旧馆藏补译、复刊、预置文章及历史基线快照不计为新增。日常生活系列同时归入精神分析，日报总数只计一次。</p>
    ${trend}${dates.includes(day)?'':report(day)}${dates.reverse().map(report).join('')}
    <h4>${monitorEsc(day)} · ${module?monitorEsc(monitorModule(module)):'全部栏目'} · ${total} 篇</h4>
    <ul class="admin-records">${items.map(item=>{
      const id=encodeURIComponent(item.id);
      const visible=item.manual ? item.visible : Boolean(item.publicationSnapshot && libraryApproved({...item,url:item.source,rights:item.sourceRights}));
      const publicId=item.manual ? id : 'collection-'+id;
      const href=visible ? '/library?article='+publicId : item.manual ? '/preview/'+id : '/studio/library/'+id;
      return `<li><a href="${href}">${monitorEsc(item.title || item.id)}</a> · ${visible?"当前公开":"当前未公开"} · ${monitorEsc(monitorModule(item.module))}
        <p>${monitorDate(item.changed)}</p>
        <p>来源 ${monitorSource(item.source,item.label)} · 版权 ${monitorEsc(item.rights||'未登记')} · 中文译文 ${monitorEsc(monitorTranslationLabel(item.translation))}
        · 正文字数 ${item.characters} 字符 · 阅读 ${monitorEsc(item.readTime|| (item.characters ? '约 '+Math.ceil(item.characters/520)+' 分钟':'未记录'))}</p></li>`;
    }).join('')||'<li>此筛选页暂无记录。</li>'}</ul>
    <nav class="publication-monitor-counts" aria-label="出版记录翻页">${page>1?link({page:page-1},'上一页'):''} ${page*25<total&&page<10000?link({page:page+1},'下一页'):''}</nav></section>`;
}
function monitorTranslationLabel(value) {
  return ({machine:'机器辅助中文译文',edited:'已编辑中文译文',none:'无中文译文',failed:'翻译失败'})[value] || value || '未记录';
}

// Pages is a management surface; only the collector's own fresh report
// can establish whether the translation executor is time-window restricted.
function monitorTranslationWindow(report, now=Date.now()){
  if(!report||!Number.isFinite(report.observed)||report.observed>Math.floor(now/1000)+60||Math.floor(now/1000)-report.observed>7200)return '采集器翻译时段状态待核实（等待最新运行报告）';
  let config;try{config=JSON.parse(report.config);}catch{return '采集器翻译时段状态待核实（运行报告无效）';}
  if(typeof config?.allowPeak!=='boolean')return '采集器翻译时段状态待核实（等待新版运行报告）';
  if(config.allowPeak)return '翻译时段：全天允许（无需等待错峰）';
  return v2SafeWindow(now)?'翻译时段：当前处于允许执行窗口':'当前采集器仅允许错峰翻译，尚未进入执行窗口';
}

async function monitorLegacy(db, env) {
  const tasks = legacyTasks(db);
  const ready = await legacyReady(db);
  const roster = JSON.stringify(legacyArticleIds);
  const [[articles], jobs, settings, collector] = await Promise.all([
    monitorRows(db,[db.stmt(`SELECT a.id,a.revision,a.published,a.draft,
      (SELECT changed FROM article_history WHERE article=a.id AND action='withdraw' ORDER BY revision DESC LIMIT 1) withdrawn
      FROM articles a WHERE a.id IN (SELECT value FROM json_each(?))`,roster)]),
    ready ? tasks.all(`SELECT article,state,source_revision,source_hash,cursor,total,attempts,reason,next_attempt,
      (SELECT json_group_array(key) FROM json_each(progress)
        WHERE type='text' AND CAST(CAST(key AS INTEGER) AS TEXT)=key AND CAST(key AS INTEGER)>=0) reviewed
      FROM legacy_translation_jobs WHERE article IN (SELECT value FROM json_each(?))`,roster) : [],
    ready ? db.first('SELECT * FROM legacy_translation_settings WHERE id=1') : null,
    opsCollectorStatus(db),
  ]);
  const byId = new Map(jobs.map(job=>[job.article,job]));
  const versioned = ready && await tasks.first("SELECT 1 FROM pragma_table_info('legacy_translation_jobs') WHERE name='plan_version'");
  const historical = jobs.map(j=>[j.article,j.source_revision]);
  const [versions, planVersions, outbox] = await Promise.all([
    historical.length ? db.all(`SELECT h.article,h.revision,CASE WHEN h.action='withdraw' THEN h.draft ELSE h.published END source
      FROM json_each(?) j JOIN article_history h ON h.article=json_extract(j.value,'$[0]')
      AND h.revision=json_extract(j.value,'$[1]')`,JSON.stringify(historical)) : [],
    versioned ? tasks.all('SELECT article,plan_version FROM legacy_translation_jobs WHERE article IN (SELECT value FROM json_each(?))',roster) : [],
    ready && legacySplit(db) ? tasks.all('SELECT article,state,reason FROM legacy_publish_outbox WHERE article IN (SELECT value FROM json_each(?)) ORDER BY source_revision',roster) : [],
  ]);
  const sources = new Map(versions.map(row=>[row.article,{raw:row.source,revision:row.revision}]));
  const plans = new Map(planVersions.map(row=>[row.article,row.plan_version]));
  const intents = new Map(outbox.map(row=>[row.article,row]));
  const blockers = [];
  if (settings) {
    const spent = monitorBudgetShared(env) ? null : await v2Spend(db);
    if (!settings.enabled) blockers.push('旧馆藏翻译队列暂停');
    if (spent !== null && (spent >= await v2BudgetCap(db))) blockers.push('本月统一预算已用尽');
    if (monitorBudgetShared(env)) blockers.push('共享预算保护已开启');
    const pending = outbox.filter(row=>row.state==='pending').length;
    if (pending) blockers.push(pending+' 篇译文等待跨库出版确认');
  }
  let done = 0;
  const rows = await Promise.all(articles.map(async article=>{
    const doc = JSON.parse(article.published || article.draft), job = byId.get(article.id);
    const publicDoc = article.published && editorialReading(doc);
    const translated = publicDoc?.readingScope === 'selection';
    if (translated) done++;
    const intent = intents.get(article.id);
    let pieces = null, reviewed = job ? new Set(JSON.parse(job.reviewed).map(Number)) : null;
    if (job) {
      const snapshot = sources.get(article.id);
      const raw = snapshot?.revision === job.source_revision && snapshot.raw ||
        (article.revision === job.source_revision ? article.published || article.draft : null);
      if (raw && (plans.get(article.id) ?? 1) === 1 && await digest(raw) === job.source_hash) {
        try {
          const plan = legacyPlan(JSON.parse(raw));
          if (plan.groups.length === job.total && [...reviewed].every(id=>id < plan.units.length)) pieces = plan.units.length;
        } catch { /* An unverifiable source cannot provide a denominator. */ }
      }
    }
    let visibility = '公开';
    if (!article.published) visibility = article.withdrawn
      ? '已撤回（'+monitorDate(article.withdrawn)+'，历史记录未保存撤回原因）' : '未发布';
    else if (!publicDoc) {
      const original = doc.sections?.filter(section=>legacySourceHeading(section.heading)) || [];
      const paired = doc.sections?.filter(section=>/^(中文译文|白话译文|原注译文)(?:\s|·|$)/u.test(section.heading||'')) || [];
      const info = doc.sourceInfo;
      let detail = '现有版本未通过公开阅读准入';
      if (original.length && original.length !== paired.length) detail = '原文与中文译文尚未完整配对';
      else if (original.length && (!/^https:\/\//i.test(info?.sourceUrl||'') ||
        !/公有领域|CC BY|CC0/u.test(info?.sourceRights||'') || /未核实|不确定|禁止转载/u.test(info?.sourceRights||''))) {
        detail = '公开版的原文链接或转载授权证据未通过核验';
      }
      visibility = '未公开（'+detail+'）';
    }
    const state = job && ({queued:'排队',running:'运行中',held:'隔离',published:'译文已出版'})[job.state];
    return `<li><details data-monitor-key="legacy-${monitorEsc(article.id)}"><summary>${monitorEsc(doc.title||article.id)} · ${monitorEsc(state || (translated?'已有公开译文':'未入队'))}</summary>
      <p>${monitorEsc(monitorModule(doc.module))} · ${monitorEsc(visibility)}</p>
      ${job?`<p>${pieces === null ? '已复核 '+reviewed.size+' 分片，分片总数无法核验' :
        '已复核 '+reviewed.size+' / '+pieces+' 分片（'+(reviewed.size/pieces*100).toFixed(1)+'%）'}
        · 完成 ${job.cursor} / ${job.total} 批 · 当前重试计数 ${job.attempts} · 下次可尝试 ${monitorDate(job.next_attempt)}</p>`:''}
      ${job?.reason?`<p>任务记录 · ${monitorEsc(job.reason)}</p>`:''}
      ${intent?.state==='pending'?'<p>排版完成，等待跨库出版确认。</p>':''}
      ${intent?.reason?`<p>出箱记录 · ${monitorEsc(intent.reason)}</p>`:''}
      <a href="${publicDoc?'/library?article=':'/preview/'}${encodeURIComponent(article.id)}">${publicDoc?'打开文章':'查看站长预览'}</a>
      ${legacyCanRetry(job)?libraryForm('legacy-retry',monitorEsc(article.id),null,'<label><input name="confirmed" type="checkbox" required>确认重试</label>'):''}
      </details></li>`;
  }));
  return `<section><h3>旧馆藏翻译</h3><p>已公开中文译文 ${done} / ${articles.length} 篇 · ${jobs.length} 篇有任务记录
    ${settings?' · 队列'+(settings.enabled?'已授权':'暂停'):' · 队列表尚未就绪'}</p>
    <p>${monitorEsc(monitorTranslationWindow(collector))}</p>
    ${blockers.length?`<ul>${blockers.map(reason=>'<li>'+monitorEsc(reason)+'</li>').join('')}</ul>`:''}
    <p><a href="#admin-ai" data-admin-tab="admin-ai">管理旧馆藏队列、预算与待出版出箱</a></p>
    <ul class="admin-records">${rows.join('')||'<li>旧馆藏清单暂无文章。</li>'}</ul></section>`;
}

const monitorJobLabels = {
  queued:'排队',running:'运行中',deferred:'暂缓',ready:'待出版',published:'已发布',
  rejected:'拦截',accepted:'通过',metadata:'目录候选',rights:'待核验权利',adult:'私密审核',
  pending:'待审核',approved:'已批准',withdrawn:'已撤回',archived:'已归档',blocked:'阻塞',done:'完成',stale:'版本变更',
};
const monitorJobLabel = value => monitorJobLabels[value] || value;

function monitorBars(entries, title) {
  if (!entries.length) return '<p>暂无记录。</p>';
  const max = Math.max(1,...entries.map(([,value])=>value));
  return `<figure class="admin-meter"><figcaption>${monitorEsc(title)}</figcaption><ul>${entries.map(([label,value])=>
    `<li><span>${monitorEsc(label)}</span><meter min="0" max="${max}" value="${value}" aria-label="${monitorEsc(label)}"></meter><strong>${value}</strong></li>`
  ).join('')}</ul></figure>`;
}


async function monitorAIControls(db,env){
 const [settings,status]=await Promise.all([opsAISettings(db,env),opsCollectorStatus(db)]);
 const applied=JSON.parse(status?.config||'{}').switchVersions||{};
 const controls=opsAIFlags.map(([key,label])=>{
  const {enabled,revision}=settings[key],verb=enabled?'关闭':'开启';
  const pending=applied[key]!==revision;
  const action=enabled?'ops-ai-disable':'ops-ai-enable';
  const form=libraryForm(action,opsAIId(key),revision,'','确认'+verb+'「'+label+'」？采集器下次执行任务时读取设置。');
  return `<li${enabled?' data-on':''}><div><strong>${label}</strong><small>${enabled?'开启':'关闭'} · ${pending?'待采集器确认':'已生效'}</small></div>${form.replace('<button type="submit"', '<button type="submit" aria-label="'+verb+label+'"')}</li>`;
 }).join('');
 return `<section class="monitor-section"><h3>AI 功能开关</h3><ul class="ai-controls">${controls}</ul><p class="hint">多信源版本、自适应规划、多轮研究和长期记忆随主动发现运行。开关在下次任务生效，月预算上限 ¥30，Pro 保护线 ¥15。</p></section>`;
}
async function monitorActiveResearch(db,env,from){
 const heading='<h4>DeepSeek 自主研究记录</h4>';
 if(!await db.first("SELECT 1 FROM sqlite_schema WHERE name='ai_v2_research_runs'"))return heading+'<p>主动研究记录待 027 迁移。</p>';
 const until=from+86400;
 const runs=await db.all("SELECT module,query,observed,searches,fetches,hints,registered,failed FROM ai_v2_research_runs WHERE observed>=? AND observed<? ORDER BY observed DESC LIMIT 12",from,until);
 const total=await db.first("SELECT count(*) runs,coalesce(sum(searches),0) searches,coalesce(sum(fetches),0) fetches,coalesce(sum(hints),0) hints,coalesce(sum(registered),0) registered,coalesce(sum(failed),0) failed FROM ai_v2_research_runs WHERE observed>=? AND observed<?",from,until);
 const sources=await rrResearchSourcePerformance(db,Math.floor(Date.now()/1000)-2592000);
 const cost=env&&!monitorBudgetShared(env)?await budgetDB(db).all("SELECT model,count(*) calls,coalesce(sum(coalesce(actual,reserved)),0) cost FROM ai_v2_spend WHERE request LIKE 'active:%' AND created>=? AND created<? GROUP BY model ORDER BY model",from,until):null;
 return `${heading}<p>研究任务 ${Number(total.runs)} · 搜索 ${Number(total.searches)} · 阅读 ${Number(total.fetches)} · DOI 线索 ${Number(total.hints)} · 登记 ${Number(total.registered)} · 失败任务 ${Number(total.failed)}</p>
 <details data-monitor-key="research-0"><summary>研究任务与路径</summary><ul>${runs.map(x=>`<li>${monitorDate(x.observed)} · ${monitorEsc(x.module)} · ${monitorEsc(x.query)} · 搜索 ${Number(x.searches)} / 阅读 ${Number(x.fetches)} / 发现 ${Number(x.hints)} / 登记 ${Number(x.registered)}${x.failed?' · 失败':''}</li>`).join('')||'<li>暂无研究记录。</li>'}</ul></details>
 <details data-monitor-key="research-1"><summary>截至当前近30天信源成果</summary><ul>${sources.map(x=>`<li>${monitorEsc(x.host)} · 尝试 ${Number(x.attempted)} / 全文 ${Number(x.resolved)} / 登记 ${Number(x.registered)} / 出版 ${Number(x.published)} · 信用分 ${x.credit==null?'—':(Number(x.credit)*100).toFixed(1)+'%'}</li>`).join('')||'<li>暂无达到最小样本的信源。</li>'}</ul></details>
 <details data-monitor-key="research-2"><summary>当日主动采集直接成本</summary>${cost===null?'<p>共享账本在此环境隐藏。</p>':`<ul>${cost.map(x=>`<li>${monitorEsc(x.model)} · ${Number(x.calls)} 笔 · ${monitorMoney(x.cost)}</li>`).join('')||'<li>暂无费用。</li>'}</ul>`}</details>`;
}
async function monitorIntake(db,env,from){
 if(!await db.first("SELECT 1 AS ok FROM sqlite_schema WHERE name='ai_v2_intake_events'"))return '<p>真实漏斗待执行 024 迁移，历史数据未补造。</p>';
 const until=from+86400;
 const status=typeof opsCollectorStatus==='function'?await opsCollectorStatus(db):null;
 let fixedCapacity=null,activeCapacity=null;try{const config=JSON.parse(status?.config||'{}');fixedCapacity=config.fixedCapacity||null;activeCapacity=config.activeCapacity||null;}catch{}
 const capacityText=fixedCapacity&&Number.isInteger(fixedCapacity.batch)&&Number.isInteger(fixedCapacity.dailyFetches)?'采集器上报：固定每批 '+fixedCapacity.batch+' 源、每日最多 '+fixedCapacity.dailyFetches+' 次；'+(fixedCapacity.expanded?'固定小时内补充两批；待核验保护线 '+Number(fixedCapacity.backlog)+' 条。':'基础轮询。'):'固定容量等待采集器上报。';
 const activeText=activeCapacity&&Number.isInteger(activeCapacity.rounds)&&Number.isInteger(activeCapacity.selected)&&Number.isInteger(activeCapacity.searches)&&Number.isInteger(activeCapacity.fetches)?'主动研究每日最多 '+activeCapacity.rounds+' 轮，每轮搜索 '+activeCapacity.searches+' 次、阅读 '+activeCapacity.fetches+' 次、精选 '+activeCapacity.selected+' 篇。'+(activeCapacity.expanded?'主动研究月度子上限 ¥'+(Number(activeCapacity.monthlyMicro)/1000000).toFixed(0)+'。':''):'主动研究容量等待采集器上报。';
 const poll=await db.first('SELECT count(*) polls,coalesce(sum(ok),0) successful,coalesce(sum(returned),0) returned,coalesce(sum(registered),0) registered FROM ai_v2_poll_metrics WHERE observed>=? AND observed<?',from,until);
 const tracks=await db.all("SELECT CASE WHEN source='deepseek-active' THEN '主动采集' ELSE '固定信源' END AS track,count(*) polls,coalesce(sum(ok),0) successful,coalesce(sum(returned),0) returned,coalesce(sum(registered),0) registered FROM ai_v2_poll_metrics WHERE observed>=? AND observed<? GROUP BY 1",from,until);
 const slots=await db.first("SELECT 1 FROM sqlite_schema WHERE name='ai_v2_discovery_slots'")?await db.all('SELECT track,reason,count(*) n FROM ai_v2_discovery_slots WHERE observed>=? AND observed<? GROUP BY track,reason',from,until):[];
 const slotCount=slots.reduce((n,r)=>n+Number(r.n),0);
 const activeCount=slots.reduce((n,r)=>n+(r.track==='active'?Number(r.n):0),0);
 const allocation=slotCount?'主动分配 '+activeCount+'/'+slotCount+'，偏离目标 '+(100*activeCount/slotCount-50).toFixed(1)+' 个百分点 · '+slots.map(r=>(r.track==='active'?'主动':'固定')+monitorEsc(r.reason)+' '+Number(r.n)).join(' · '):'暂无调度记录';
 const uniqueDOI=await db.first("SELECT 1 FROM sqlite_schema WHERE name='ai_v2_discovery_touches'")?await db.all('SELECT track,count(*) n FROM ai_v2_discovery_touches WHERE first_seen>=? AND first_seen<? GROUP BY track',from,until):null;
 const doiSummary=uniqueDOI?['active','fixed'].map(t=>(t==='active'?'主动':'固定')+' '+Number(uniqueDOI.find(r=>r.track===t)?.n||0)).join(' / '):'—';
 const totalPolls=tracks.reduce((n,r)=>n+Number(r.polls),0);
 const activePolls=Number(tracks.find(r=>r.track==='主动采集')?.polls||0);
 const balance=totalPolls?'实际轮询占比 · 主动 '+(activePolls*100/totalPolls).toFixed(1)+'% / 固定 '+((totalPolls-activePolls)*100/totalPolls).toFixed(1)+'% · 主动偏离目标 '+(activePolls*100/totalPolls-50).toFixed(1)+' 个百分点':'当日暂无轮询记录';
 const trackSummary=tracks.map(r=>`${r.track}：成功轮询 ${Number(r.successful)}/${Number(r.polls)}，返回候选 ${Number(r.returned)}，新增 ${Number(r.registered)}`).join(' · ');
 const overlap=await db.first("SELECT 1 FROM sqlite_schema WHERE name='ai_v2_discovery_touches'")?await db.first("SELECT count(b.doi) n,count(CASE WHEN a.first_seen>=? AND a.first_seen<? AND (b.doi IS NULL OR a.first_seen<b.first_seen) THEN 1 END) incremental FROM ai_v2_discovery_touches a LEFT JOIN ai_v2_discovery_touches b ON a.doi=b.doi AND b.track='fixed' WHERE a.track='active'",from,until):null;
 const activeSpend=env&&!monitorBudgetShared(env)?await budgetDB(db).first("SELECT coalesce(sum(coalesce(actual,reserved)),0) n FROM ai_v2_spend WHERE created>=? AND created<? AND request LIKE 'active:%'",from,until):null;
 const stages=await db.all(`SELECT stage,count(*) n FROM ai_v2_intake_events WHERE observed>=? AND observed<? GROUP BY stage`,from,until);
 const counts=Object.fromEntries(stages.map(r=>[r.stage,Number(r.n)]));
 const cohort=await db.first(`SELECT count(*) discovered,
 coalesce(sum(EXISTS(SELECT 1 FROM ai_v2_intake_events e WHERE e.candidate=COALESCE(json_extract(c.payload,'$.canonicalCandidate'),d.candidate) AND e.stage='verified')),0) verified,
 coalesce(sum(EXISTS(SELECT 1 FROM ai_v2_intake_events e WHERE e.candidate=COALESCE(json_extract(c.payload,'$.canonicalCandidate'),d.candidate) AND e.stage='admitted')),0) admitted,
 coalesce(sum(EXISTS(SELECT 1 FROM ai_v2_intake_events e WHERE e.candidate=COALESCE(json_extract(c.payload,'$.canonicalCandidate'),d.candidate) AND e.stage='translated')),0) translated
 FROM ai_v2_intake_events d JOIN ai_v2_candidates c ON c.id=d.candidate WHERE d.stage='discovered' AND d.observed>=? AND d.observed<? AND json_extract(c.payload,'$.canonicalCandidate') IS NULL`,from,until);
 const byTrack=await db.all(`SELECT CASE WHEN json_extract(c.payload,'$.discoveryOrigin.provider')='deepseek-active' THEN '主动采集' ELSE '固定信源' END track,
 count(*) discovered,
 sum(EXISTS(SELECT 1 FROM ai_v2_intake_events e WHERE e.candidate=c.id AND e.stage='verified')) verified,
 sum(EXISTS(SELECT 1 FROM ai_v2_intake_events e WHERE e.candidate=c.id AND e.stage='admitted')) admitted,
 sum(EXISTS(SELECT 1 FROM ai_v2_intake_events e WHERE e.candidate=c.id AND e.stage='translated')) translated,
 sum(EXISTS(SELECT 1 FROM ai_v2_translation_jobs j JOIN publication_auto_history h ON h.item=j.item WHERE j.candidate=c.id)) published
 FROM ai_v2_candidates c JOIN ai_v2_intake_events d ON d.candidate=c.id AND d.stage='discovered'
 WHERE d.observed>=? AND d.observed<? AND json_extract(c.payload,'$.canonicalCandidate') IS NULL GROUP BY 1`,from,until);
 const activePublished=Number(byTrack.find(r=>r.track==='主动采集')?.published||0);
 const activeUnit=activeSpend&&activePublished?monitorMoney(Number(activeSpend.n)/activePublished):'—';
 const trackCohort=byTrack.map(r=>`${r.track}：新增 ${Number(r.discovered)} / 核验 ${Number(r.verified)} / 准入 ${Number(r.admitted)} / 翻译 ${Number(r.translated)} / 出版 ${Number(r.published)} · 出版率 ${Number(r.discovered)?(100*r.published/r.discovered).toFixed(1)+"%":"—"}`).join(' · ');
 const publications=await db.first('SELECT count(*) n FROM publication_auto_history WHERE published_at>=? AND published_at<?',from,until);
 const published=Number(publications.n),pct=(a,b)=>Number(b)?(100*Number(a)/Number(b)).toFixed(1)+'%':'—';
 let cost='—';
 if(env&&!monitorBudgetShared(env)&&published){
  const rows=await db.all('SELECT DISTINCT j.candidate FROM publication_auto_history h JOIN ai_v2_translation_jobs j ON j.item=h.item WHERE h.published_at>=? AND h.published_at<?',from,until);
  let total=0,matched=0;
  const scope='doc:'+legacyScope(env)+':';
  for(let i=0;i<rows.length;i+=50){
   const prefixes=rows.slice(i,i+50).map(row=>scope+encodeURIComponent(row.candidate)+':');
   const entry=await budgetDB(db).first(`SELECT count(DISTINCT p.value) matched,
    coalesce(sum(coalesce(s.actual,s.reserved)),0) cost
    FROM json_each(?) p CROSS JOIN ai_v2_spend s
    WHERE s.request>=p.value AND s.request<p.value||'~'`,JSON.stringify(prefixes));
   matched+=Number(entry.matched);total+=Number(entry.cost);
  }
  if(matched)cost=monitorMoney(total/matched)+'（有可归属账本 '+matched+'/'+published+' 篇；含预留）';
 }
 return `<h4>真实采集漏斗（024 迁移后事件）</h4><p>成功轮询 ${poll.successful}/${poll.polls} · 返回合规候选 ${poll.returned} · 新增记录 ${poll.registered} · 有效发现率 ${pct(poll.registered,poll.returned)}</p>
 <p>对照目标 50% / 50% · ${allocation}。固定信源每轮可查多个来源， ${activeText} ${capacityText}固定接口抓取无模型调用费。当前主动搜索${env?.AI_V2_ACTIVE_DISCOVERY==='true'?'开启':'关闭'}。</p><p>${balance}</p><p>${trackSummary||'暂无双轨数据'}</p><p>当日各渠道首次发现的去重 DOI：${doiSummary} · 跨轨重复 DOI（累计）：${overlap?Number(overlap.n):'—'} · 主动采集直接费用（含预留）：${activeSpend?monitorMoney(Number(activeSpend.n)):'—'}</p><p>主动轨纯增量（当日独占或率先发现） ${overlap?Number(overlap.incremental):"—"} 个 DOI · 当日主动轨入库后已出版 ${activePublished} 篇 · 单篇采集直接成本（含预留） ${activeUnit}</p><p>当日发现队列（首次入库归因，截至当前）：${trackCohort||'暂无数据'}</p><p>当日新增 ${counts.discovered||0} · 全文核验 ${counts.verified||0} · 公开准入 ${counts.admitted||0} · 译文完成 ${counts.translated||0} · 实际自动出版 ${published} · 单篇成本 ${cost}</p>
 <p>当日发现队列（排除已关联别名，统计截至当前） ${cohort.discovered} · 全文获取率 ${pct(cohort.verified,cohort.discovered)} · 准入率 ${pct(cohort.admitted,cohort.verified)} · 翻译成功率 ${pct(cohort.translated,cohort.admitted)}。调度次数不计入任何产出指标。</p>`;
}
async function monitorPipeline(db, filters,env) {
  const {day,queue,queueStage,queueState} = filters;
  const candidateState = queueStage==='candidate' ? queueState : '';
  const translationState = queueStage==='translation' ? queueState : '';
  const itemState = queueStage==='library' ? queueState : '';
  const from = monitorDayStart(day);
  const offset = (queue-1)*20;
  const [candidateCounts,jobCounts,itemCounts,reviewCounts,settings,sweep,candidates,jobs,items,runs] = await monitorRows(db,[
    db.stmt('SELECT status code,count(*) n FROM ai_v2_candidates GROUP BY status'),
    db.stmt(`SELECT state code,count(*) n,count(CASE WHEN state='rejected' AND json_array_length(progress,'$.fidelity.manualReview')>0 THEN 1 END) disputed FROM ai_v2_translation_jobs GROUP BY state`),
    db.stmt('SELECT stage code,count(*) n FROM library_items GROUP BY stage'),
    db.stmt("SELECT reason code,count(*) n FROM publication_reviews WHERE status='pending' GROUP BY reason"),
    db.stmt('SELECT c.enabled collect,p.enabled publish FROM curation_settings c JOIN publication_policy p ON c.id=p.id WHERE c.id=1'),
    db.stmt('SELECT observed,config FROM ai_ops_collector_status WHERE id=1'),
    db.stmt(`SELECT id,title,provider,status code,feedback_reason reason,attempts,next_attempt,lease_until,changed
      FROM ai_v2_candidates WHERE (?='' OR status=?) ORDER BY changed DESC,id LIMIT 21 OFFSET ?`,candidateState,candidateState,offset),
    db.stmt(`SELECT j.candidate id,c.title,c.provider,j.state code,j.reason,j.attempts,j.next_attempt,j.lease_until,j.changed,
      CASE WHEN j.state='rejected' AND json_array_length(j.progress,'$.fidelity.manualReview')>0 THEN 1 ELSE 0 END disputed,
      (SELECT count(*) FROM json_each(j.progress,'$.direct')) direct,
      (SELECT count(*) FROM json_each(j.progress,'$.polish')) polish,
      json_extract(j.progress,'$.retry') qualityRetry,
      item.id libraryId,
      (j.state='deferred' AND j.lease_until<=unixepoch() AND j.next_attempt>unixepoch()
        AND json_extract(j.progress,'$.retry') IS NULL
        AND (j.reason LIKE '%HTTP 5%' OR j.reason LIKE '%timeout%' OR j.reason LIKE '%abort%')
        AND NOT EXISTS(SELECT 1 FROM ai_ops_actions a WHERE a.action='ops-retry'
          AND a.target=j.candidate AND a.changed>unixepoch()-3600)) retry
      FROM ai_v2_translation_jobs j JOIN ai_v2_candidates c ON c.id=j.candidate
      LEFT JOIN library_items item ON item.id=j.item WHERE (?='' OR j.state=?) ORDER BY disputed DESC,j.changed DESC,j.candidate LIMIT 21 OFFSET ?`,translationState,translationState,offset),
    db.stmt(`SELECT i.id,json_extract(i.draft,'$.title') title,i.stage code,i.changed,
      json_extract(i.draft,'$.template') template, r.reason,r.issues,r.status reviewStatus
      FROM library_items i LEFT JOIN publication_reviews r ON r.item=i.id
      WHERE ((?='' AND (i.stage IN ('pending','approved') OR r.status='pending')) OR i.stage=?)
      ORDER BY i.changed DESC,i.id LIMIT 21 OFFSET ?`,itemState,itemState,offset),
    db.stmt('SELECT slot,calls,report FROM curation_runs WHERE slot BETWEEN ? AND ? ORDER BY slot DESC',
      Math.ceil(from/(curationLimit.hours*3600)),Math.ceil((from+86400)/(curationLimit.hours*3600))-1),
  ]);
  const enabled = settings[0];
  const hasMore = (queueStage ? [{candidate:candidates,translation:jobs,library:items}[queueStage]] : [candidates,jobs,items]).some(list=>list.length>20);
  const queueLink = (page,label) => `<a data-monitor-link href="/studio/library?${monitorEsc(new URLSearchParams({...filters,queue:page}).toString())}#admin-monitor">${label}</a>`;
  const queueCount = (rows, code) => Number(rows.find(row=>row.code===code)?.n ?? 0);
  const exceptionLink = (stage, code, label, n) => `<a class="admin-stat" href="/studio/library?${monitorEsc(new URLSearchParams({...filters,queue:1,queueStage:stage,queueState:code}))}#admin-monitor" data-monitor-link${n?' data-attention':''}><span>${label}</span><strong>${n}</strong><small>查看任务</small></a>`;
  const pendingReviews = reviewCounts.reduce((sum,row)=>sum+Number(row.n),0);
  const reportAge = sweep[0]?.observed;
  const reportState = !reportAge ? '未上报' : reportAge>time()+60 || time()-reportAge>7200 ? '报告过期' : '近期已上报';
  const counts = rows => rows.map(row=>monitorEsc(monitorJobLabel(row.code))+' '+row.n).join(' · ') || '暂无记录';
  const stageLinks = (stage, entries) => entries.map(row=>`<a data-monitor-link href="/studio/library?${monitorEsc(new URLSearchParams({...filters,queue:1,queueStage:stage,queueState:row.code}))}#admin-monitor">${monitorEsc(monitorJobLabel(row.code))} <strong>${row.n}</strong></a>`).join('');
  const funnel = monitorBars([
    ['采集候选',candidateCounts.reduce((n,row)=>n+row.n,0)],
    ['通过候选审核',candidateCounts.find(row=>row.code==='accepted')?.n ?? 0],
    ['进入翻译',jobCounts.reduce((n,row)=>n+row.n,0)],
    ['翻译队列已发布',jobCounts.find(row=>row.code==='published')?.n ?? 0],
  ],'当前留存记录分布（各阶段独立计数）');
  const rows = (list, key) => `<ul class="admin-records">${list.slice(0,20).map(row=>`<li><details data-monitor-key="${key}-${monitorEsc(row.id)}${row.disputed?'-dispute-'+Number(row.changed):''}">
    <summary>${monitorEsc(row.title||row.id)} · ${monitorEsc(row.disputed?'译文争议待人工复核':key==='translation' && /^成人专区/.test(row.reason||'') && row.code==='ready'?'私密人工审核':monitorJobLabel(row.code))}</summary>
    <p>${monitorEsc(row.provider||'')} · 更新 ${monitorDate(row.changed)} · 当前尝试计数 ${row.attempts}
      · 下次可尝试 ${monitorDate(row.next_attempt)}
      ${row.code==='running'? ' · 租约截止 '+monitorDate(row.lease_until):''}</p>
    ${key==='translation'?`<p>直译已保存 ${row.direct} 段 · 校订已保存 ${row.polish} 段${row.qualityRetry?' · 当前返工 '+row.qualityRetry+' 次':''}</p>`:''}
    ${row.reason?`<p>${monitorEsc(row.reason)}</p>`:''}
    <p><button type="button" data-monitor-task="${monitorEsc(row.id)}">${row.disputed?'查看争议译文与任务成本':'查看检查点与任务成本'}</button></p>
    <div data-monitor-task-result></div>
    ${row.libraryId?`<a href="/studio/library/${encodeURIComponent(row.libraryId)}">打开馆藏记录</a>`:''}
    ${row.retry?libraryForm('ops-retry',monitorEsc(row.id),null,'','确认将任务重新排队？'):''}</details></li>`).join('')||'<li>暂无任务。</li>'}</ul>`;
  const runItems = runs.map(run=>{
    let report;
    try { report=JSON.parse(run.report); } catch { report=null; }
    const values = [['scanned','检查'],['pending','保存'],['autoPublished','自动出版'],['errors','错误']];
    return `<li>${monitorDate(run.slot*curationLimit.hours*3600)} 批次 · AI 调用 ${run.calls}
      · ${report?values.filter(([k])=>Number.isFinite(report[k])).map(([k,label])=>label+' '+report[k]).join(' · '):'无批次完成记录'}</li>`;
  });
  const work=[...candidateCounts,...jobCounts,...itemCounts].filter(r=>Number(r.n)>0);
  const activity=work.some(r=>r.code==='running')?'running':
    pendingReviews||work.some(r=>['pending','queued','ready','approved','metadata','accepted'].includes(r.code))?'waiting':'idle';
  return `<section class="monitor-section" data-activity="${activity}"><h3>出版流水线</h3>
    <div class="monitor-health-grid" aria-label="流水线运行概况">
      <div><span>采集开关</span><strong>${enabled?(enabled.collect?'开启':'暂停'):'未记录'}</strong></div>
      <div><span>自动出版策略</span><strong>${enabled?(enabled.publish?'开启':'暂停'):'未记录'}</strong></div>
      <div><span>采集 Worker</span><strong>${reportState}</strong><small>${monitorDate(reportAge)}</small></div>
    </div>
    <h4>需要关注</h4>
    <div class="admin-stats monitor-exceptions">
      ${exceptionLink('translation','rejected','译文争议待人工复核',Number(jobCounts.find(r=>r.code==='rejected')?.disputed||0))}
      <a class="admin-stat" href="#admin-publication" data-admin-tab="admin-publication"${pendingReviews?' data-attention':''}><span>待处理抽检与隔离</span><strong>${pendingReviews}</strong><small>查看审核</small></a>
      ${exceptionLink('candidate','deferred','暂缓候选',queueCount(candidateCounts,'deferred'))}
      ${exceptionLink('translation','deferred','暂缓翻译',queueCount(jobCounts,'deferred'))}
    </div>
    <p class="hint">争议译文需逐段确认。暂缓任务会按计划重试。</p>
    <p>采集 ${enabled?(enabled.collect?'开启':'暂停'):'未记录'} · 自动出版策略 ${enabled?(enabled.publish?'开启':'暂停'):'未记录'}
    · 采集 Worker 最近上报 ${monitorDate(sweep[0]?.observed)}</p>
    <p><a href="#admin-acquisition" data-admin-tab="admin-acquisition">暂停或恢复采集</a> · <a href="#admin-publication" data-admin-tab="admin-publication">出版与隔离设置</a></p>
    <h4>${monitorEsc(day)} 采集批次</h4><ul class="admin-records">${runItems.join('') || '<li>当天无批次记录。</li>'}</ul>
     ${funnel}
    <p>${queueStage? `当前筛选：${monitorEsc(monitorJobLabel(queueState))} · <a data-monitor-link href="/studio/library?${monitorEsc(new URLSearchParams({...filters,queue:1,queueStage:'',queueState:''}))}#admin-monitor">清除队列筛选</a>` : ''}</p>
    <h4>采集候选与审核</h4><div class="monitor-stage-links">${stageLinks('candidate',candidateCounts)}</div>${!queueStage||queueStage==='candidate'?rows(candidates,'candidate'):''}
    <h4>翻译与出版交接</h4><div class="monitor-stage-links">${stageLinks('translation',jobCounts)}</div><p class="hint">排版与译文入库由同一步完成，数据库没有单独的排版队列。</p>${!queueStage||queueStage==='translation'?rows(jobs,'translation'):''}
    <h4>馆藏审核、排版与出版</h4><div class="monitor-stage-links">${stageLinks('library',itemCounts)}</div><p>待处理抽检与隔离 · ${counts(reviewCounts)}</p>
    <ul class="admin-records">${(queueStage && queueStage!=='library' ? [] : items.slice(0,20)).map(row=>`<li><a href="/studio/library/${encodeURIComponent(row.id)}">${monitorEsc(row.title||row.id)}</a>
      · ${monitorEsc(monitorJobLabel(row.code))} · 版式 ${monitorEsc(row.template||'未登记')} · ${monitorDate(row.changed)}
      ${row.reviewStatus==='pending'?'<p>待处理 · '+monitorEsc(row.reason)+' · '+monitorEsc(row.issues)+'</p>':''}</li>`).join('')||'<li>此页暂无待处理馆藏。</li>'}</ul>
    <nav class="publication-monitor-counts" aria-label="流水线翻页">任务列表第 ${queue} 页
    ${queue>1?queueLink(queue-1,'上一页任务'):''} ${hasMore&&queue<10000?queueLink(queue+1,'下一页任务'):''}</nav></section>`;
}

async function monitorAI(db, env, section) {
  const month = v2BjtDay().slice(0,7);
  const shared = monitorBudgetShared(env);
  const otherScope = monitorOtherScope(env);
  const filter = " WHERE month=? AND request NOT LIKE ? AND request NOT LIKE ?";
  const scope = [month,'legacy:'+otherScope+':%','doc:'+otherScope+':%'];
  const [providerRows, scheduler, financial] = await Promise.all([
    section==='budget'?null:monitorRows(db,[db.stmt('SELECT * FROM ai_ops_providers ORDER BY id'),
      db.stmt('SELECT observed,config FROM ai_ops_collector_status WHERE id=1')]),
    section==='budget'?null:taskControl(db).first('SELECT status,started,finished,last_code,runs FROM ai_ops_scheduler WHERE id=1'),
    shared || section==='live' ? null : monitorRows(budgetDB(db),[
      budgetDB(db).stmt('SELECT model,count(*) calls,coalesce(sum(actual),0) actual,'+
        'coalesce(sum(CASE WHEN actual IS NULL THEN reserved ELSE 0 END),0) reserved FROM ai_v2_spend'+filter+' GROUP BY model',...scope),
      budgetDB(db).stmt('SELECT model,actual,reserved,created FROM ai_v2_spend'+filter+' ORDER BY created DESC,request LIMIT 20',...scope),
      budgetDB(db).stmt('SELECT reason FROM ai_v2_budget_faults WHERE month=?',month),
    ]),
  ]);
  const [providers, collector] = providerRows || [[],[]];
  const reported = collector[0];
  const config = reported ? JSON.parse(reported.config) : null;
  const fresh = reported?.observed <= time()+60 && time()-reported?.observed <=7200;
  const flag = enabled => enabled ? '开' : '关';
  let budget = '<p>此环境配置了共享预算保护。账本金额与调用明细在此环境隐藏。</p>';
  if (financial) {
    const [models, logs, faults] = financial;
    const cap = await v2BudgetCap(db);
    const globalSpent=await v2Spend(db);
    const total = models.reduce((sum,m)=>sum+m.actual+m.reserved,0);
    const settled = models.reduce((sum,m)=>sum+m.actual,0);
    budget = `<div class="monitor-health-grid monitor-budget-grid" aria-label="月度预算概况">
      <div><span>月度上限</span><strong>${monitorMoney(cap)}</strong></div>
      <div><span>全账本占用</span><strong>${monitorMoney(globalSpent)}</strong></div>
      <div><span>剩余预算</span><strong>${monitorMoney(Math.max(0,cap-globalSpent))}</strong></div>
      <div><span>本作用域预留</span><strong>${monitorMoney(total-settled)}</strong></div>
    </div><p>${month} · 月度上限 ${monitorMoney(cap)} · 本作用域已结算 ${monitorMoney(settled)} · 未结算预留 ${monitorMoney(total-settled)}
      · 全账本占用 ${monitorMoney(globalSpent)} · 剩余 ${monitorMoney(Math.max(0,cap-globalSpent))}</p>
      ${cap>0?`<progress aria-label="月度预算已占用" max="${cap}" value="${Math.max(0,Math.min(cap,globalSpent))}"></progress>`:'<p class="hint">月度上限为零。</p>'}
      <p>金额来自站内账本估算。月度限额由执行端依据完整账本判定。${faults[0]?' 本月账本异常 · '+monitorEsc(faults[0].reason):''}</p>
      <details data-monitor-key="cost-models"><summary>月度模型成本</summary><ul class="admin-records">
      ${models.map(m=>`<li>${monitorEsc(m.model)} · ${m.calls} 笔 · 已结算 ${monitorMoney(m.actual)} · 预留 ${monitorMoney(m.reserved)}</li>`).join('')||'<li>本月暂无账本记录。</li>'}</ul></details>
      <details data-monitor-key="cost-log"><summary>最近 20 笔付费调用账本</summary><ul class="admin-records">
      ${logs.map(m=>`<li>${monitorDate(m.created)} · ${monitorEsc(m.model)} ·
      ${m.actual===null?'待结算 '+monitorMoney(m.reserved):'已结算 '+monitorMoney(m.actual)}</li>`).join('')||'<li>本月暂无账本记录。</li>'}</ul></details>`;
  }
  if(section==='budget') return `<section><h3>预算账本与成本</h3>${budget}</section>`;
  return `<section><h3>模型与调度</h3>${section==='live'?'':budget}
    <p>采集 Worker · ${config ? '上报 '+monitorDate(reported.observed)+' · 付费'+flag(config.paid)+' · V2 发布'+flag(config.publish)+
      (time()-reported.observed>7200?' · 报告超过两小时':'')+(config.release?' · Worker 提交 '+monitorEsc(config.release):'') : '等待上报'}</p>
    <p>调度 · ${monitorEsc(({running:'运行中',ok:'最近执行成功',failed:'最近执行失败',idle:'空闲'})[scheduler?.status]||'未记录')}
      · 累计执行 ${scheduler?.runs??0} 次（含空闲） · 开始 ${monitorDate(scheduler?.started)} · 完成 ${monitorDate(scheduler?.finished)}
      ${scheduler?.last_code?' · '+monitorEsc(scheduler.last_code):''}</p>
    <ul class="admin-records">${providers.map(p=>`<li><details data-monitor-key="provider-${monitorEsc(p.id)}"><summary>
      ${monitorEsc(opsProviders[p.id]||p.id)} · ${p.paused?'暂停':fresh&&config?.providers?.[p.id]===false?'未配置':p.id==='deepseek'&&fresh&&config?.paid===false?'付费锁定':p.open_until>time()?'熔断':p.last_failure>p.last_ok?'最近失败':p.last_ok?'最近成功':'尚无调用记录'}</summary>
      <p>成功 ${p.calls_ok} · 失败 ${p.calls_failed} · 最近错误 ${monitorEsc(p.last_code||'未记录')}
      · 最后成功 ${monitorDate(p.last_ok)} · 最近失败 ${monitorDate(p.last_failure)} · 熔断截止 ${monitorDate(p.open_until)}</p></details></li>`).join('')||'<li>暂无模型状态。</li>'}</ul>
    <p><a href="#admin-ai" data-admin-tab="admin-ai">查看配额与模型管理</a></p></section>`;
}

function monitorShell(params) {
  const filters = monitorFilters(params);
  const option = (value,label,selected) => '<option value="'+monitorEsc(value)+'"'+(value===selected?' selected':'')+'>'+monitorEsc(label)+'</option>';
  return `<section id="admin-monitor" class="admin-panel publication-monitor" aria-labelledby="publication-monitor-title">
    <div class="monitor-title"><div><p class="admin-kicker">PUBLICATION / OPERATIONS</p><h2 id="publication-monitor-title">出版监控中心</h2></div><button type="button" id="publication-monitor-refresh">立即刷新</button></div>
    <form id="publication-monitor-filters" class="admin-filter" method="get" action="/studio/library#admin-monitor">
      <label>出版日期<input type="date" name="day" value="${monitorEsc(params.get('day')?filters.day:'')}" max="${v2BjtDay()}"></label>
      <label>栏目<select name="module">${option('','全部栏目',filters.module)}${[...modules,'daily-life','unassigned'].map(key=>option(key,monitorModule(key),filters.module)).join('')}</select></label>
      <label>版权记录<select name="rights">${[['','全部'],['recorded','有权利记录'],['missing','缺少权利记录']].map(([v,l])=>option(v,l,filters.rights)).join('')}</select></label>
      <label>中文译文<select name="translation">${[['','全部'],['translated','有中文译文'],['other','其他状态']].map(([v,l])=>option(v,l,filters.translation)).join('')}</select></label>
      <button type="submit">查询出版记录</button><a data-monitor-link href="/studio/library#admin-monitor">回到今日</a>
    </form>
    <p class="hint">日期留空随北京时间更新；队列与成本按实际运行记录显示。</p>
    <p class="monitor-refresh-status" id="publication-monitor-status" role="status">正在等待实时数据。</p>
    <div id="publication-monitor-content"></div>
    <p class="monitor-refresh-status" id="publication-monitor-stats-status" role="status">正在等待汇总数据。</p>
    <div id="publication-monitor-stats"></div></section>`;
}

async function monitorTask(db, env, id) {
  if (!id || id.length>160) fail(400,'任务编号无效。');
  if (!await db.first('SELECT id FROM ai_v2_candidates WHERE id=?',id)) fail(404,'找不到当前环境的任务。');
  const ledger = budgetDB(db);
  const prefix = 'doc:'+legacyScope(env)+':'+encodeURIComponent(id)+':';
  const [steps, spend, dispute] = await Promise.all([
    db.all('SELECT phase,step,changed FROM ai_v2_review_steps WHERE candidate=? ORDER BY changed DESC,phase,step LIMIT 40',id),
    monitorBudgetShared(env)?null:ledger.all(`SELECT model,reserved,actual,created FROM ai_v2_spend
      WHERE request>=? AND request<? ORDER BY created DESC,request LIMIT 20`,prefix,prefix.slice(0,-1)+';'),
    db.first("SELECT progress,source_hash,changed,lease_until FROM ai_v2_translation_jobs WHERE candidate=? AND state='rejected' AND json_array_length(progress,'$.fidelity.manualReview')>0",id),
  ]);
  let panel='';
  if(dispute){
    const rows=fidelityDisputes(JSON.parse(dispute.progress));
    panel='<div class="fidelity-review"><h4>译文争议待人工复核</h4>';
    if(!rows.length)panel+='<p>争议证据不完整，暂停人工确认。</p>';
    else{
      panel+=rows.map(r=>`<article class="fidelity-pair">
        <h5>段落 ${monitorEsc(r.id)}</h5>
        <dl><div><dt>原文引用</dt><dd dir="auto">${monitorEsc(r.sourceQuote)}</dd></div>
        <div><dt>当前校订译文</dt><dd>${monitorEsc(r.text)}</dd></div>
        <div class="fidelity-reason"><dt>Pro 裁决理由</dt><dd>${monitorEsc(r.reason)}</dd></div></dl>
      </article>`).join('');
      panel+='<p class="hint">仅确认以上段落的当前译文。修改译文后将重新复核。</p>';
      if(dispute.lease_until<=Math.floor(Date.now()/1000))panel+=libraryForm('ops-fidelity-accept',monitorEsc(id),null,
        `<input type="hidden" name="reviewToken" value="${monitorEsc(await fidelityReviewToken(id,dispute))}">`,'确认已逐段核对以上争议译文，并继续其余质量检查？');
      else panel+='<p>任务租约尚未结束。</p>';
    }
    panel+='</div>';
  }
  return {environment:legacyScope(env),generatedAt:new Date().toISOString(),html:`${panel}<h4>最近审核检查点</h4><ul>${steps.map(row=>`<li>${monitorEsc(row.phase+' / '+row.step)} · ${monitorDate(row.changed)}</li>`).join('')||'<li>暂无检查点记录。</li>'}</ul>
    <h4>最近可归属的付费记录</h4>${spend===null?'<p>共享账本在此环境隐藏。</p>':`<ul>${spend.map(row=>`<li>${monitorEsc(row.model)} · ${monitorDate(row.created)} · ${row.actual===null?'预留 '+monitorMoney(row.reserved):'已结算 '+monitorMoney(row.actual)}</li>`).join('')||'<li>该任务暂无可归属账本记录。</li>'}</ul>`}`};
}

async function monitorLegacyQueue(db) {
  if (!await legacyReady(db)) fail(503,'旧馆藏任务表尚未就绪。');
  const work = legacyTasks(db);
  const [states, jobs] = await Promise.all([
    work.all('SELECT state,count(*) n FROM legacy_translation_jobs GROUP BY state'),
    work.all(`SELECT article,state,cursor,total,attempts,reason,next_attempt,changed FROM legacy_translation_jobs
      WHERE state<>'published' ORDER BY changed DESC,article LIMIT 20`),
  ]);
  return `<section><h3>旧馆藏任务 · 实时</h3>${monitorBars(states.map(row=>[monitorJobLabel(row.state),row.n]),'任务状态')}
    <ul class="admin-records">${jobs.map(job=>`<li><details data-monitor-key="legacy-live-${monitorEsc(job.article)}">
      <summary>${monitorEsc(job.article)} · ${monitorEsc(monitorJobLabel(job.state))}</summary>
      <p>批次进度 ${job.cursor} / ${job.total} · 尝试 ${job.attempts} 次 · 更新 ${monitorDate(job.changed)}
      · 下次可尝试 ${monitorDate(job.next_attempt)}</p>
      ${job.reason?`<p>${monitorEsc(job.reason)}</p>`:''}
      </details></li>`).join('')||'<li>暂无未发布任务。</li>'}</ul></section>`;
}

async function monitorReport(db, env, params) {
  const filters = monitorFilters(params);
  const section = params.get('section');
  if(section==='controls')return {html:await monitorAIControls(db,env)};
  const live = [['AI 功能开关',()=>monitorAIControls(db,env)],['出版流水线',()=>monitorPipeline(db,filters,env)],['AI 状态与成本',()=>monitorAI(db,env,section)]];
  if(section==='live') live.push(['旧馆藏实时任务',()=>monitorLegacyQueue(db)]);
  const from=monitorDayStart(filters.day);
  const stats = [['采集漏斗',()=>monitorIntake(db,env,from)],['自主研究',()=>monitorActiveResearch(db,env,from)],['新增出版日报',()=>monitorPublications(db,filters)],['旧馆藏翻译',()=>monitorLegacy(db,env)]];
  const views = section==='live'?live:section==='stats'?[...stats,['预算账本',()=>monitorAI(db,env,'budget')]]:[...stats,...live];
  const reports = await Promise.allSettled(views.map(([,read])=>read()));
  const environment = legacyScope(env)==='preview'?'预览':'正式';
  return {
    generatedAt:new Date().toISOString(), environment,
    partial:reports.some(result=>result.status==='rejected'),
    html:'<p>环境 · '+environment+' · 所有时间均为北京时间</p>'+
      reports.map((result,index)=>{
        if(result.status==='fulfilled')return result.value;
        const [title]=views[index];
        console.error('Publication monitor section unavailable');
        return '<section><h3>'+title+'</h3><p role="alert">数据暂不可用。请检查当前环境的数据库连接和迁移。</p></section>';
      }).join(''),
  };
}

async function adminOverview(db,env) {
  const parts = await Promise.allSettled([
    db.batch([
      db.stmt("SELECT count(*) n FROM ai_v2_candidates WHERE status='deferred'"),
      db.stmt("SELECT count(*) n FROM ai_v2_translation_jobs WHERE state='deferred'"),
      db.stmt("SELECT count(*) n FROM publication_reviews WHERE status='pending'"),
      db.stmt('SELECT observed,config FROM ai_ops_collector_status WHERE id=1'),
      db.stmt("SELECT id,last_failure,last_ok,last_code,open_until FROM ai_ops_providers WHERE last_failure>last_ok OR open_until>unixepoch()"),
    ]),
    monitorPublications(db,monitorFilters(new URLSearchParams())),
  ]);
  const overview = parts[0].status==='fulfilled' ? parts[0].value.map(row=>row.results) : null;
  let html = '';
  if (!overview) html += '<p role="alert">运行状态暂不可用，请检查数据库连接。</p>';
  else {
    const [candidate,jobs,reviews,reports,providers] = overview;
    const report=reports[0];
    const stale=!report || report.observed>time()+60 || time()-report.observed>7200;
    html += `<div class="admin-stats"><a class="admin-stat" href="/studio/library#admin-monitor"><span>暂缓候选</span><strong>${candidate[0].n}</strong></a><a class="admin-stat" href="/studio/library#admin-monitor"><span>暂缓翻译</span><strong>${jobs[0].n}</strong></a><a class="admin-stat" href="/studio/library#admin-publication"><span>待处理审核</span><strong>${reviews[0].n}</strong></a></div>`;
    const alerts=[];
    if(stale) alerts.push('采集器报告已过期或尚未上报 · '+monitorDate(report?.observed));
    for(const row of providers) alerts.push((opsProviders[row.id]||row.id)+' · 最近错误 '+(row.last_code||'未记录')+' · '+monitorDate(row.last_failure));
    if(jobs[0].n) alerts.push('有 '+jobs[0].n+' 项翻译任务暂缓');
    if(reviews[0].n) alerts.push('有 '+reviews[0].n+' 项审核待处理');
    html += '<h3>需要关注</h3><ul>'+ (alerts.map(item=>'<li>'+monitorEsc(item)+'</li>').join('') || '<li>当前运行记录未显示待处理异常。</li>') + '</ul>';
  }
  if(parts[1].status==='fulfilled') {
    const match=parts[1].value.match(/<figure class="admin-meter">[\s\S]*?<\/figure>/);
    html += match ? match[0] : '<p role="alert">出版趋势暂不可用。</p>';
  } else html += '<p role="alert">出版趋势暂不可用。</p>';
  return {environment:legacyScope(env)==='preview'?'预览':'正式',generatedAt:new Date().toISOString(),partial:parts.some(part=>part.status==='rejected'),html};
}

/* V6.2.5: read-only diagnosis, sourced from persisted operational evidence. */
function diagnosticReason(reason) {
  const value=String(reason||'');
  if (/HTTP[\s-]*402\b|insufficient.balance|余额不足/i.test(value)) return ['需要处理','模型账户可能需要充值；核对官方账户余额。'];
  if (/HTTP[\s-]*(?:401|403)\b|invalid.api.key|无效.*密钥/i.test(value)) return ['需要处理','检查对应模型的 API 密钥与授权。'];
  if (/HTTP[\s-]*429\b|rate.limit|限流/i.test(value)) return ['等待恢复','等待执行端退避；核对限流记录。'];
  if (/HTTP[\s-]*(?:408|5\d\d)\b|timeout|timed.out|abort|超时/i.test(value)) return ['等待恢复','检查模型或来源服务可用性，按原有重试策略执行。'];
  if (/预算|budget/i.test(value)) return ['需要关注','核对本站预算账本与预算锁定原因。'];
  if (/版权|授权|许可|原文|全文/i.test(value)) return ['需要关注','查看原文与授权证据，保留现有出版准入规则。'];
  return ['需要关注','查看原始任务记录及检查点，确认具体原因。'];
}
async function adminDiagnostics(db,env) {
  const now=time(), issues=[], unavailable=[];
  const add=(stage,state,title,evidence,action,href,at,count=null)=>issues.push({stage,state,title,evidence,action,href,at,count});
  const query=async(name,fn)=>{try{return await fn();}catch{unavailable.push(name);return null;}};
  const [collector,scheduler,providers,candidates,jobs,reviews,settings,budget,legacy]=await Promise.all([
    query('采集器上报',()=>db.first('SELECT observed,config FROM ai_ops_collector_status WHERE id=1')),
    query('调度记录',()=>taskControl(db).first('SELECT status,started,finished,last_code FROM ai_ops_scheduler WHERE id=1')),
    query('模型记录',()=>db.all('SELECT id,paused,last_ok,last_failure,last_code,open_until FROM ai_ops_providers ORDER BY id')),
    query('候选任务',()=>db.all("SELECT status code,feedback_reason reason,count(*) n,max(changed) changed,min(next_attempt) next_attempt FROM ai_v2_candidates WHERE status='deferred' OR (status='running' AND lease_until>0 AND lease_until<=?) GROUP BY status,feedback_reason ORDER BY n DESC LIMIT 20",now)),
    query('翻译任务',()=>db.all("SELECT state code,reason,count(*) n,max(changed) changed,min(next_attempt) next_attempt FROM ai_v2_translation_jobs WHERE state='deferred' OR (state='running' AND lease_until>0 AND lease_until<=?) GROUP BY state,reason ORDER BY n DESC LIMIT 20",now)),
    query('人工复核',()=>db.all("SELECT reason,count(*) n FROM publication_reviews WHERE status='pending' GROUP BY reason ORDER BY n DESC LIMIT 20")),
    query('运行开关',()=>db.first('SELECT c.enabled collect,p.enabled publish FROM curation_settings c JOIN publication_policy p ON c.id=p.id WHERE c.id=1')),
    monitorBudgetShared(env)?Promise.resolve(null):query('站内预算',async()=>({cap:await v2BudgetCap(db),spent:await v2Spend(db)})),
    query('旧馆藏任务',async()=>await legacyReady(db)?legacyTasks(db).all("SELECT state code,reason,count(*) n,max(changed) changed,min(next_attempt) next_attempt FROM legacy_translation_jobs WHERE state='held' OR (state='queued' AND attempts>0 AND reason<>'') GROUP BY state,reason ORDER BY n DESC LIMIT 20"):[])
  ]);
  if(!unavailable.includes('采集器上报') && (!collector || collector.observed>now+60 || now-collector.observed>7200)) add('基础设施','需要关注','采集器运行报告缺失或过期','最近上报：'+monitorDate(collector?.observed),'核对 Worker 定时触发、部署及运行日志。','#admin-monitor',collector?.observed);
  if(scheduler?.status==='failed')add('调度','需要关注','最近调度执行失败',scheduler.last_code||'未记录错误代码','检查执行端调度记录。','#admin-monitor',scheduler.finished||scheduler.started);
  if(settings && !settings.collect)add('采集','已暂停','采集开关已关闭','当前设置为暂停','如需恢复，前往采集中心核对设置。','#admin-acquisition');
  if(settings && !settings.publish)add('出版','已暂停','自动出版策略已关闭','当前设置为暂停','如需恢复，前往抽检与隔离核对设置。','#admin-publication');
  for(const p of providers||[]) {
    if(p.paused)continue;
    if(!(p.open_until>now||p.last_failure>p.last_ok))continue;
    const [state,action]=diagnosticReason(p.last_code);
    add('模型',state,(opsProviders[p.id]||p.id)+(p.open_until>now?' · 熔断中':' · 最近调用失败'),p.last_code||'未记录错误代码',action,'#admin-ai',p.last_failure);
  }
  for(const [stage,rows,key] of [['采集与审核',candidates,'candidate'],['翻译与出版交接',jobs,'translation']])for(const row of rows||[]) {
    const expired=row.code==='running';
    const [state,action]=diagnosticReason(row.reason);
    add(stage,expired?'需要关注':row.next_attempt>now?'等待恢复':state,expired?'运行任务租约已过期':'任务暂缓',row.reason||'未记录具体原因',expired?'检查执行端是否已回收租约，勿重复提交任务。':action,'/studio/library?queueStage='+key+'&queueState='+row.code+'#admin-monitor',row.changed,Number(row.n));
  }
  for(const row of legacy||[]){const [state,action]=diagnosticReason(row.reason);add('旧馆藏翻译',row.code==='held'?'需要关注':row.next_attempt>now?'等待恢复':state,row.code==='held'?'旧馆藏翻译隔离':'旧馆藏翻译待重试',row.reason||'未记录具体原因',action,'#admin-ai',row.changed,Number(row.n));}
  for(const row of reviews||[])add('出版复核','需要处理','待处理人工复核',row.reason||'未记录原因','打开抽检与隔离，核对原文、译文及权利记录。','#admin-publication',null,Number(row.n));
  if(budget&&budget.spent>=budget.cap)add('资金','需要处理','本站预算已达上限','账本占用 '+monitorMoney(budget.spent)+' / '+monitorMoney(budget.cap),'核对账本，维持站内预算限制。','#admin-ai');
  for(const label of unavailable)add('数据','数据不可用',label+'读取失败','本次查询未取得记录','检查数据库绑定与迁移；重新检测。','#admin-diagnostics');
  const rank={'需要处理':0,'需要关注':1,'数据不可用':2,'等待恢复':3,'已暂停':4};
  issues.sort((a,b)=>rank[a.state]-rank[b.state]||(b.at||0)-(a.at||0));
  return {environment:legacyScope(env)==='preview'?'预览':'正式',generatedAt:new Date().toISOString(),partial:unavailable.length>0,issues};
}
function diagnosticsPanel(){
  return '<section id="admin-diagnostics" class="admin-panel" hidden><div class="admin-panel-heading"><h2>AI 故障诊断</h2><button type="button" data-diag-refresh>重新检测</button></div><p class="hint">依据任务记录与运行报告诊断。各环节计数可能重叠。</p><p class="monitor-refresh-status" data-diag-status role="status">等待检测</p><div data-diag-content></div></section>';
}

/* Read-only account balance; never call the completion endpoint or submit payment. */
async function deepSeekBalance(env) {
  const key=env.DEEPSEEK_BALANCE_API_KEY || env.DEEPSEEK_API_KEY;
  if(typeof key!=='string'||!key.trim())return {configured:false,error:'当前 Pages 环境尚未配置余额查询密钥。请在本环境 Secret 中配置 DEEPSEEK_BALANCE_API_KEY。'};
  try {
    const response=await fetch('https://api.deepseek.com/user/balance',{method:'GET',headers:{Authorization:'Bearer '+key},redirect:'manual',signal:AbortSignal.timeout(8000)});
    if(!response.ok)return {configured:true,error:'官方余额接口 HTTP '+response.status};
    const data=await response.json();
    const valid=value=>typeof value==='string' && /^\d{1,15}(?:\.\d{1,8})?$/.test(value);
    const balances=Array.isArray(data.balance_infos)?data.balance_infos.filter(b=>b&&['CNY','USD'].includes(b.currency)&&valid(b.total_balance)&&valid(b.granted_balance)&&valid(b.topped_up_balance)).map(b=>({currency:b.currency,total:b.total_balance,granted:b.granted_balance,toppedUp:b.topped_up_balance})):[];
    if(typeof data.is_available!=='boolean'||!balances.length)return {configured:true,error:'官方余额响应格式异常。'};
    return {configured:true,available:data.is_available,balances,generatedAt:new Date().toISOString()};
  } catch {return {configured:true,error:'官方余额查询暂不可用，请稍后重试。'};}
}
function deepSeekFundingPanel(){
  return '<section class="provider-funding" aria-labelledby="funding-title"><div class="admin-panel-heading"><h3 id="funding-title">DeepSeek API 账户</h3></div><p data-balance-status role="status">点击刷新余额，读取官方账户信息。</p><div data-balance-content></div><div class="funding-actions"><a class="admin-button primary" href="https://platform.deepseek.com/top_up" target="_blank" rel="noopener noreferrer">前往官方充值 ↗</a><button type="button" data-balance-refresh>刷新余额</button><a class="admin-button" href="https://platform.deepseek.com/transactions" target="_blank" rel="noopener noreferrer">账单记录 ↗</a></div><p class="funding-note">官方账户余额与站内月度预算独立。充值不会修改本站预算上限。</p></section>';
}
