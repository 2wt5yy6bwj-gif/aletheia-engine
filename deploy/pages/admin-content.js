const adminContentTemplates = ['essay','paper','classic','visual'];
const adminContentStage = [
  ['draft','草稿'],['pending','待审核'],['approved','已批准'],['published','已发布'],
  ['rejected','已拒绝'],['withdrawn','已撤回'],['archived','已归档'],['legacy','旧版隔离'],
  ['unverified','缺少相关性证据'],['eligible','公开候选'],
];

function adminContentFilters(params) {
  const valid = (name, values) => values.includes(params.get(name)) ? params.get(name) : '';
  return {
    kind: params.get('kind')==='editorial'?'editorial':'collection',
    q: (params.get('q')||'').trim().slice(0,100),
    stage: valid('stage',adminContentStage.map(([code])=>code)),
    module: valid('contentModule',modules),
    health: valid('health',['rights','original','translation','layout']),
    page: Math.max(1,Math.min(10000,parseInt(params.get('contentPage'),10)||1)),
    offset: Math.max(0,Math.min(200000,parseInt(params.get('items'),10)||0)),
  };
}

async function adminContentRows(db, filters) {
  const collection = filters.kind==='collection';
  const doc = collection?'i.draft':'a.draft';
  const field = path=>`json_extract(${doc}, '$.${path}')`;
  const present = sql=>`length(trim(coalesce(${sql},'')))>0`;
  const title = field('title');
  const stage = collection?'i.stage':"CASE WHEN a.published IS NULL THEN 'draft' ELSE 'published' END";
  const author = collection?'s.author':field('thinker');
  const label = collection?'s.label':field('sourceInfo.originalTitle');
  const sourceURL = collection?'s.url':field('sourceInfo.sourceUrl');
  const module = collection?`coalesce(nullif(${field('module')},''),nullif(${field('acquisition.quality.selectedModule')},''),
    CASE WHEN s.topic='精神分析' THEN 'psychoanalysis' ELSE 'classical' END)`:field('module');
  const layout = `coalesce(${field('content.version')}=1 AND json_array_length(${doc},'$.content.sections')>0,0)`;
  const rights = collection?`s.state<>'revoked' AND s.url LIKE 'https://%' AND s.evidence LIKE 'https://%' AND ${present('s.rights')}`:
    present(field('sourceInfo.sourceRights'));
  const hasSections = heading=>`EXISTS(SELECT 1 FROM json_each(${doc},'$.sections') part
    WHERE (${heading.map(prefix=>`json_extract(part.value,'$.heading') LIKE '${prefix}%'`).join(' OR ')})
    AND length(trim(coalesce(json_extract(part.value,'$.body'),'')))>0)`;
  const original = collection?`${present(field('acquisition.original.body'))}
    AND trim(${field('acquisition.original.body')})<>trim(coalesce(${field('acquisition.original.abstract')},''))
    AND trim(${field('acquisition.original.body')})<>trim(coalesce(${field('summary')},''))`:hasSections(['原文','原注']);
  const translation = collection?`coalesce(${field('acquisition.translation')} IN ('machine','edited'),0)
    AND ${present(field('body'))} AND trim(${field('body')})<>trim(coalesce(${field('summary')},''))`:hasSections(['中文译文','白话译文','原注译文']);
  const source = collection?`library_items i JOIN library_sources s ON s.id=i.source`:'articles a';
  const alias = collection?'i':'a';
  const flags = {rights,original,translation,layout};
  const special = {
    legacy:`${field('curated')}=1 AND coalesce(${field('collectionVersion')},0)<>2`,
    unverified:`${field('curated')}=1 AND ${field('collectionVersion')}=2 AND coalesce(${field('acquisition.quality.version')},0)<>4`,
    eligible:`i.live IS NOT NULL AND i.stage='published' AND s.state<>'revoked' AND ${libraryPublicCapture}`,
  };
  const args = [];
  const where = [];
  if (filters.stage) {
    if (collection && Object.hasOwn(special,filters.stage)) where.push(special[filters.stage]);
    else { where.push(`(${stage})=?`); args.push(filters.stage); }
  }
  if (filters.module) { where.push(`${module}=?`); args.push(filters.module); }
  if (filters.health) where.push(`NOT (${flags[filters.health]})`);
  if (filters.q) {
    const fields = [title, author, label, sourceURL, field('tags'), field('summary'),
      ...(collection?[field('acquisition.original.title'),field('acquisition.doi'),field('acquisition.provider'),'s.topic','s.edition']:[])];
    where.push(`(${fields.map(value=>`instr(lower(coalesce(${value},'')),lower(?))>0`).join(' OR ')})`);
    args.push(...fields.map(()=>filters.q));
  }
  const pageSize = 25;
  const skip = filters.offset || (filters.page-1)*pageSize;
  const lastChanged = collection?'i.changed':'(SELECT changed FROM article_history WHERE article=a.id ORDER BY revision DESC LIMIT 1)';
  return db.all(`SELECT ${alias}.id,${alias}.revision,${title} title,${stage} stage,${module} module,${author} author,${label} label,
    ${lastChanged} changed,${field('template')} template,${Object.entries(flags).map(([key,value])=>`(${value}) AS ${key}`).join(',')},
    ${collection?`i.source,s.edition,s.state sourceState,i.live IS NOT NULL live,${field('acquisition.license_mode')} track,
    (${special.legacy}) legacy,${field('acquisition.translationQA.passed')} translationQA,
    ${field('acquisition.fidelity.requiresReview')} fidelityReview`:'a.published IS NOT NULL live'}
    FROM ${source} ${where.length?'WHERE '+where.join(' AND '):''}
    ORDER BY changed DESC,${alias}.id LIMIT ? OFFSET ?`,...args,pageSize+1,skip);
}

