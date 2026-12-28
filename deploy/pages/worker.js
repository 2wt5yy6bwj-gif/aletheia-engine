const schemas = [
  'CREATE TABLE IF NOT EXISTS app_meta (id INTEGER PRIMARY KEY)',
  'CREATE TABLE IF NOT EXISTS articles (id TEXT PRIMARY KEY, draft TEXT NOT NULL, published TEXT, revision INTEGER NOT NULL DEFAULT 1)',
  'CREATE TABLE IF NOT EXISTS club_members (id INTEGER PRIMARY KEY, handle TEXT UNIQUE NOT NULL, name TEXT NOT NULL, salt TEXT NOT NULL, hash TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS club_topics (id INTEGER PRIMARY KEY, author INTEGER NOT NULL REFERENCES club_members(id), title TEXT NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL, hidden INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL DEFAULT \'idea\')',
  'CREATE TABLE IF NOT EXISTS club_replies (id INTEGER PRIMARY KEY, topic INTEGER NOT NULL REFERENCES club_topics(id), author INTEGER NOT NULL REFERENCES club_members(id), body TEXT NOT NULL, created INTEGER NOT NULL, hidden INTEGER NOT NULL DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS club_settings (id INTEGER PRIMARY KEY CHECK(id=1), featured_topic INTEGER NOT NULL REFERENCES club_topics(id))',
  'CREATE TABLE IF NOT EXISTS club_desire_access (member INTEGER PRIMARY KEY REFERENCES club_members(id) ON DELETE CASCADE, approved_at INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS desire_chapters (slug TEXT PRIMARY KEY, draft TEXT NOT NULL, published TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1)',
  'CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, kind TEXT NOT NULL, member INTEGER REFERENCES club_members(id), expires INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS rate_limits (kind TEXT NOT NULL, client TEXT NOT NULL, minute INTEGER NOT NULL, count INTEGER NOT NULL, PRIMARY KEY(kind, client))',
  'CREATE INDEX IF NOT EXISTS club_reply_order ON club_replies (topic, hidden, id)',
  'CREATE INDEX IF NOT EXISTS session_expiry ON sessions (expires)',
];
const modules = ['classical', 'idealism', 'existentialism', 'psychoanalysis', 'poststructural', 'eastern'];
const topics = ['discussion', 'narrative', 'reading'];
const clubKind = kind => kind === 'idea' || kind === 'question' ? 'discussion' : topics.includes(kind) ? kind : null;

async function clubAccess(context) {
  const owner = Boolean(await session(context, 'owner'));
  const member = await session(context, 'club');
  const permissions = member ? await context.db.first(`SELECT
    EXISTS(SELECT 1 FROM club_desire_access WHERE member=?) AS adult,
    EXISTS(SELECT 1 FROM member_longtable_access WHERE member=?) AS longtable`,member.member,member.member) : null;
  const adult = owner || Boolean(permissions?.adult);
  const allowed = owner || Boolean(permissions?.longtable);
  return {owner, member, allowed, adult};
}
function requireClubAccess(access) {
  if (!access.allowed) fail(access.member ? 403 : 401, '长桌仅向经站长授权的成年会员开放。');
}
function seatLabel(number) {
  if (!number) return '发起人';
  let label = '';
  for (let n = number; n > 0; n = Math.floor((n - 1) / 26)) label = String.fromCharCode(65 + (n - 1) % 26) + label;
  return '席位 ' + label;
}
// The dot keeps this byline outside the public account-name grammar.
const ownerByline = { handle: 'site.owner', name: '站长' };

