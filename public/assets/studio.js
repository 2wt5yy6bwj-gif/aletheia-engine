'use strict';

const byId = id => document.getElementById(id);
const editor = byId('editor');
const fields = editor.elements;
const loginForm = byId('login-form');
const enterDesire = new URLSearchParams(window.location.search).get('next') === 'desire';
const preview = byId('preview-dialog');
const frame = byId('preview-frame');
const articleList = byId('article-list');
const saveMessage = byId('save-message');
const editable = ['title','thinker','era','readTime','difficulty','module','summary','template'];
let records = [];
let current = null;
let related = [];
let dirty = false;
let busy = false;
const desireEditor = byId('desire-editor');
const desireForm = byId('desire-editor-form');
const desireFields = desireForm.elements;
const desireStatus = byId('desire-editor-status');
let desireRecords = null;
let desireRecord = null;
let desireDirty = false;
let desireBusy = false;

async function api(path, payload) {
  const response = await fetch('/api/' + path, payload === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  let value;
  try { value = await response.json(); }
  catch { throw new Error(`服务暂时无法响应（HTTP ${response.status}），请稍后重试。`); }
  if (!response.ok) throw new Error(value.error || '操作失败，请重试。');
  return value;
}

function status(record) {
  return record?.hasChanges ? '已发布 · 有未发布修改' : record?.published ? '已发布' : record ? '草稿' : '新文章';
}

function renderList() {
  const query = byId('filter').value.trim().toLowerCase();
  const mode = byId('admin-article-filter').value;
  const counts = { total: records.length, published: records.filter(r => r.published).length, draft: records.filter(r => !r.published).length, changes: records.filter(r => r.published && r.hasChanges).length };
  for (const [key,value] of Object.entries(counts)) byId('admin-count-' + key).textContent = String(value);
  const items = records.filter(r => r.article.title.toLowerCase().includes(query) && (!mode || (mode === 'draft' && !r.published) || (mode === 'published' && r.published) || (mode === 'changes' && r.published && r.hasChanges)));
  articleList.replaceChildren();
  for (const record of items) {
    const item = document.createElement('li');
    const button = document.createElement('button');
    const meta = document.createElement('small');
    button.type = 'button';
    button.textContent = record.article.title;
    if (current?.article.id === record.article.id) button.setAttribute('aria-current', 'true');
    meta.textContent = status(record);
    button.append(meta);
    button.addEventListener('click', () => selectArticle(record));
    item.append(button);
    articleList.append(item);
  }
  if (!items.length) {
    const empty = document.createElement('li');
    empty.textContent = query || mode ? '没有匹配的文章。' : '暂无文章。';
    articleList.append(empty);
  }
}

function renderRelated() {
  const options = byId('related-options');
  const chosen = byId('chosen');
  options.replaceChildren(new Option('请选择…', ''));
  chosen.replaceChildren();
  for (const id of related) {
    const record = records.find(({article}) => article.id === id);
    const title = record?.article.title || id;
    const remove = document.createElement('button');
    remove.type = 'button';
    remove.textContent = title + (record?.published ? ' ×' : '（未发布） ×');
    remove.setAttribute('aria-label', '移除相关阅读：' + title);
    remove.addEventListener('click', () => {
      if (busy) return;
      related = related.filter(value => value !== id);
      dirty = true;
      renderRelated();
      options.focus();
    });
    chosen.append(remove);
  }
  for (const {article, published} of records) {
    if (published && article.id !== current?.article.id && !related.includes(article.id)) {
      options.add(new Option(article.title, article.id));
    }
  }
  byId('add-related').disabled = true;
}

function refreshEditorStatus() {
  byId('article-status').textContent = status(current);
  fields.inSeries.disabled = fields.module.value !== 'psychoanalysis';
  if (fields.inSeries.disabled) fields.inSeries.checked = false;
  editor.querySelector('[value="withdraw"]').hidden = !current?.published;
}

function discardOkay() {
  return !dirty || confirm('还有没保存的修改。离开会丢失这些修改，是否继续？');
}

function selectArticle(record) {
  if (busy || !discardOkay()) return;
  current = record;
  const article = current?.article;
  editor.reset();
  for (const key of editable) {
    if (article) fields[key].value = article[key] ?? (key==='template' ? 'essay' : '');
  }
  for (const key of ['originalTitle','edition','translator','sourceUrl','sourceRights']) {
    fields[key].value = article?.sourceInfo?.[key] ?? '';
  }
  fields.inSeries.checked = !!article?.series || !article;
  fields.tags.value = article?.tags.join('、') || '';
  fields.body.value = article?.sections.map(section =>
    (section.heading ? '## ' + section.heading + '\n' : '') + section.body).join('\n\n') || '';
  related = [...(article?.related || [])];
  editor.hidden = false;
  saveMessage.textContent = '';
  dirty = false;
  refreshEditorStatus();
  renderRelated();
  renderList();
  void loadHistory(article?.id);
  byId('editor-heading').focus({ preventScroll: true });
  editor.scrollIntoView({ block: 'start' });
}

async function loadHistory(id) {
  const container = byId('article-history');
  const list = byId('article-history-list');
  list.replaceChildren();
  container.hidden = !id;
  if (!id) return;
  try {
    const history = await api('articles/history?id=' + encodeURIComponent(id));
    if (current?.article.id !== id) return;
    for (const record of history) {
      const li = document.createElement('li');
      const label = document.createElement('span');
      const state = { baseline:'原有版本',save:'保存草稿',publish:'发布',withdraw:'撤回' }[record.action] || '保存';
      label.textContent = '第 ' + record.revision + ' 版 · ' + state + ' · ' +
        new Date(record.changed * 1000).toLocaleString('zh-CN') + ' ';
      const restore = document.createElement('button');
      restore.type = 'button';
      restore.textContent = '恢复为草稿';
      restore.disabled = record.revision === current.revision;
      restore.addEventListener('click', () => restoreVersion(record.revision));
      li.append(label,restore);
      list.append(li);
    }
    if (!history.length) list.textContent = '暂无历史记录。';
  } catch (error) {
    if (current?.article.id === id) list.textContent = '无法加载历史版本：' + error.message;
  }
}
async function restoreVersion(version) {
  if (!current || busy || !discardOkay() ||
      !confirm('将第 ' + version + ' 版恢复到新的草稿？当前已发布版本不受影响。')) return;
  const id = current.article.id;
  busy = true;
  editor.inert = true;
  try {
    const saved = await api('articles/restore',{id,revision:current.revision,version});
    const index = records.findIndex(item => item.article.id===id);
    if (index >= 0) records[index] = saved;
    dirty = false;
    busy = false;
    editor.inert = false;
    selectArticle(saved);
    saveMessage.textContent = '历史版本已恢复为草稿。请检查后重新发布。';
  } catch (error) {
    saveMessage.textContent = error.message;
  } finally { busy = false; editor.inert = false; }
}
const classification = [
  ['psychoanalysis', ['弗洛伊德','拉康','精神分析','无意识','移情','心理动力','欲望','psychoanalysis','freud','lacan']],
  ['existentialism',['存在主义','现象学','海德格尔','萨特','胡塞尔','existential','phenomenology','heidegger']],
  ['idealism',['康德','黑格尔','理性主义','德国观念论','kant','hegel','idealism']],
  ['poststructural',['福柯','德里达','德勒兹','解构','后结构','foucault','derrida']],
  ['eastern',['儒家','道家','佛学','庄子','孔子','禅宗','道德经','daoism','buddhism']],
  ['classical',['柏拉图','亚里士多德','苏格拉底','斯多葛','plato','aristotle','stoic']],
];
byId('classify-article').addEventListener('click', () => {
  const content = [fields.title.value,fields.summary.value,fields.tags.value,fields.body.value].join(' ').toLowerCase();
  const scores = classification.map(([module,terms]) =>
    [module,terms.reduce((score,word)=>score+(content.includes(word)?1:0),0)]).sort((a,b)=>b[1]-a[1]);
  if (!scores[0][1] || (scores[1] && scores[1][1] === scores[0][1])) {
    byId('classify-status').textContent = '依据不足或分类存在并列，请手动选择分区。';
    return;
  }
  fields.module.value = scores[0][0];
  dirty = true;
  refreshEditorStatus();
  byId('classify-status').textContent = '已建议分区，请核对后发布。';
});
function showLogin() {
  byId('sign-in').hidden = false;
  byId('studio').hidden = true;
  byId('logout').hidden = true;
  byId('studio-desire-link').hidden = true;
  byId('studio-login-destination').hidden = !enterDesire;
  editor.reset();
  editor.hidden = true;
  articleList.replaceChildren();
  byId('chosen').replaceChildren();
  byId('related-options').replaceChildren();
  current = null;
  records = [];
  related = [];
  dirty = false;
  byId('article-history').hidden = true;
  byId('article-history-list').replaceChildren();
  desireEditor.open = false;
  desireForm.reset();
  desireForm.querySelector('fieldset').disabled = true;
  desireStatus.textContent = '';
  byId('desire-access-form').reset();
  byId('desire-access-status').textContent = '';
  desireRecords = null;
  desireRecord = null;
  desireDirty = false;
}

async function showStudio() {
  records = await api('articles');
  byId('studio').hidden = false;
  byId('sign-in').hidden = true;
  byId('logout').hidden = false;
  byId('studio-desire-link').hidden = false;
  byId('message').textContent = '';
  renderList();
  const requested = new URLSearchParams(location.search).get('article');
  const selected = records.find(record=>record.article.id===requested);
  if (selected && location.hash==='#admin-writing') {
    selectArticle(selected);
    return;
  }
  const active = document.querySelector('.admin-nav [aria-current="page"]');
  if (active?.getClientRects().length) active.focus();
  else if (document.querySelector('.pocket-console-disclosure > summary')?.getClientRects().length) document.querySelector('.pocket-console-disclosure > summary').focus({preventScroll:true});
  else byId('new-article').focus();
}

async function continueAfterLogin() {
  if (enterDesire) {
    window.location.replace('/club/desire');
    return;
  }
  if(document.body.hasAttribute('data-pages-studio') && !byId('studio').hasAttribute('data-unified')) { location.reload(); return; }
  await showStudio();
}

loginForm.addEventListener('submit', async event => {
  event.preventDefault();
  const button = event.submitter ?? loginForm.querySelector('button[type="submit"],button:not([type]),input[type="submit"]');
  if (!button || button.disabled) return;
  button.disabled = true;
  try {
    await api('login', {password: loginForm.elements.password.value});
    loginForm.reset();
    if (document.body.hasAttribute('data-pages-studio') && !enterDesire && !byId('studio').hasAttribute('data-unified')) {
      location.reload();
      return;
    }
    await continueAfterLogin();
  } catch (error) {
    byId('message').textContent = error.message;
    loginForm.elements.password.focus();
  } finally {
    button.disabled = false;
  }
});

byId('logout').addEventListener('click', async () => {
  if (busy || desireBusy || !discardOkay() || !desireDiscardOkay()) return;
  try {
    await api('logout', {});
    if (byId('studio').hasAttribute('data-unified')) { location.assign('/owner-login'); return; }
    showLogin();
    byId('message').textContent = '已退出登录。';
    loginForm.elements.password.focus();
  } catch (error) {
    byId('message').textContent = error.message;
  }
});

function desireDiscardOkay() {
  return !desireDirty || confirm('专区章节有未保存的修改，确定离开？');
}

function renderDesireOptions(selected) {
  desireFields.slug.replaceChildren();
  for (const [slug, record] of Object.entries(desireRecords || {})) {
    desireFields.slug.add(new Option((record.title || '未命名章节') + (record.published ? '' : '（草稿）'), slug));
  }
  if (selected && desireRecords?.[selected]) desireFields.slug.value = selected;
  byId('desire-delete').disabled = !desireFields.slug.value;
}

function showDesireChapter() {
  const slug = desireFields.slug.value;
  desireRecord = desireRecords?.[slug] ?? null;
  if (!desireRecord) {
    desireForm.querySelector('fieldset').disabled = true;
    for (const key of ['title', 'summary', 'body']) desireFields[key].value = '';
    desireStatus.textContent = '暂无章节，可点击新建章节。';
    desireDirty = false;
    return;
  }
  for (const key of ['title', 'summary', 'body']) desireFields[key].value = desireRecord[key];
  desireForm.querySelector('fieldset').disabled = false;
  desireStatus.textContent = !desireRecord.published ? '草稿，尚未发布。' : desireRecord.hasChanges ? '有未发布的草稿。' : '当前为已发布版本。';
  desireDirty = false;
}

desireEditor.addEventListener('toggle', async () => {
  if (!desireEditor.open || desireRecords || desireBusy) return;
  desireBusy = true;
  desireStatus.textContent = '正在加载章节…';
  try {
    desireRecords = await api('studio/desire');
    renderDesireOptions();
    showDesireChapter();
  } catch (error) {
    desireStatus.textContent = error.message;
  } finally {
    desireBusy = false;
  }
});

byId('desire-new').addEventListener('click', async () => {
  if (desireBusy || !desireRecords || !desireDiscardOkay()) return;
  desireBusy = true;
  desireForm.inert = true;
  try {
    const title = prompt('请输入新章节标题（1–100 字）');
    if (title === null) return;
    if (!title.trim() || [...title.trim()].length > 100) { desireStatus.textContent = '请输入 1–100 字的章节标题。'; return; }
    const {slug, ...record} = await api('studio/desire/create', {title: title.trim()});
    desireRecords[slug] = record;
    renderDesireOptions(slug);
    showDesireChapter();
  } catch (error) { desireStatus.textContent = error.message; }
  finally { desireBusy = false; desireForm.inert = false; }
  if (desireRecord) desireFields.title.focus();
});

byId('desire-delete').addEventListener('click', async () => {
  if (desireBusy || !desireRecord || !desireDiscardOkay()) return;
  if (!confirm('确定永久删除这个章节及其已发布内容和草稿吗？')) return;
  const slug = desireFields.slug.value;
  desireBusy = true;
  desireForm.inert = true;
  try {
    await api('studio/desire/delete', {slug, revision: desireRecord.revision});
    delete desireRecords[slug];
    renderDesireOptions();
    showDesireChapter();
    desireStatus.textContent = '章节已删除。';
  } catch (error) { desireStatus.textContent = error.message; }
  finally { desireBusy = false; desireForm.inert = false; }
});

desireFields.slug.addEventListener('change', () => {
  if (desireDiscardOkay()) showDesireChapter();
  else desireFields.slug.value = Object.keys(desireRecords).find(slug => desireRecords[slug] === desireRecord);
});
desireForm.addEventListener('input', event => {
  if (event.target !== desireFields.slug) desireDirty = true;
});
desireForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (desireBusy || !desireRecord) return;
  const button = event.submitter ?? desireForm.querySelector('[value="save"]');
  const action = button?.value ?? 'save';
  if (!desireFields.title.value.trim()) { desireStatus.textContent = '请输入章节标题。'; desireFields.title.focus(); return; }
  const payload = Object.fromEntries(new FormData(desireForm));
  payload.revision = desireRecord.revision;
  desireBusy = true;
  desireForm.inert = true;
  desireStatus.textContent = '正在保存…';
  try {
    const saved = await api('studio/desire/' + action, payload);
    desireRecords[payload.slug] = saved;
    renderDesireOptions(payload.slug);
    showDesireChapter();
    desireStatus.textContent = action === 'publish' ? '章节已发布。' : '章节标题与草稿已保存。';
  } catch (error) {
    desireStatus.textContent = error.message;
  } finally {
    desireBusy = false;
    desireForm.inert = false;
    button?.focus();
  }
});