const adminHealthLabels = {rights:'版权依据',original:'原文正文',translation:'译文正文',layout:'结构化排版'};
function adminHealth(flags, collection) {
  return `<ul class="admin-health">${Object.entries(adminHealthLabels).map(([key,label])=>`<li${flags[key]?'':' data-attention'}>${label} · ${flags[key]?(key==='layout'?'已登记':'有记录'):(key==='layout'?'需查看排版':collection?'缺失或待核验':'未登记')}</li>`).join('')}</ul>`;
}

function adminContentPanel(params, items, env) {
  const filters = adminContentFilters(params);
  const {kind,q,stage,module,health,page,offset} = filters;
  const collection = kind==='collection';
  const opt = (value,label,selected) => `<option value="${monitorEsc(value)}"${value===selected?' selected':''}>${monitorEsc(label)}</option>`;
  const link = (value,label)=>`<a href="/studio/library?${monitorEsc(new URLSearchParams({kind,q,stage,contentModule:module,health,
    contentPage:value}))}#admin-items">${label}</a>`;
  const current = offset?Math.floor(offset/25)+1:page;
  const rows = items?.slice(0,25).map(item=>{
    const id = encodeURIComponent(item.id);
    const target = collection?'/studio/library/'+id:'/preview/'+id+'?article='+id;
    return `<li class="admin-content-record">
      ${collection?`<label><input type="checkbox" name="entry" value="${monitorEsc(item.id+':'+item.revision)}" aria-label="选中 ${monitorEsc(item.title||item.id)}"> 选择</label>`:''}
      <a href="${target}">${monitorEsc(item.title||item.id)}</a>
      ${collection?'':` · <a href="/studio?article=${id}#admin-writing">编辑与版本</a>`}
      <p class="admin-content-meta">${monitorEsc(item.legacy?'旧版隔离':libraryStatus[item.stage]||'草稿')} · ${monitorEsc(monitorModule(item.module))}
        · ${monitorEsc(item.author||'署名未登记')} · ${monitorEsc(item.label||'来源未登记')} · 第 ${item.revision} 版 · 更新 ${monitorDate(item.changed)}</p>
      ${collection?`<p class="admin-content-meta">${monitorEsc(item.edition||'版本未登记')} · ${item.track==='digest'?'导读':item.track==='full_text'?'全文':'轨道未登记'}
        · ${item.translationQA===1?'译文已记录通过质检':item.translationQA===0?'译文质检未通过':'无译文质检结论'}
        ${item.fidelityReview?' · 完整性待复核':''}</p>`:''}
      ${adminHealth(item,collection)}
      </li>`;
  }).join('');
  return `<section id="admin-items" class="admin-panel"><h2>内容与馆藏管理</h2>
    <p>${env.AI_COLLECTOR_PROFILE==='preview'?'预览':'正式'} · ${items?'数据时间 '+monitorDate(time())+'（北京时间）':'数据暂不可用'}
      · 提交筛选或重新载入页面刷新</p>
    <form class="admin-filter" method="get" action="/studio/library#admin-items">
      <label>内容类型<select name="kind">${opt('collection','馆藏',kind)}${opt('editorial','站内文章',kind)}</select></label>
      <label>检索<input name="q" type="search" maxlength="100" placeholder="标题、署名、关键词或来源" value="${monitorEsc(q)}"></label>
      <label>状态<select name="stage">${opt('','全部',stage)}${adminContentStage.map(([value,label])=>opt(value,label,stage)).join('')}</select></label>
      <label>学科<select name="contentModule">${opt('','全部',module)}${modules.map(value=>opt(value,monitorModule(value),module)).join('')}</select></label>
      <label>健康筛选<select name="health">${opt('','全部',health)}${Object.entries(adminHealthLabels).map(([value,label])=>opt(value,label+'待查',health)).join('')}</select></label>
      <button type="submit">检索</button><a href="/studio/library#admin-items">清除</a></form>
    <p>列表显示记录内证据。馆藏详情提供全文准入、术语告警与当前版和历史版对照。</p>
    ${items ? `${collection?'<form data-action="content-batch" data-batch data-confirm="确认对选中馆藏执行批量操作？发布可能替换同一来源当前公开版本。">':''}
      <ul class="admin-records">${rows||'<li>没有符合筛选条件的记录。</li>'}</ul>
      ${collection && rows?`<div class="admin-filter"><label>批量操作<select name="operation">
        <option value="withdraw">撤回已发布</option><option value="publish">发布已批准</option>
        <option value="classify">更改待审馆藏分类</option><option value="archive">归档已拒绝或撤回的馆藏</option>
      </select></label><label>目标学科<select name="targetModule">${opt('','请选择', '')}${modules.map(value=>opt(value,monitorModule(value),'')).join('')}</select></label>
      <button type="submit">执行所选操作</button></div>`:''}
      ${collection?'</form>':''}
      <nav aria-label="内容翻页">${current>1?link(current-1,'上一页'):''} 第 ${current} 页 ${items.length>25&&current<10000?link(current+1,'下一页'):''}</nav>`
    :'<p role="alert">内容查询失败。请重新载入或检查当前库连接。</p>'}</section>`;
}