async function ownerClubAuthor(db) {
  await db.run("INSERT INTO club_members(handle,name,salt,hash) VALUES (?,?,'','') ON CONFLICT(handle) DO NOTHING",
    ownerByline.handle, ownerByline.name);
  return (await db.first('SELECT id FROM club_members WHERE handle=?', ownerByline.handle)).id;
}
const pages = {
  '/': ['home', ''], '/library': ['library', '免费典籍库'],
  '/topics': ['topics', '思想分区'], '/philosophy': ['philosophy', '哲学'], '/daily-life': ['daily-life', '精神分析与日常生活'],
  '/archives': ['archives', '开放档案'],
};
const sessionAge = 8 * 3600;
const perPage = 20;
const json = JSON.stringify;
const parse = JSON.parse;
const time = () => Math.floor(Date.now() / 1000);
const utf8 = new TextEncoder();
const hex = array => Array.from(new Uint8Array(array), x => x.toString(16).padStart(2, '0')).join('');
const random = count => hex(crypto.getRandomValues(new Uint8Array(count)));
const digest = async value => hex(await crypto.subtle.digest('SHA-256', utf8.encode(value)));
const escapeHTML = value => String(value).replace(/[&<>"']/g, char => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[char]);
const pageBlock = (template, page) => template.replace(/<!-- PAGE:([a-z-]+) -->([\s\S]*?)<!-- \/PAGE:\1 -->/g, (_, id, html) => id === page ? html : '');

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
function fail(status, message) { throw new RequestError(status, message); }
function respond(body, { status = 200, type = 'application/json; charset=utf-8', cookie, location, privatePage = false, head = false, cacheControl } = {}) {
  const headers = new Headers({
    'Content-Type': type,
    'Cache-Control': privatePage ? 'private, no-store' : status === 200 && !cookie && cacheControl ? cacheControl : 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Strict-Transport-Security': 'max-age=31536000',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'Referrer-Policy': privatePage?'no-referrer':'same-origin',
    'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; object-src 'none'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  });
  if (cookie) headers.set('Set-Cookie', cookie);
  if (location) headers.set('Location', location);
  if (status === 405) headers.set('Allow', 'GET, HEAD, POST');
  if (privatePage) {
    headers.set('X-Robots-Tag', 'noindex, nofollow');
    headers.set('Vary', 'Cookie');
  }
  return new Response(head ? null : body, { status, headers });
}

function database(binding) {
  if (!binding) fail(503, '数据库尚未配置。');
  const stmt = (sql, ...args) => {
    const statement = binding.prepare(sql);
    return args.length ? statement.bind(...args) : statement;
  };
  return {
    stmt,
    first: (sql, ...args) => stmt(sql, ...args).first(),
    all: async (sql, ...args) => (await stmt(sql, ...args).all()).results,
    run: (sql, ...args) => stmt(sql, ...args).run(),
    batch: statements => binding.batch(statements),
  };
}
// Core DB remains the publication/account authority. Only the explicit
// control-plane call sites use the separately bound task DB.
function taskControl(db) { return typeof db.taskControl==='function'?db.taskControl():db; }
function connectDatabase(env) {
  const db=database(env.DB);
  if(env.AI_SHARED_BUDGET==='true'){
    let budget;
    db.budget=()=>{
      if(!env.BUDGET_DB)fail(503,'统一预算数据库未配置，付费调用已暂停。');
      return budget??=database(env.BUDGET_DB);
    };
  }
  if(env.AI_TASK_CONTROL_DB==='true'){
    let control;
    db.taskControl=()=>{
      if(!env.TASK_DB||env.TASK_DB===env.DB)fail(503,'独立任务数据库未正确配置，AI 操作已暂停。');
      return control??=database(env.TASK_DB);
    };
  }
  if(env.AI_TASK_LEGACY_DB==='true')db.legacyTask=()=>{
    if(typeof db.taskControl!=='function')fail(503,'独立历史任务数据库未配置。');
    return db.taskControl();
  };
  return db;
}
async function initialize(db, env) {
  try {
    if (await db.first('SELECT id FROM app_meta WHERE id=1')) return;
  } catch (error) {
    if (!String(error).includes('no such table')) throw error;
  }
  await db.batch([
    ...schemas.map(sql => db.stmt(sql)),
    ...source.profileSchema.map(sql => db.stmt(sql)),
    ...source.articleHistorySchema.map(sql => db.stmt(sql)),
    ...(source.memberPermissionSchema || []).map(sql => db.stmt(sql)),
    ...(source.memberNotesSchema || []).map(sql => db.stmt(sql)),
    ...(source.memberReadingSchema || []).map(sql => db.stmt(sql)),
    ...source.articles.map(article => db.stmt(
      'INSERT OR IGNORE INTO articles (id,draft,published) VALUES (?,?,?)',
      article.id, json(article), json(article),
    )),
    ...Object.entries(source.chapters).map(([slug, chapter]) => db.stmt(
      'INSERT OR IGNORE INTO desire_chapters (slug,draft,published) VALUES (?,?,?)',
      slug, json(chapter), json(chapter),
    )),
    db.stmt('INSERT OR IGNORE INTO app_meta VALUES (1)'),
    ...(typeof clubSecureSchema==='undefined'?[]:clubSecureSchema.map(sql=>db.stmt(sql))),
  ]);
  // Only a newly initialized empty database can skip historical migration.
  if(typeof clubSecureSchema!=='undefined'&&env?.AUDIT_KEY){
    const keys=await clubKeys(env);
    await db.batch([...clubFreezeLegacy.map(sql=>db.stmt(sql)),db.stmt("INSERT OR IGNORE INTO club_security_meta(id,phase,cursor,key_check) SELECT 1,'ready',0,? WHERE NOT EXISTS(SELECT 1 FROM club_topics) AND NOT EXISTS(SELECT 1 FROM club_replies)",await clubKeyCheck(keys))]);
  }
}

function reader(page, title, module) {
  let document = pageBlock(source.home, page);
  if (page === 'home') {
    if(source.homePassageLink) document=document.replace('</head>',source.homePassageLink+'</head>');
    for(const bundle of source.homeBundles||[]){
      for(const [index,url] of bundle.urls.entries()){
        const prefix='<link rel="stylesheet" href="'+url+'"';
        const replacement=index?'':'<link rel="stylesheet" href="/assets/'+bundle.name+'">';
        for(const suffix of [' />','>'])document=document.replace(prefix+suffix,replacement);
      }
    }
    document=document.replace('defer src="/content/articles.js"','defer fetchpriority="low" src="/content/articles.js"');
  }
  if (page !== 'home') {
    document = document.replace(/<!-- HOME-ASSETS -->[\s\S]*?<!-- \/HOME-ASSETS -->/, '')
      .replace(/<!-- HOME-MOTION -->[\s\S]*?<!-- \/HOME-MOTION -->/, '')
      .replace(/<title>[^<]*<\/title>/, `<title>${escapeHTML(title)} · ALETHEIA</title>`)
      .replace('data-page="home"', `data-page="${page}"${module ? ` data-module="${module}"` : ''}`);
  }
  document = document.replace(/<!-- PSYCHOANALYSIS-PHOTO -->([\s\S]*?)<!-- \/PSYCHOANALYSIS-PHOTO -->/g, (_,figure) => page === 'library' && module === 'psychoanalysis' ? figure : '');
  // Collection pages now fetch small validated batches. Never preload the
  // complete library into one executable bootstrap response.
  return document;
}
function script(articles, previewId = null) {
  return `window.ALETHEIA_ARTICLES = ${json(articles)};\nwindow.ALETHEIA_PREVIEW_ID = ${json(previewId)};\n`;
}

function clip(input, key, min, max) {
  const raw = input[key];
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (typeof raw !== 'string' || [...value].length < min || [...value].length > max) {
    fail(400, `「${key}」长度应在 ${min} 到 ${max} 个字符之间。`);
  }
  return value;
}
function number(value) {
  if (!Number.isInteger(value) || value <= 0 || value >= 1e15) fail(400, '讨论编号无效。');
  return value;
}
function cookieName(kind) { return `aletheia_${kind}`; }
function cookie(kind, value, age) {
  return `${cookieName(kind)}=${value}; Max-Age=${age}; Path=/; HttpOnly; SameSite=Strict; Secure`;
}
function readCookie(request, kind) {
  return request.headers.get('Cookie')?.match(new RegExp(`(?:^|;\\s*)${cookieName(kind)}=([a-f0-9]{64})(?:;|$)`))?.[1];
}
async function session(context, kind) {
  const secret = readCookie(context.request, kind);
  if (!secret) return null;
  if (kind === 'owner' && !await clubAccessVerified(context)) return null;
  return context.db.first('SELECT token, member FROM sessions WHERE token=? AND kind=? AND expires>?' +
    (kind === 'club' ? ' AND NOT EXISTS (SELECT 1 FROM member_suspensions x WHERE x.member=sessions.member)' : ''),
    await digest(secret), kind, time());
}
async function signIn(context, kind, member = null) {
  const { db } = context;
  if (kind === 'club' && await db.first('SELECT member FROM member_suspensions WHERE member=?',member)) fail(403,'此账户已暂停，请联系站长。');
  const token = random(32);
  const old = readCookie(context.request, kind);
  const tokenHash=await digest(token), expires=time()+sessionAge;
  const results=await db.batch([
    db.stmt('DELETE FROM sessions WHERE expires<=?', time()),
    ...(old ? [db.stmt('DELETE FROM sessions WHERE token=? AND kind=?', await digest(old), kind)] : []),
    kind==='club'
      ? db.stmt('INSERT INTO sessions SELECT ?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM member_suspensions WHERE member=?)',tokenHash,kind,member,expires,member)
      : db.stmt('INSERT INTO sessions VALUES (?,?,?,?)',tokenHash,kind,member,expires),
  ]);
  if(kind==='club'&&!results.at(-1).meta.changes)fail(403,'此账户已暂停，请联系站长。');
  return context.reply({}, 200, cookie(kind, token, sessionAge));
}
async function signOut(context, kind) {
  const active = await session(context, kind);
  if (active) await context.db.run('DELETE FROM sessions WHERE token=?', active.token);
  return context.reply({}, 200, cookie(kind, '', 0));
}
async function rateLimit(context, kind, max, client) {
  const minute = Math.floor(time() / 60);
  const key = client === undefined ? await digest(context.request.headers.get('CF-Connecting-IP') ?? 'local') : String(client);
  const row = await context.db.first(`INSERT INTO rate_limits VALUES (?,?,?,1)
    ON CONFLICT(kind,client) DO UPDATE SET minute=excluded.minute,
      count=CASE WHEN rate_limits.minute=excluded.minute THEN rate_limits.count+1 ELSE 1 END
    RETURNING count`, kind, key, minute);
  if (row.count > max) fail(429, '尝试次数过多，请一分钟后再试。');
  if (Math.random() < 0.05) await context.db.run('DELETE FROM rate_limits WHERE minute<?', minute - 5);
}
async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey('raw', utf8.encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({
    name: 'PBKDF2', hash: 'SHA-256', salt: utf8.encode(salt), iterations: 100000,
  }, key, 256));
}
function equals(left, right) {
  if (typeof right !== 'string' || left.length !== right.length) return false;
  let difference = 0;
  for (let index = 0; index < left.length; index++) difference |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return difference === 0;
}

const articleState = ({ draft, published, revision }) => ({
  article: parse(draft), published: published !== null, hasChanges: published !== null && published !== draft, revision,
});
const chapterState = ({ draft, published, revision }) => ({
  ...parse(draft), revision, published: Boolean(published), hasChanges: Boolean(published) && draft !== published,
});
async function articleHistory(db, id) {
  if (typeof id !== 'string' || !/^[a-z0-9-]{1,90}$/.test(id)) fail(400, '文章编号无效。');
  if (!await db.first('SELECT id FROM articles WHERE id=?', id)) fail(404, '找不到文章。');
  return db.all('SELECT revision,action,changed,published IS NOT NULL AS published FROM article_history WHERE article=? ORDER BY revision DESC LIMIT 100', id);
}
async function restoreArticle(db, data) {
  if (typeof data.id !== 'string' || !/^[a-z0-9-]{1,90}$/.test(data.id) ||
      !Number.isInteger(data.revision) || !Number.isInteger(data.version) || data.version < 1) fail(400, '请选择文章和历史版本。');
  const old = await db.first('SELECT draft FROM article_history WHERE article=? AND revision=?', data.id, data.version);
  if (!old) fail(404, '没有找到该历史版本。');
  const updated = await db.first('UPDATE articles SET draft=?,revision=revision+1 WHERE id=? AND revision=? RETURNING draft,published,revision',
    old.draft, data.id, data.revision);
  if (!updated) fail(409, '文章已被其他编辑修改，请重新载入。');
  return articleState(updated);
}
// Legacy editorial content is not a verified complete-work collection.
// Preserve the database publication for the durable translation queue; hide
// unpaired source editions from every public reading surface.
function editorialReading(article, full = false) {
  const rights = String(article?.sourceInfo?.sourceRights || '');
  const sections = Array.isArray(article?.sections) ? article.sections : [];
  const original = sections.filter(s => /^(原文|原注)(?:\s|·|$)/u.test(s.heading || ''));
  const translated = sections.filter(s => /^(中文译文|白话译文|原注译文)(?:\s|·|$)/u.test(s.heading || ''));
  const isSiteOriginal = !original.length && /(?:本站|ALETHEIA\s*编辑部).*原创/u.test(rights) &&
    /全文刊载于本站/u.test(rights) && article.sourceInfo?.originalTitle === article.title &&
    sections.some(s=>typeof s.body==='string'&&s.body.trim());
  if (isSiteOriginal) return {...article,readingScope:'editorial'};
  if (!original.length || original.length !== translated.length || !article.sourceInfo?.sourceUrl ||
      !/^https:\/\//i.test(article.sourceInfo.sourceUrl) || !/公有领域|CC BY|CC0/u.test(rights) ||
      /未核实|不确定|禁止转载/u.test(rights) || [...original,...translated].some(s=>typeof s.body!=='string'||!s.body.trim())) return null;
  // Legacy section presence does not prove an entire book was captured.
  // Keep the scope explicit even when all supplied sections are translated.
  if (!full) return {...article,readingScope:'selection'};
  const translationContent = contentPublishing.ready(article.content)
    ? { ...article.content,sections:article.content.sections.filter(s=>translated.some(t=>t.heading===s.heading)) }
    : contentPublishing.parse(translated);
  return {...article,readingScope:'selection',
    originalText:original.map(s=>[s.heading,s.body].join('\n\n')).join('\n\n'),
    sections:translated,content:contentPublishing.ready(translationContent)?translationContent:contentPublishing.parse(translated)};
}
async function liveArticles(db, excluded = '') {
  const articles = (await db.all('SELECT published FROM articles WHERE published IS NOT NULL AND id<>? ORDER BY rowid', excluded))
    .map(row => editorialReading(parse(row.published))).filter(Boolean);
  const visible = new Set(articles.map(article => article.id));
  return articles.map(article => filterPublicRelated(article, visible));
}
function filterPublicRelated(article, visible) {
  if (!Array.isArray(article?.related)) return article;
  const related = article.related.filter(id => visible.has(id));
  return related.length === article.related.length ? article : { ...article, related };
}
async function filterPublicRelatedFromDB(db, article) {
  if (!Array.isArray(article?.related) || !article.related.length) return article;
  const placeholders = article.related.map(() => '?').join(',');
  const rows = await db.all(`SELECT id FROM articles WHERE published IS NOT NULL AND id IN (${placeholders})`, ...article.related);
  return filterPublicRelated(article, new Set(rows.map(row => row.id)));
}
function articleDraft(data, article, id) {
  const fields = { title: 180, thinker: 100, era: 100, readTime: 40, summary: 500, difficulty: 20, module: 40 };
  const result = { ...article, id };
  for (const [key, max] of Object.entries(fields)) result[key] = clip({ [key]: data[key] ?? '' }, key, key === 'title' ? 1 : 0, max);
  if (!modules.includes(result.module) || !['入门', '进阶', '研读'].includes(result.difficulty)) {
    fail(400, '请选择有效的分区和难度。');
  }
  if (data.inSeries === true) {
    if (result.module !== 'psychoanalysis') fail(400, '日常生活栏目属于精神分析分区。');
    result.series = '精神分析与日常生活';
  } else delete result.series;
  result.tags = [...new Set(clip({ tags: data.tags ?? '' }, 'tags', 0, 400).split('、').map(tag => tag.trim()).filter(Boolean))];
  result.sections = [];
  let heading = '';
  let lines = [];
  function addSection() {
    if (lines.length || heading) result.sections.push({ heading, body: lines.join('\n').trim() });
    lines = [];
  }
  for (const line of clip({ body: data.body ?? '' }, 'body', 0, 100000).split(/\r?\n/)) {
    if (line.startsWith('## ') && line.slice(3).trim()) {
      addSection();
      heading = line.slice(3).trim();
    } else if (line || lines.length || heading) lines.push(line);
  }
  addSection();
  // All new editorial material follows the same versioned content renderer as the library.
  // Existing editorial works keep their original reader after an edit.
  // Only newly created or already-structured articles use the new layout.
  if (!article.id || contentPublishing.ready(article.content)) {
    result.content = contentPublishing.parse(result.sections);
  } else {
    delete result.content;
  }
  const desiredTemplate = data.template ?? result.template ?? 'essay';
  if (!contentPublishing.templates.includes(desiredTemplate)) fail(400, '排版模板无效。');
  result.template = desiredTemplate;
  const sourceFields = { originalTitle: 180, edition: 250, translator: 150, sourceRights: 500 };
  const info = {};
  for (const [key,max] of Object.entries(sourceFields)) {
    const value = data[key] ?? result.sourceInfo?.[key] ?? '';
    info[key] = clip({[key]:value},key,0,max);
  }
  const url = data.sourceUrl ?? result.sourceInfo?.sourceUrl ?? '';
  info.sourceUrl = clip({sourceUrl:url},'sourceUrl',0,1500);
  if (info.sourceUrl) {
    try {
      const uri = new URL(info.sourceUrl);
      if (uri.protocol !== 'https:' || uri.username || uri.password) throw Error('unsafe');
      info.sourceUrl = uri.href;
    } catch { fail(400, '来源链接必须为有效 HTTPS 地址。'); }
  }
  if (Object.values(info).some(Boolean)) result.sourceInfo = info;
  else delete result.sourceInfo;
  const related = data.related ?? [];
  if (!Array.isArray(related) || related.length > 100 || related.some(id =>
    typeof id !== 'string' || id.length > 90 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(id))) {
    fail(400, '请选择有效的相关阅读。');
  }
  result.related = [...new Set(related.filter(item => item !== id))];
  return result;
}
async function changeArticle(db, path, data) {
  if (data.id != null && (typeof data.id !== 'string' || !/^[a-z0-9-]{1,90}$/.test(data.id))) fail(400, '文章编号无效。');
  const id = data.id ?? `article-${random(8)}`;
  const row = data.id == null ? null : await db.first('SELECT draft,published,revision FROM articles WHERE id=?', id);
  const stale = () => fail(409, '文章已在另一个页面更新。请保留当前文字，再刷新后重试。');
  if (data.id != null && (!row || row.revision !== data.revision)) stale();
  if (path === '/api/withdraw' && !row?.published) fail(400, '这篇文章当前没有发布。');
  let draft = row?.draft;
  let published = row?.published ?? null;
  if (path === '/api/withdraw') {
    published = null;
  } else {
    const article = articleDraft(data, row ? parse(row.draft) : {}, id);
    draft = json(article);
    if (path === '/api/publish') {
      if (article.sourceInfo?.sourceUrl && !article.sourceInfo.sourceRights) fail(400, '引用外部资料必须填写转载权利依据。');
      if (!['summary', 'thinker', 'era', 'readTime'].every(key => article[key]) || !article.sections.some(section => section.body)) {
        fail(400, '发布前请填写署名、时间或类型、阅读时长、摘要和正文。');
      }
      published = draft;
    }
  }
  const revision = row ? row.revision + 1 : 1;
  const credit = path === '/api/publish' && typeof data.creditHandle === 'string' ? data.creditHandle.trim().toLowerCase() : '';
  let award;
  if (credit && !row?.published) {
    const author = await db.first('SELECT id FROM club_members WHERE handle=? AND hash<>?', credit, '');
    if (!author) fail(400, '找不到要记入创作经验的俱乐部账号。');
    award = row
      ? memberXP(db, author.id, 'publish', id, 'EXISTS (SELECT 1 FROM articles WHERE id=? AND revision=? AND published IS NULL)', id, row.revision)
      : memberXP(db, author.id, 'publish', id, 'NOT EXISTS (SELECT 1 FROM articles WHERE id=?)', id);
  }
  if (row) {
    const update = db.stmt('UPDATE articles SET draft=?,published=?,revision=? WHERE id=? AND revision=?',
      draft, published, revision, id, row.revision);
    const results = await db.batch(award ? [award, update] : [update]);
    const updated = results.at(-1);
    if (!updated.meta.changes) stale();
  } else {
    const insert = db.stmt('INSERT INTO articles VALUES (?,?,?,?)', id, draft, published, revision);
    await db.batch(award ? [award, insert] : [insert]);
  }
  return articleState({ draft, published, revision });
}

function splitPair(line) {
  const separator = line.indexOf(' | ', 2);
  const label = line.slice(2, separator).trim();
  const value = line.slice(separator + 3).trim();
  if (separator < 0 || !label || !value) fail(400, '术语及参考链接需要用「 | 」隔开两部分。');
  return [label, value];
}
function renderChapter(body) {
  return body.replace(/\r\n/g, '\n').trim().split(/\n[ \t]*\n/).map(block => {
    const lines = block.split('\n');
    if (lines.every(line => line.startsWith('- '))) {
      return '<dl>' + lines.map(line => {
        const [label, value] = splitPair(line);
        return `<dt>${escapeHTML(label)}</dt><dd>${escapeHTML(value)}</dd>`;
      }).join('') + '</dl>';
    }
    if (lines.every(line => line.startsWith('@ '))) {
      return '<p class="desire-ref">' + lines.map(line => {
        const [label, address] = splitPair(line);
        const url = URL.canParse(address) && new URL(address);
        if (!url || !address.startsWith('https://') || /[\\\s]/.test(address) || url.username || url.password) {
          fail(400, '参考链接必须使用有效的 HTTPS 地址。');
        }
        return `<a href="${escapeHTML(address)}" rel="noreferrer">${escapeHTML(label)}</a>`;
      }).join('') + '</p>';
    }
    return lines.length === 1 && block.startsWith('## ')
      ? `<h3>${escapeHTML(block.slice(3))}</h3>` : `<p>${escapeHTML(block)}</p>`;
  }).join('');
}
async function changeChapter(db, data, publish) {
  if (typeof data.slug !== 'string' || !/^[a-z0-9-]{1,90}$/.test(data.slug) || !Number.isInteger(data.revision)) fail(400, '请选择章节并重新加载编辑器。');
  const chapter = { title: clip(data, 'title', 1, 100), summary: clip(data, 'summary', publish ? 1 : 0, 500), body: clip(data, 'body', publish ? 1 : 0, 30000) };
  if (publish) renderChapter(chapter.body);
  const draft = json(chapter);
  const row = await db.first(`UPDATE desire_chapters SET draft=?, published=CASE WHEN ? THEN ? ELSE published END,
    revision=revision+1 WHERE slug=? AND revision=? RETURNING draft,published,revision`,
    draft, Number(publish), draft, data.slug, data.revision);
  if (!row) fail(409, '章节已更新，请保留当前文字，重新载入后再试。');
  return chapterState(row);
}
async function desirePage(context, path) {
  const { db, send } = context;
  const {member,adult:allowed}=await clubAccess(context);
  const status = allowed ? 200 : member ? 403 : 401;
  if (path !== '/club/desire') {
    if (!allowed) return send(json({ error: '此资源需要成人专区权限。' }), { status, privatePage: true });
    const media = path.startsWith('/club/desire/media/') && path.slice('/club/desire/media/'.length);
    if (!media || !Object.hasOwn(source.media, media)) {
      return send(json({ error: '找不到这个文件。' }), { status: 404, privatePage: true });
    }
    return send(Uint8Array.from(atob(source.media[media]), char => char.charCodeAt(0)), { type: 'image/webp', privatePage: true });
  }
  let page = pageBlock(source.desire, allowed ? 'reading' : 'notice');
  if (allowed) {
    const directory=await db.all("SELECT slug,json_extract(published,'$.title') AS title FROM desire_chapters WHERE published <> '' ORDER BY rowid");
    const selected=context.url.searchParams.get('chapter');
    const start=Math.max(0,directory.findIndex(row=>row.slug===selected));
    const slots = { INDEX: [], CHAPTERS: [] };
    const link=row=>'?chapter='+encodeURIComponent(row.slug)+'#'+encodeURIComponent(row.slug);
    for(const row of directory) slots.INDEX.push('<a href="'+link(row)+'">'+escapeHTML(row.title)+'</a>');
    const batch=directory.slice(start,start+3);
    const records=batch.length?await db.all("SELECT slug,published FROM desire_chapters WHERE slug IN (SELECT value FROM json_each(?)) AND published <> '' ORDER BY rowid",JSON.stringify(batch.map(row=>row.slug))):[];
    for (const row of records) {
      const slug = escapeHTML(row.slug);
      const chapter = parse(row.published);
      const title = escapeHTML(chapter.title);
      slots.CHAPTERS.push(`<article class="desire-chapter" id="${slug}" aria-labelledby="${slug}-title">
        <h2 id="${slug}-title">${title}</h2>${renderChapter(chapter.body)}</article>`);
    }
    if(directory[start+3])slots.CHAPTERS.push('<a class="entry-cue" href="'+link(directory[start+3])+'">继续阅读下一章 →</a>');
    page = page.replace(/<!-- DESIRE:(INDEX|CHAPTERS) -->/g, (_, id) => slots[id].join('\n'));
  }
  return send(page, { status, type: 'text/html; charset=utf-8', privatePage: true });
}

async function clubGet(context, path, audit=false) {
  const {db,reply,url}=context;
  const access=await clubAccess(context);
  const {owner,member,allowed,adult}=access;
  if(audit&&!owner)fail(403,'禁止访问。');
  if(path==='/api/club/session'){
    if(owner)return reply({member:ownerByline,moderator:true,allowed:true,adult:true,...(member?{profileAvailable:true}:{})});
    return reply({member:member?await db.first('SELECT handle,name FROM club_members WHERE id=?',member.member):null,moderator:false,allowed,adult});
  }
  requireClubAccess(access);
  const keys=await clubReady(context);
  if(path==='/api/club/featured'){
    return reply({topic:await db.first('SELECT t.id,t.title,t.kind FROM club_settings_v2 s JOIN club_topics_v2 t ON t.id=s.featured_topic WHERE s.id=1 AND t.hidden=0')});
  }
  const query=url.searchParams;
  if([...query].length>32)fail(400,'查询参数过多。');
  const rawPage=query.get('page')||'1';
  if(!/^[1-9][0-9]{0,4}$/.test(rawPage))fail(400,'页码无效。');
  const page=Number(rawPage),offset=(page-1)*perPage;
  if(path==='/api/club/topics'){
    const rawKind=query.get('kind')||'',kind=rawKind?clubKind(rawKind):'';
    if(rawKind&&!kind)fail(400,'这个讨论分类不存在。');
    const q=(query.get('q')||'').trim();
    if([...q].length>120)fail(400,'搜索关键词过长。');
    const saved=query.get('saved');let ids=[];
    if(saved!==null){
      if(saved.length>1600||(saved&&!/^[1-9][0-9]{0,14}(,[1-9][0-9]{0,14})*$/.test(saved)))fail(400,'收藏编号无效。');
      ids=saved?[...new Set(saved.split(',').map(Number))]:[];
      if(ids.length>100)fail(400,'每次最多查询100条收藏。');
    }
    const args=[], filters=['t.hidden=0'];
    if(kind){filters.push('t.kind=?');args.push(kind);}
    if(saved!==null){filters.push('t.id IN (SELECT value FROM json_each(?))');args.push(JSON.stringify(ids));}
    if(q){
      filters.push('(instr(lower(t.title),lower(?))>0 OR instr(lower(t.body),lower(?))>0 OR EXISTS(SELECT 1 FROM club_replies_v2 r WHERE r.topic=t.id AND r.hidden=0 AND instr(lower(r.body),lower(?))>0))');
      args.push(q,q,q);
    }
    const compact=query.get('compact')==='1';
    const cursor=query.get('before');
    if(cursor){
      if(!/^\d{1,15}$/.test(cursor))fail(400,'翻页位置无效。');
      filters.push('(t.created,t.id)<(SELECT created,id FROM club_topics_v2 WHERE id=? AND hidden=0)');
      args.push(Number(cursor));
    }
    const where=filters.join(' AND ');
    const rows=await db.all(`SELECT t.id,t.title,t.kind,t.created,substr(t.body,1,280) AS excerpt,t.author_cipher,t.author_alias,
      (SELECT COUNT(*) FROM club_replies_v2 r WHERE r.topic=t.id AND r.hidden=0) AS replies
      FROM club_topics_v2 t WHERE ${where} ORDER BY t.created DESC,t.id DESC LIMIT ? OFFSET ?`,...args,perPage+1,cursor?0:offset);
    const total=!compact&&!cursor&&(q||saved!==null)?(await db.first('SELECT COUNT(*) AS total FROM club_topics_v2 t WHERE '+where,...args)).total:undefined;
    const items=await clubEntries(db,keys,rows.slice(0,perPage),audit);
    return reply({topics:items,more:rows.length>perPage,...(total===undefined?{}:{total})});
  }
  const match=path.match(/^\/api\/club\/topics\/([1-9][0-9]{0,14})$/);
  if(!match)fail(404,'找不到此页面。');
  const id=Number(match[1]);
  const topic=await db.first(`SELECT t.id,t.title,t.kind,t.body,t.created,t.author_cipher,t.author_alias,
    EXISTS(SELECT 1 FROM club_settings_v2 WHERE id=1 AND featured_topic=t.id) AS featured
    FROM club_topics_v2 t WHERE t.id=? AND t.hidden=0`,id);
  if(!topic)fail(404,'这条主题已移除，或链接无效。');
  const after=query.get('after');
  if(after&&!/^[1-9]\d{0,14}$/.test(after))fail(400,'翻页位置无效。');
  const rows=await db.all(`SELECT r.id,r.body,r.created,r.author_cipher,r.author_alias,a.seat
    FROM club_replies_v2 r JOIN club_topic_aliases a ON a.topic=r.topic AND a.alias=r.author_alias
    WHERE r.topic=? AND r.hidden=0 AND r.id>? ORDER BY r.id ASC LIMIT ? OFFSET ?`,id,Number(after||0),perPage+1,after?0:offset);
  const total=query.get('compact')==='1'?undefined:(await db.first('SELECT COUNT(*) AS total FROM club_replies_v2 WHERE topic=? AND hidden=0',id)).total;
  const [t,...entries]=await clubEntries(db,keys,[topic,...rows.slice(0,perPage)],audit,id);
  const replies=entries.map((entry,i)=>({...entry,seat:seatLabel(rows[i].seat),number:offset+i+1}));
  return reply({topic:{...t,seat:'发起人'},replies,more:rows.length>perPage,page,total});
}

async function memberAuth(context, data, register) {
  const { db } = context;
  await rateLimit(context,'member-auth',12);
  const attempt=await clubAuthStart(context,data);
  try {
  const handle = clip(data, '账号', 3, 24).toLowerCase();
  if (!/^[a-z0-9][a-z0-9_-]{2,23}$/.test(handle)) fail(400, '账号请用 3 到 24 个英文字母、数字、下划线或连字符。');
  const password = data['密码'];
  if (typeof password !== 'string' || password.length > 256 || password.length < (register ? 12 : 1)) {
    fail(400, '请输入有效密码。注册时至少 12 个字符。');
  }
  if (!register) {
    const row = await db.first('SELECT id,salt,hash FROM club_members WHERE handle=?', handle);
    const hash = await passwordHash(password, row?.salt ?? '00000000000000000000000000000000');
    if (!row || !equals(hash, row.hash)) fail(401, '账号或密码不正确。');
    await clubAuthSuccess(context,attempt);
    return await signIn(context, 'club', row.id);
  }
  const name = clip(data, '昵称', 1, 40).normalize('NFKC');
  if ([...name].length > 40 || /\p{C}/u.test(name)) fail(400, '请使用 1 到 40 个可显示字符作为昵称。');
  const salt = random(16);
  const row = await db.first(`INSERT INTO club_members(handle,name,salt,hash) VALUES (?,?,?,?)
    ON CONFLICT(handle) DO NOTHING RETURNING id`, handle, name, salt, await passwordHash(password, salt));
  if (!row) fail(409, '这个账号名已被使用。');
  await clubAuthSuccess(context,attempt);
  return await signIn(context, 'club', row.id);
  }catch(error){await clubAuthFailure(context,attempt);throw error;}
}

async function moderate(context, path, data) {
  const { db, reply } = context;
  if (!await session(context, 'owner')) fail(403, '仅站长可以执行此操作。');
  if (path === '/api/club/desire-access') {
    const handle = clip(data, '账号', 3, 24).toLowerCase();
    const { granted } = data;
    if (typeof granted !== 'boolean') fail(400, '请选择授权或撤销。');
    const member = await db.first('SELECT id FROM club_members WHERE handle=?', handle);
    if (!member) fail(404, '找不到该会员账号。');
    if (!await db.first("SELECT id FROM club_members WHERE id=? AND hash<>''",member.id)) fail(404,'找不到该会员账号。');
    await memberControlChange(context,member.id,'adult',granted);
    return reply({ granted });
  }
  await clubReady(context);
  const id = number(data.id);
  if (path === '/api/club/feature') {
    if (typeof data.featured !== 'boolean') fail(400, '请选择是否设为本期讨论。');
    if (data.featured) {
      const row = await db.first(`INSERT INTO club_settings_v2 SELECT 1,id FROM club_topics_v2 WHERE id=? AND hidden=0
        ON CONFLICT(id) DO UPDATE SET featured_topic=excluded.featured_topic RETURNING id`, id);
      if (!row) fail(404, '这条主题已移除。');
    } else {
      const [topic] = await db.batch([
        db.stmt('SELECT id FROM club_topics_v2 WHERE id=? AND hidden=0', id),
        db.stmt('DELETE FROM club_settings_v2 WHERE id=1 AND featured_topic=?', id),
      ]);
      if (!topic.results.length) fail(404, '这条主题已移除。');
    }
  } else {
    let result;
    if (data.kind === 'topic') {
      [result] = await db.batch([
        db.stmt('UPDATE club_topics_v2 SET hidden=1 WHERE id=? AND hidden=0', id),
        db.stmt('DELETE FROM club_settings_v2 WHERE id=1 AND featured_topic=?', id),
      ]);
    } else if (data.kind === 'reply') {
      result = await db.run('UPDATE club_replies_v2 SET hidden=1 WHERE id=? AND hidden=0', id);
    } else fail(400, '讨论类型无效。');
    if (!result.meta.changes) fail(404, '这条内容已不存在。');
  }
  return reply({});
}
async function clubPost(context, path, data) {
  const { db, reply } = context;
  if (path === '/api/club/login' || path === '/api/club/register') return memberAuth(context, data, path.endsWith('/register'));
  if (path === '/api/club/logout') return signOut(context, 'club');
  if (['/api/club/desire-access', '/api/club/feature', '/api/club/hide'].includes(path)) return moderate(context, path, data);
  if (!['/api/club/topics', '/api/club/replies'].includes(path)) fail(404, '找不到此操作。');
  const access = await clubAccess(context);
  requireClubAccess(access);
  const {owner} = access;
  const member = owner ? null : access.member;
  const keys=await clubReady(context);
  const author=owner?await ownerClubAuthor(db):member.member;
  const actor=await clubActor(keys,author),event=data.requestId&&/^[a-f0-9-]{36}$/.test(data.requestId)
    ?await clubMac(keys.rate,'submit:'+actor+':'+data.requestId):random(16),now=time();
  if(data.requestId&&await db.first('SELECT event FROM club_write_events WHERE event=?',event))
    fail(409,'这次提交已经成功，请刷新查看。');
  const body=clip(data,'正文',1,15000);
  if(path.endsWith('/topics')){
    const title=clip(data,'标题',1,120),kind=clubKind(data.kind??'discussion');
    if(!topics.includes(kind))fail(400,'请选择讨论分类。');
    const id=clubNewId(),alias=await clubAlias(keys,id,author),cipher=await clubEncrypt(keys,id,alias,author,'topic');
    const [reserve,insert]=await db.batch([
      clubReserve(db,actor,'topic',event,now,3),
      db.stmt(`INSERT INTO club_topics_v2(id,author_cipher,author_alias,title,body,created,kind)
        SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM club_write_events WHERE event=?) RETURNING id`,id,cipher,alias,title,body,now,kind,event),
      db.stmt(`INSERT INTO club_topic_aliases(topic,alias,seat)
        SELECT ?,?,0 WHERE EXISTS(SELECT 1 FROM club_write_events WHERE event=?)`,id,alias,event)
    ]);
    if(!reserve.meta.changes)fail(429,'每小时最多发起3个主题。');
    return reply(insert.results[0],201);
  }
  const topic=number(data.topic);
  const alias=await clubAlias(keys,topic,author),cipher=await clubEncrypt(keys,topic,alias,author,'reply');
  // The conditional reservation and write are in the same D1 transactional batch.
  const [reserve,seat,insert,count]=await db.batch([
    db.stmt(`INSERT INTO club_write_events(event,actor,kind,created)
      SELECT ?,?,'reply',? WHERE EXISTS(SELECT 1 FROM club_topics_v2 WHERE id=? AND hidden=0)
      AND (SELECT COUNT(*) FROM club_write_events WHERE actor=? AND kind='reply' AND created>?)<20`,event,actor,now,topic,actor,now-3600),
    db.stmt(`INSERT OR IGNORE INTO club_topic_aliases(topic,alias,seat)
      SELECT ?,?,(SELECT COALESCE(MAX(seat),0)+1 FROM club_topic_aliases WHERE topic=?)
      WHERE EXISTS(SELECT 1 FROM club_write_events WHERE event=?)`,topic,alias,topic,event),
    db.stmt(`INSERT INTO club_replies_v2(topic,author_cipher,author_alias,body,created)
      SELECT ?,?,?,?,? WHERE EXISTS(SELECT 1 FROM club_write_events WHERE event=?) RETURNING id`,topic,cipher,alias,body,now,event),
    db.stmt('SELECT COUNT(*) AS total FROM club_replies_v2 WHERE topic=? AND hidden=0',topic),
    ...(member&&[...body.replace(/[\s\p{C}]/gu,'')].length>=12?[
      memberXP(db,member.member,'comment','lt1:'+await clubCommentXP(keys,topic,member.member),
        'EXISTS(SELECT 1 FROM club_write_events WHERE event=?) AND EXISTS(SELECT 1 FROM club_topics_v2 WHERE id=? AND hidden=0 AND author_alias<>?)',event,topic,alias)
    ]:[])
  ]);
  if(!reserve.meta.changes){
    if(!await db.first('SELECT id FROM club_topics_v2 WHERE id=? AND hidden=0',topic))fail(404,'这条主题已移除。');
    fail(429,'每小时最多发表20条回应。');
  }
  return reply({id:insert.results[0].id,page:Math.ceil(count.results[0].total/perPage)},201);
}

async function get(context, path) {
  const { send } = context;
  const description = path === '/' ? '在 ALETHEIA 阅读哲学原典与精神分析文献，探索日常生活中的欲望、意识与自我。'
    : path === '/club' ? '进入饥饿感俱乐部，参与关于欲望、关系与日常生活的讨论。'
    : Object.hasOwn(pages, path) ? '浏览 ALETHEIA 的' + pages[path][1] + '，探索哲学、精神分析与日常经验之间的联系。' : '';
  const html = (body,cacheControl) => send(description ? body.replace('</head>', '<meta name="description" content="' + escapeHTML(description) + '"></head>') : body, { type: 'text/html; charset=utf-8',cacheControl });
  const staticCache = !context.request?.headers?.get('Cookie') && !context.request?.headers?.get('Authorization') && !context.url?.search ? 'public, max-age=60, must-revalidate' : undefined;
  if (path === '/' && context.env.DB) {
    const page = reader(...pages[path]);
    try {
      const db = database(context.env.DB);
      const additions = await libraryHome(db);
      return html(additions ? page.replace('</head>', '<link rel="stylesheet" href="/assets/content.css"></head>')
        .replace('<!-- HOME:reading -->', () => additions) : page);
    } catch (error) {
      console.error('Home featured reading unavailable');
      return html(page);
    }
  }
  if (Object.hasOwn(pages, path)) return html(reader(...pages[path]),path==='/'?undefined:staticCache);
  const module = path.startsWith('/topics/') && path.slice(8);
  if (modules.includes(module)) return html(reader('library', '阅读专题', module),staticCache);
  if (/^\/club(?:\/[1-9][0-9]{0,14})?$/.test(path)) return html(source.club);
  if (/^\/studio\/club(?:\/[1-9][0-9]{0,14})?$/.test(path)) return send(source.club,{type:'text/html; charset=utf-8',privatePage:true});
  if (path === '/studio/club/security') {
    return send('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>长桌安全迁移 · ALETHEIA</title><link rel="stylesheet" href="/assets/studio.css"><script defer src="/assets/club-migration-studio.js"></script></head><body><main><p><a href="/studio">返回站长工作台</a> · <a href="/studio/club">长桌管理</a></p><h1>长桌安全迁移</h1><p>此操作仅限经过双重身份验证的站长。开始后，长桌会暂停写入，直至迁移完成。</p><p id="migration-state" role="status">正在读取迁移状态…</p><p id="migration-counts"></p><p><button id="migration-start" type="button" disabled>开始加密迁移</button> <button id="migration-refresh" type="button">刷新状态</button></p><section id="migration-final" hidden><h2>最终校验与切换</h2><p>请确认已完成独立备份及恢复验证。提交后将删除旧版明文作者表。</p><label><input id="migration-confirm" type="checkbox"> 已核对备份与数据数量</label><p><button id="migration-finish" type="button" disabled>确认切换加密数据库</button></p></section></main></body></html>',{type:'text/html; charset=utf-8',privatePage:true});
  }
  if (path === '/owner-login') {
    if(!await clubAccessVerified(context))fail(403,'禁止访问。');
    return send('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>站长登录 · ALETHEIA</title><link rel="stylesheet" href="/assets/studio.css"><script defer src="/assets/owner-login.js"></script></head><body><main><h1>站长登录</h1><form id="owner-login"><label>站长密码<input name="password" type="password" autocomplete="current-password" required></label><button type="submit">登录</button><p id="owner-login-status" role="status"></p></form></main></body></html>',{type:'text/html; charset=utf-8',privatePage:true});
  }
  if (path === '/studio') {
    if (context.env.DB && await session(context,'owner')) return libraryGet(context,'/studio/library');
    return send(source.studio.replace('<body>','<body data-pages-studio>').replace('<h1>站长工作台</h1>', '<h1>站长工作台</h1><p class="hint">'+(context.env.AI_COLLECTOR_PROFILE==='preview'?'预览环境 · 使用预览站长密码':'正式环境 · 使用正式站长密码')+'</p>'),{type:'text/html; charset=utf-8',privatePage:true});
  }
  if (path === '/me' || path === '/api/me' || path.startsWith('/api/me/')) return profileGet(context, path);
  if (isLibraryPath(path)) return libraryGet(context, path);

  const isDesire = path === '/club/desire' || path.startsWith('/club/desire/');
  const preview = path.match(/^\/preview(-data)?\/([a-z0-9-]{1,90})$/);
  if (!isDesire && !preview && !['/content/articles.js','/content/collections.js'].includes(path) && !path.startsWith('/api/')) fail(404, '找不到这个页面。');
  const { db, reply } = context;
  if (isDesire) return desirePage(context, path);
  if (path==='/api/studio/club/session'||path==='/api/studio/club/featured'||/^\/api\/studio\/club\/topics(?:\/[1-9][0-9]{0,14})?$/.test(path)) return clubGet(context,path.replace('/api/studio/club/','/api/club/'),true);
  if (path === '/api/studio/members') return memberControlList(context);
  if (path.startsWith('/api/club/')) return clubGet(context, path);
  const javascript = body => send(body, { type: 'text/javascript; charset=utf-8', privatePage: Boolean(preview) });
  if (path === '/content/articles.js') {
    const articles = await liveArticles(db);
    return javascript(script(articles.map(contentPublishing.catalog)));
  }
  if (path === '/content/collections.js') return javascript(
    `window.ALETHEIA_COLLECTIONS = ${json((await libraryEditorialPage(db,{size:8})).items)};\n`);
  if (path === '/api/content/article') {
    const id = context.url.searchParams.get('id');
    if (typeof id !== 'string' || !/^[a-z0-9-]{1,90}$/.test(id)) fail(400, '文章编号无效。');
    if (/^collection-[0-9a-f]{32}$/.test(id)) return reply(await libraryEditorialFull(db, id));
    const row = await db.first('SELECT published FROM articles WHERE id=? AND published IS NOT NULL', id);
    if (!row) fail(404, '文章尚未公开或已撤回。');
    const article = await filterPublicRelatedFromDB(db, editorialReading(parse(row.published),true));
    if (!article) fail(404,'原文或译文尚不完整，暂未公开。');
    return reply(article);
  }
  if (path === '/api/content/collection-counts') {
    await libraryInit(db);
    return reply({version:1, counts:await libraryCoverageCollections(db)});
  }
  if (path === '/api/content/collections') {
    const params = context.url.searchParams;
    const size = Math.max(1, Math.min(50, Number.parseInt(params.get('size'),10) || 8));
    const result = await libraryEditorialPage(db,{
      size, cursor:params.get('cursor') || '',module:params.get('module') || '',
      q:params.get('q') || '',thinker:params.get('thinker') || '',concept:params.get('concept') || '',
    });
    return reply({version:1,...result});
  }
  if (path === '/api/content/catalog') {
    // Older clients retain page-based access. Verified editorial content is
    // returned first, then an independently validated collection window.
    const params = context.url.searchParams;
    const page = Math.max(1, Math.min(1000, Number.parseInt(params.get('page'), 10) || 1));
    const size = Math.max(1, Math.min(50, Number.parseInt(params.get('size'), 10) || 20));
    const module = params.get('module') || '';
    if (module && !modules.includes(module)) fail(400, '分区无效。');
    const visible = (await liveArticles(db)).filter(a=>!module||a.module===module).reverse();
    const count = {n:visible.length};
    const skip = (page-1)*size;
    const manual = visible.slice(skip,skip+size+1).map(a=>({id:a.id,title:a.title,summary:a.summary,module:a.module,template:a.template||'essay',readingScope:a.readingScope}));
    const items = manual.slice(0,size).map(a => ({...a,kind:'article',href:'/library?article='+a.id}));
    if (items.length === size) {
      const hasMoreArticles = skip + size < count.n;
      const hasMoreCollections = !hasMoreArticles &&
        (await libraryEditorialPage(db,{size:1,module})).items.length > 0;
      return reply({version:1,items,page,size,hasMore:hasMoreArticles || hasMoreCollections});
    }
    const collectionSkip = Math.max(0,skip-count.n);
    // Only page through additional metadata if the caller has passed the
    // manual editorial section. Internal cursors remain quality-checked.
    let cursor='';
    if (items.length < size+1 && skip+size >= count.n) {
      let remainingSkip = collectionSkip;
      while (remainingSkip>0) {
        const step = await libraryEditorialPage(db,{size:Math.min(50,remainingSkip),cursor,module});
        remainingSkip -= step.items.length;
        if (!step.hasMore) {remainingSkip=0;cursor=null;break;}
        cursor = step.nextCursor;
      }
      if (cursor !== null) {
        const collection = await libraryEditorialPage(db,{size:size-items.length,cursor,module});
        items.push(...collection.items.map(a=>({id:a.id,title:a.title,summary:a.summary,
          module:a.module,template:a.template,kind:'collection',href:'/library?article='+a.id})));
        return reply({version:1,items,page,size,hasMore:collection.hasMore || skip+size<count.n,
          nextCursor:collection.nextCursor});
      }
    }
    return reply({version:1,items,page,size,hasMore:manual.length>size || skip+size<count.n});
  }
  const owner = await session(context, 'owner');
  if (path === '/api/session') return reply({ authenticated: Boolean(owner) });
  if (!owner) fail(401, '请先登录。');
  if (path === '/api/studio/library/deepseek-balance') return send(json(await deepSeekBalance(context.env)), {privatePage:true});
  if (path === '/api/studio/library/diagnostics') return send(json(await adminDiagnostics(db,context.env)), {privatePage:true});
  if (path === '/api/studio/overview') return send(json(await adminOverview(db,context.env)), {privatePage:true});
  if (path === '/api/studio/library/content') {
    const params = new URLSearchParams(context.url.searchParams);
    if (!params.has('contentModule') && params.has('module')) params.set('contentModule',params.get('module'));
    const filters = adminContentFilters(params);
    await libraryInit(db);
    const rows = await adminContentRows(db,filters);
    return send(json({environment:legacyScope(context.env),generatedAt:new Date().toISOString(),
      filters,items:rows.slice(0,25),hasMore:rows.length>25}), {privatePage:true});
  }
  if (path === '/api/studio/library/publication-task') return send(json(await monitorTask(db,context.env,context.url.searchParams.get('id'))), {privatePage:true});
  if (path === '/api/studio/library/publication-monitor') return send(json(await monitorReport(db,context.env,context.url.searchParams)), {privatePage:true});
  if (path === '/api/studio/library/legacy-status') return send(json(await legacyStatus(db,context.url.searchParams.get('summary')==='1',context.env)), {privatePage:true});
  if (path === '/api/articles') {
    return reply((await db.all('SELECT draft,published,revision FROM articles ORDER BY rowid')).map(articleState));
  }
  if (path === '/api/articles/history') return reply(await articleHistory(db, context.url.searchParams.get('id')));
  if (path === '/api/studio/desire') {
    const rows = await db.all('SELECT slug,draft,published,revision FROM desire_chapters ORDER BY rowid');
    return send(json(Object.fromEntries(rows.map(row => [row.slug, chapterState(row)]))), { privatePage: true });
  }
  if (preview) {
    const id = preview[2];
    const row = await db.first('SELECT draft FROM articles WHERE id=?', id);
    if (!row) fail(404, '找不到这篇草稿。');
    if (!preview[1]) {
      const page = reader('library', '文章预览').replace('src="/content/articles.js"', `src="/preview-data/${id}"`);
      return send(page, { type: 'text/html; charset=utf-8', privatePage: true });
    }
    const draft = parse(row.draft);
    const defaults = { thinker: '未填写署名', era: '草稿', readTime: '未估算时长', summary: '尚未填写摘要' };
    for (const [key, value] of Object.entries(defaults)) draft[key] ||= value;
    if (!draft.sections.length) draft.sections = [{ heading: '', body: '尚未填写正文。' }];
    return javascript(script([...(await liveArticles(db, id)), draft], id));
  }
  fail(404, '找不到这个页面。');
}

async function bodyJSON(request, max) {
  const reader = request.body?.getReader();
  if (!reader) fail(400, '提交内容格式有误。');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '';
  let total = 0;
  let data;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > max) {
        await reader.cancel();
        fail(413, '提交内容超出大小限制。');
      }
      text += decoder.decode(value, { stream: true });
    }
    data = parse(text + decoder.decode());
  } catch (error) {
    if (error instanceof RequestError) throw error;
    fail(400, '提交内容格式有误。');
  } finally {
    reader.releaseLock();
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) fail(400, '提交内容格式有误。');
  return data;
}
const isLibraryPath = path => /^\/reading\/[0-9a-f]{32}$/.test(path) || /^\/(?:studio\/library|library\/collection)(?:\/[0-9a-f]{32})?$/.test(path);
async function post(context, path) {
  const { request, url, reply, env } = context;
  if (request.headers.get('Origin') !== url.origin ||
      request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    fail(403, '无法验证此操作的来源。');
  }
  if (!path.startsWith('/api/')) fail(404, '找不到此操作。');
  const club = path.startsWith('/api/club/');
  const db = context.db||await context.connect();
  if (path === '/api/me' || path.startsWith('/api/me/')) return profilePost(context, path, await bodyJSON(request, path === '/api/me/notes' ? 65536 : 4096));
  if (!club && path !== '/api/login' && !await session(context, 'owner')) fail(401, '请先登录。');
  const data = await bodyJSON(request, path === '/api/studio/library/content-batch' ? 8192 : path === '/api/studio/library/archive-import' ? 6_500_000 : club ? 100000 : 850000);
  if(path==='/api/club/search'||path==='/api/studio/club/search'){
    const url=new URL(context.url);
    url.search=new URLSearchParams(data);
    return clubGet({...context,url},'/api/club/topics',!club);
  }
  if (club) return clubPost(context, path, data);
  if (path === '/api/studio/members') return memberControlPost(context,data);
  if (path === '/api/studio/club/migration') return clubMigration(context,data);
  if (['/api/studio/club/topics','/api/studio/club/replies','/api/studio/club/feature','/api/studio/club/hide','/api/studio/club/desire-access'].includes(path)) return clubPost(context,path.replace('/api/studio/club/','/api/club/'),data);
  if (path === '/api/login') {
    if(!await clubAccessVerified(context))fail(403,'禁止访问。');
    const secret = env.OWNER_PASSWORD;
    if (typeof secret !== 'string' || secret.length < 12 || secret.length > 256) fail(503, '站长密码尚未配置。');
    await rateLimit(context, 'owner-auth', 5);
    const guess = data.password;
    if (typeof guess !== 'string' || guess.length > 256 || !equals(await digest(guess), await digest(secret))) {
      fail(401, '密码不正确。');
    }
    return signIn(context, 'owner');
  }
  if (path.startsWith('/api/studio/library/')) {
    return reply(await libraryManage(db, path.slice('/api/studio/library/'.length), data, env));
  }
  if (path === '/api/logout') return signOut(context, 'owner');
  if (path === '/api/studio/desire/create') {
    const slug = 'chapter-' + random(16);
    const draft = json({ title: clip(data, 'title', 1, 100), summary: '', body: '' });
    await db.run('INSERT INTO desire_chapters (slug,draft,published) VALUES (?,?,?)', slug, draft, '');
    return reply({ slug, ...chapterState({ draft, published: '', revision: 1 }) }, 201);
  }
  if (path === '/api/studio/desire/delete') {
    if (typeof data.slug !== 'string' || !/^[a-z0-9-]{1,90}$/.test(data.slug) || !Number.isInteger(data.revision)) fail(400, '请选择章节并重新加载编辑器。');
    const deleted = await db.first('DELETE FROM desire_chapters WHERE slug=? AND revision=? RETURNING slug', data.slug, data.revision);
    if (!deleted) fail(409, '章节已变更或删除，请重新载入后再试。');
    return reply({ deleted: true });
  }
  if (['/api/studio/desire/save', '/api/studio/desire/publish'].includes(path)) {
    return reply(await changeChapter(db, data, path.endsWith('/publish')));
  }
  if (path === '/api/articles/restore') return reply(await restoreArticle(db, data));
  if (['/api/save', '/api/publish', '/api/withdraw'].includes(path)) return reply(await changeArticle(db, path, data));
  fail(404, '找不到此操作。');
}