const desireAccessForm = byId('desire-access-form');
const memberList = byId('member-list');
let memberNext = null, memberSelected = null, memberLoading = false;
const memberStatus = byId('desire-access-status');
function memberNode(tag,text,cls) { const el=document.createElement(tag);el.textContent=text;if(cls)el.className=cls;return el; }
const memberActions={adult:'成人专区',longtable:'长桌',suspend:'暂停账户',logout:'强制退出'};
async function memberLoad(append=false) {
  if(memberLoading)return;
  memberLoading=true;
  memberStatus.textContent='正在读取…';
  try {
    const query=new URLSearchParams({q:desireAccessForm.elements.handle.value,after:String(append?memberNext||0:0),pending:desireAccessForm.elements.pending.checked?'1':'0'});
    const result=await api('studio/members?'+query);
    if(!append){memberList.replaceChildren();memberSelected=null;byId('member-detail').hidden=true;}
    const stats=byId('member-stats');
    stats.replaceChildren(...[['total','注册会员'],['adult','成人专区'],['longtable','长桌'],['suspended','暂停账户'],['pending','待审核']].map(([key,label])=>{
      const el=memberNode('div','','admin-stat');el.append(memberNode('span',label),memberNode('strong',String(result.stats[key]||0)));return el;
    }));
    for(const member of result.members){
      const row=memberNode('button','','member-row');row.type='button';
      const identity=memberNode('span','');identity.append(memberNode('strong',member.name),memberNode('small','@'+member.handle+' · Lv.'+member.level));
      const flags=memberNode('span',(member.adult?'成人已授权':'成人未授权')+' · '+(member.longtable?'长桌已授权':'长桌未授权')+' · '+(member.suspended?'暂停':'正常')+(member.pending?' · 待审核':''),'member-row-flags');
      row.append(identity,flags);row.addEventListener('click',()=>memberDetail(member));memberList.append(row);
    }
    memberNext=result.next;byId('member-more').hidden=memberNext===null;
    memberStatus.textContent=memberList.children.length?'':'没有符合条件的会员。';
  }catch(error){memberStatus.textContent=error.message;}
  finally{memberLoading=false;}
}
async function memberDetail(member,focus=true){
  memberSelected=member.id;
  const panel=byId('member-detail');panel.hidden=false;
  const heading=byId('member-detail-title');heading.textContent=member.name+' · @'+member.handle;
  byId('member-detail-meta').textContent='Lv.'+member.level+' · '+member.xp+' XP · '+(member.joined?'加入于 '+new Date(member.joined*1000).toLocaleDateString('zh-CN'):'加入日期未记录');
  const controls=byId('member-controls');controls.replaceChildren();
  for(const [action,label] of Object.entries(memberActions)){
    const current=action==='suspend'?Boolean(member.suspended):Boolean(member[action]);
    const granted=action==='logout'||!current;
    const caption=action==='logout'?label:action==='suspend'?(granted?'暂停账户':'恢复账户'):(granted?'授予':'撤销')+label;
    const button=memberNode('button',caption);button.type='button';
    button.addEventListener('click',async()=>{
      const ageVerified=granted&&['adult','longtable'].includes(action);
      if(!confirm(ageVerified?'确认已核验该会员年满十八岁，并'+caption+'？':'确认'+caption+'？'))return;
      controls.inert=true;
      try{
        await api('studio/members',{id:member.id,action,granted,ageVerified});
        await memberLoad();
        memberStatus.textContent='操作已完成。';
      }catch(error){memberStatus.textContent=error.message;}
      finally{controls.inert=false;}
    });controls.append(button);
  }
  const requests=byId('member-requests');requests.replaceChildren(memberNode('p','正在读取…'));
  const audit=byId('member-audit');audit.replaceChildren(memberNode('li','正在读取…'));
  if(focus)heading.focus();
  try{
    const result=await api('studio/members?member='+member.id);
    if(memberSelected!==member.id)return;
    requests.replaceChildren(...result.requests.map(entry=>{
      const row=memberNode('div','','actions');
      row.append(memberNode('span',memberActions[entry.space]+' · '+({pending:'待审核',approved:'已批准',declined:'未通过',revoked:'已撤销'}[entry.status]||entry.status)));
      if(entry.status==='pending'){
        for(const granted of [true,false]){
          const button=memberNode('button',granted?'核验并批准':'退回申请');button.type='button';
          button.onclick=async()=>{
            if(!confirm(granted?'确认已核验该会员年满十八岁？':'确认退回此申请？'))return;
            requests.inert=true;
            try{await api('studio/members',{id:member.id,action:granted?entry.space:'decline-'+entry.space,granted,ageVerified:granted});await memberLoad();}
            catch(error){memberStatus.textContent=error.message;}
            finally{requests.inert=false;}
          };row.append(button);
        }
      }return row;
    }));
    if(!requests.children.length)requests.append(memberNode('p','尚无申请。'));
    audit.replaceChildren(...result.audit.map(entry=>memberNode('li',new Date(entry.created*1000).toLocaleString('zh-CN')+' · '+(memberActions[entry.action]||memberActions[entry.action.slice(8)]||entry.action)+' · '+(entry.action.startsWith('decline-')?'申请退回':entry.action==='logout'?'已退出':entry.granted?'启用':'撤销'))));
    if(!audit.children.length)audit.append(memberNode('li','尚无操作记录。'));
  }catch(error){if(memberSelected===member.id)audit.replaceChildren(memberNode('li',error.message));}
}
desireAccessForm.addEventListener('submit',event=>{event.preventDefault();memberLoad();});
byId('member-refresh').addEventListener('click',()=>memberLoad());
byId('member-more').addEventListener('click',()=>memberLoad(true));
document.addEventListener('click',event=>{if(event.target.closest('[data-admin-tab="admin-access"]'))memberLoad();});
window.addEventListener('hashchange',()=>{if(location.hash==='#admin-access')memberLoad();});
if(location.hash==='#admin-access')memberLoad();