async function adminContentBatch(db, data, env) {
  const {operation, entries, targetModule} = data;
  if (!['publish','withdraw','classify','archive'].includes(operation) || !Array.isArray(entries) || !entries.length || entries.length>10 ||
    (operation==='classify'&&!modules.includes(targetModule))) fail(400,'请选择 1–10 条记录和有效操作。');
  const decoded = entries.map(entry=>typeof entry==='string' && /^([0-9a-f]{32}):([1-9]\d{0,9})$/.exec(entry));
  if (decoded.some(entry=>!entry) || new Set(decoded.map(entry=>entry[1])).size!==decoded.length) fail(400,'存在无效或重复的馆藏记录。');
  if(operation==='publish'){
    const current = await db.all(`SELECT id,source FROM library_items WHERE id IN (SELECT value FROM json_each(?))`,
      json(decoded.map(entry=>entry[1])));
    if(new Set(current.map(row=>row.source)).size!==current.length) fail(409,'同一来源一次只能选择一个公开版本。');
  }
  const items = [];
  for (const [,id,version] of decoded) {
    const revision = Number(version);
    try {
      if (operation==='classify') {
        const updated = await db.run(`UPDATE library_items SET draft=json_set(draft,'$.module',?),revision=revision+1,action='classify',changed=?
          WHERE id=? AND revision=? AND stage='pending' AND live IS NULL
          AND NOT (coalesce(json_extract(draft,'$.curated'),0)=1 AND coalesce(json_extract(draft,'$.collectionVersion'),0)<>2)
          AND EXISTS (SELECT 1 FROM library_sources WHERE id=source AND state='active')`,targetModule,time(),id,revision);
        if (!updated.meta.changes) fail(409,'状态或版本已变更，或当前记录不可分类。');
      } else {
        await libraryManage(db,operation,{id,revision},env);
      }
      items.push({id,ok:true});
    } catch(error) {
      if (!(error instanceof RequestError)) console.error('Batch content update failed');
      items.push({id,ok:false,error:error instanceof RequestError?error.message:'保存失败，请重新读取记录后核对。'});
    }
  }
  return {items};
}