// Production-only fixed route; authorization is verified by the collector.
async function legacyBatchProxy(request, env, url) {
  const reply = (status, error) => respond(JSON.stringify({error}),{status});
  const route = /^\/internal\/batch\/(status|start|step|retry|stop)$/.exec(url.pathname);
  if (!route || url.hostname !== env.LEGACY_BATCH_HOST || !env.LEGACY_COLLECTOR || env.AI_COLLECTOR_PROFILE === 'preview') return reply(404,'Not found');
  const auth = request.headers.get('authorization') || '';
  if (url.search || !/^Bearer [a-f0-9]{64}$/i.test(auth)) return reply(401,'Unauthorized');
  if (request.method !== (route[1] === 'status' ? 'GET' : 'POST')) return reply(405,'Method not allowed');
  // Do not forward cookies, origin, host, arbitrary paths, or any client-supplied routing headers.
  const headers = new Headers({authorization:auth});
  let body;
  if (request.method === 'POST') {
    if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get('content-type') || '')) return reply(415,'JSON required');
    if (Number(request.headers.get('content-length') || 0) > 1024) return reply(413,'Body too large');
    if (!request.body) return reply(400,'Invalid JSON');
    const reader = request.body.getReader(), chunks = [];
    let size = 0;
    try {
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > 1024) { await reader.cancel(); return reply(413,'Body too large'); }
        chunks.push(value);
      }
      body = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {body.set(chunk,offset);offset += chunk.byteLength;}
    } catch {return reply(400,'Invalid request');}
    headers.set('content-type','application/json');
  }
  try {
    const result = await env.LEGACY_COLLECTOR.fetch(new Request('https://collector.internal'+url.pathname,{method:request.method,headers,body,redirect:'manual'}));
    return respond(result.body,{status:result.status});
  } catch {return reply(503,'Batch service unavailable');}
}
const pagesWorker = {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    if (path === '/internal/batch' || path.startsWith('/internal/batch/')) return legacyBatchProxy(request,env,url);
    const sensitive=/^\/(?:studio|me|owner-login|club\/\d+|club\/desire|api\/(?:me|club|studio))(?:\/|$)/.test(path);
    const send = (body, options) => respond(body, { ...options, privatePage:sensitive||env.PRIVATE_DEPLOYMENT==='true'||env.AI_COLLECTOR_PROFILE==='preview'||options?.privatePage, head: request.method === 'HEAD' });
    const reply = (value, status, cookieToSet) => send(json(value), { status, cookie: cookieToSet, privatePage:path.startsWith('/api/club/')||path.startsWith('/api/studio/')||path==='/api/login' });
    const context = { request, env, url, send, reply, async connect() {
      this.db = connectDatabase(env);
      await initialize(this.db,env);
      return this.db;
    } };
    try {
      if(typeof salonPublicRoute==='function'&&(path==='/lab'||path.startsWith('/lab/')||path==='/salon'||path.startsWith('/salon/')||path==='/api/salon'||path.startsWith('/api/salon/'))) return await salonPublicRoute(context,path);
      if((path==='/api/login'||path==='/owner-login')&&!await clubAccessVerified(context))fail(403,'禁止访问。');
      if(path==='/studio'||path.startsWith('/studio/')||path==='/api/studio'||path.startsWith('/api/studio/')) {
        if(!await clubAccessVerified(context))fail(403,'禁止访问。');
        await context.connect();
        if(typeof salonPilotAllowed==='function'&&salonPilotAllowed(context)&&['/studio/salon','/studio/salon/'].includes(path)&&['GET','HEAD'].includes(request.method)&&!await session(context,'owner')) return send('',{status:303,location:'/owner-login?salon=1',privatePage:true});
        await clubRequireOwner(context);
      }
      if(typeof salonPilotRoute==='function'&&(path==='/studio/salon'||path.startsWith('/studio/salon/')||path==='/api/studio/salon'||path.startsWith('/api/studio/salon/'))) return await salonPilotRoute(context,path);
      if (request.method === 'POST') return await post(context, path);
      if (request.method !== 'GET' && request.method !== 'HEAD') fail(405, '不支持此操作。');
      // Serve the private, no-store account shell before DB initialization; API routes remain gated.
      if (path === '/me') return profileGet(context,path);
      if (path === '/content/articles.js' && !env.DB) return send(script(source.articles), { type: 'text/javascript; charset=utf-8' });
      if (!context.db && (isLibraryPath(path) || path === '/studio' && env.DB || path.startsWith('/api/') || path.startsWith('/preview/') || path.startsWith('/preview-data/') ||
          path === '/content/articles.js' || path === '/content/collections.js' || path === '/club/desire' || path.startsWith('/club/desire/'))) await context.connect();
      return await get(context, path);
    } catch (error) {
      if (error instanceof RequestError) {
        const privatePage = path.startsWith('/api/club/') || path.startsWith('/api/studio/') || path==='/studio' || path.startsWith('/studio/') || path==='/owner-login' || path==='/api/login' || path === '/me' || path === '/api/me' || path.startsWith('/api/me/') || path === '/club/desire' || path.startsWith('/club/desire/') || path.startsWith('/preview') || path.startsWith('/studio/library') || path.startsWith('/api/studio/library');
        return send(json({ error: error.message }), { status: error.status, privatePage });
      }
      if(/UNIQUE constraint failed: club_write_events\.event/.test(error?.message||''))return reply({error:'这次提交已经成功，请刷新查看。'},409);
      console.error('ALETHEIA request failed');
      if (/\b7500\b|daily row (read|write) limit|D1.*(?:row|daily).*limit/i.test(String(error?.message||''))) {
        return send(json({code:'D1_DAILY_LIMIT',error:'数据库每日额度暂时耗尽。请在北京时间上午8点（UTC 00:00）额度重置后重试。'}),{status:503,privatePage:true});
      }
      return reply({ error: '服务暂时不可用，请稍后重试。' }, 503);
    }
  },
};