byId('admin-article-filter').addEventListener('change', renderList);
byId('new-article').addEventListener('click', () => selectArticle(null));
byId('filter').addEventListener('input', renderList);
byId('related-options').addEventListener('change', event => byId('add-related').disabled = !event.target.value);
byId('add-related').addEventListener('click', () => {
  const options = byId('related-options');
  if (!options.value || busy) return;
  related.push(options.value);
  dirty = true;
  renderRelated();
  options.focus();
});

editor.addEventListener('input', event => {
  if (event.target.name) dirty = true;
  if (event.target === fields.module) refreshEditorStatus();
});

editor.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy) return;
  const action = event.submitter?.value || 'save';
  if (action === 'withdraw' && !confirm('撤回后读者将看不到这篇文章，草稿会保留。是否撤回？')) return;
  const payload = Object.fromEntries(new FormData(editor));
  if (action !== 'publish') delete payload.creditHandle;
  payload.inSeries = fields.inSeries.checked;
  payload.id = current?.article.id ?? null;
  payload.revision = current?.revision;
  payload.related = related;
  delete payload[''];
  busy = true;
  editor.inert = true;
  saveMessage.textContent = '正在保存…';
  try {
    current = await api(action === 'preview' ? 'save' : action, payload);
    const index = records.findIndex(record => record.article.id === current.article.id);
    if (index === -1) records.unshift(current);
    else records[index] = current;
    dirty = false;
    if (action === 'publish') editor.elements.creditHandle.value = '';
    refreshEditorStatus();
    renderList();
    void loadHistory(current.article.id);
    saveMessage.textContent = {save: '草稿已保存。', preview: '草稿已保存。', publish: '已发布。', withdraw: '已撤回，草稿已保留。'}[action];
    if (action === 'preview') {
      frame.src = '/preview/' + current.article.id;
      preview.showModal();
    }
  } catch (error) {
    saveMessage.textContent = error.message;
  } finally {
    editor.inert = false;
    busy = false;
    if (action !== 'preview' || !preview.open) {
      if (action === 'withdraw' && event.submitter?.hidden) editor.querySelector('[value="save"]').focus();
      else event.submitter?.focus();
    }
  }
});

byId('close-preview').addEventListener('click', () => preview.close());
preview.addEventListener('close', () => {
  frame.removeAttribute('src');
  editor.querySelector('[value="preview"]').focus();
});

window.addEventListener('beforeunload', event => {
  if (!dirty && !desireDirty) return;
  event.preventDefault();
  event.returnValue = '';
});

(async () => {
  try {
    const {authenticated} = await api('session');
    if (authenticated) await continueAfterLogin();
    else showLogin();
  } catch (error) {
    byId('message').textContent = error.message;
  }
})();