function adminCollectionDetails(doc,row) {
  const acq = doc.acquisition || {};
  const report = libraryFullTextInspection(doc,row);
  const flags = {
    rights:row.state!=='revoked' && /^https:\/\//i.test(row.evidence) && Boolean(row.rights?.trim()),
    original:Boolean(acq.original?.body?.trim()) && !report.issues.includes('缺少独立原文正文'),
    translation:['machine','edited'].includes(acq.translation) && !report.issues.some(issue=>issue.startsWith('缺少完整中文译文')||issue.startsWith('译文与原文规模')),
    layout:contentPublishing.ready(doc.content),
  };
  const mode = acq.license_mode==='digest'?'导读':acq.license_mode==='full_text'?'全文':'轨道未登记';
  return `<section><h2>内容健康</h2><p>${mode} · ${flags.layout?'结构化阅读器':'纯文本阅读器'} · 版式 ${monitorEsc(adminContentTemplates.includes(doc.template)?doc.template:'未登记')}
    · ${acq.fidelity?.requiresReview?'图表、公式或附录待复核':'无待复核的结构标记'}</p>
    ${adminHealth(flags,true)}${report.issues.length?`<ul>${report.issues.map(issue=>`<li>${monitorEsc(issue)}</li>`).join('')}</ul>`:'<p>已通过现有馆藏全文检查。</p>'}</section>`;
}

function adminVersionComparison(current, selected) {
  const value = (doc,key)=>doc[key] || '未登记';
  const originalLength = doc=>[...(doc.acquisition?.original?.body||'')].length;
  const textLength = doc=>[...(doc.body||'')].length;
  return `<table class="admin-version-table"><caption>当前草稿与所选版比较</caption>
    <thead><tr><th scope="col">字段</th><th scope="col">当前草稿</th><th scope="col">所选版本</th></tr></thead>
    <tbody>${[
      ['标题',value(current,'title'),value(selected,'title')],
      ['摘要',value(current,'summary'),value(selected,'summary')],
      ['专题',value(current,'module'),value(selected,'module')],
      ['版式',value(current,'template'),value(selected,'template')],
      ['原文字数',originalLength(current),originalLength(selected)],
      ['译文字数',textLength(current),textLength(selected)],
      ['正文比较',current.body===selected.body?'正文一致':'正文有改动','可在下方阅读所选版'],
    ].map(([label,before,after])=>`<tr><th scope="row">${label}</th><td>${monitorEsc(before)}</td><td>${monitorEsc(after)}</td></tr>`).join('')}</tbody></table>`;
}
