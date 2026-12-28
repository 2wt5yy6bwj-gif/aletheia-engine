const libraryTopics = ['哲学', '精神分析', '自我', '欲望', '意识', '人性'];
const libraryAgent = 'ALETHEIALibrary';
const librarySchema = [
  `CREATE TABLE IF NOT EXISTS library_sources (
    id TEXT PRIMARY KEY, url TEXT NOT NULL UNIQUE, evidence TEXT NOT NULL, rights TEXT NOT NULL,
    label TEXT NOT NULL, author TEXT NOT NULL, edition TEXT NOT NULL, topic TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'active', checked INTEGER NOT NULL DEFAULT 0, result TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE TABLE IF NOT EXISTS library_items (
    id TEXT PRIMARY KEY, source TEXT NOT NULL REFERENCES library_sources(id), fingerprint TEXT NOT NULL,
    draft TEXT NOT NULL, live TEXT, stage TEXT NOT NULL DEFAULT 'pending',
    revision INTEGER NOT NULL DEFAULT 1, action TEXT NOT NULL DEFAULT 'collect', changed INTEGER NOT NULL,
    UNIQUE(source, fingerprint)
  )`,
  `CREATE TABLE IF NOT EXISTS library_history (
    item TEXT NOT NULL, revision INTEGER NOT NULL, draft TEXT NOT NULL, live TEXT,
    stage TEXT NOT NULL, action TEXT NOT NULL, changed INTEGER NOT NULL, PRIMARY KEY(item,revision)
  )`,
  ...['INSERT', 'UPDATE'].map(event => `CREATE TRIGGER IF NOT EXISTS library_history_${event.toLowerCase()}
    AFTER ${event} ON library_items BEGIN
      INSERT INTO library_history VALUES (new.id,new.revision,new.draft,new.live,new.stage,new.action,new.changed);
    END`),
  `CREATE TRIGGER IF NOT EXISTS library_replace_live BEFORE UPDATE OF live ON library_items
    WHEN new.live IS NOT NULL AND new.action IN ('publish','restore') BEGIN
      UPDATE library_items SET live=NULL,stage='withdrawn',revision=revision+1,
        action='supersede',changed=new.changed
      WHERE source=new.source AND id<>new.id AND live IS NOT NULL;
    END`,
  'CREATE INDEX IF NOT EXISTS library_items_live ON library_items(changed DESC) WHERE live IS NOT NULL',
  'CREATE UNIQUE INDEX IF NOT EXISTS library_one_live ON library_items(source) WHERE live IS NOT NULL',
  'CREATE INDEX IF NOT EXISTS library_sources_due ON library_sources(state,checked)',
];
const libraryFeatureSchema = [
  'CREATE TABLE IF NOT EXISTS library_home_features (item TEXT PRIMARY KEY REFERENCES library_items(id), selected INTEGER NOT NULL)',
  `CREATE TRIGGER IF NOT EXISTS library_home_unfeature AFTER UPDATE OF live ON library_items
    WHEN new.live IS NULL BEGIN DELETE FROM library_home_features WHERE item=new.id; END`,
];
async function libraryInit(db) {
  const [featureReady, qualityReady] = await Promise.all([
    db.first("SELECT name FROM sqlite_schema WHERE name='library_home_unfeature'"),
    db.first("SELECT name FROM sqlite_schema WHERE name='curation_rejections'")
  ]);
  if (!featureReady) {
    await db.batch([...librarySchema, ...libraryFeatureSchema].map(sql => db.stmt(sql)));
  }
  if (!qualityReady) {
    await db.batch(curationQualitySchema.map(sql => db.stmt(sql)));
  }
}
function libraryURL(raw) {
  let url;
  try { url = new URL(raw); } catch { fail(400, '请输入有效的 HTTPS 地址。'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.port ||
      !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(url.hostname) ||
      /\.(local|internal|localhost|test|invalid|onion|arpa|example)$/.test(url.hostname)) {
    fail(400, '来源须为公开 HTTPS 域名，且使用默认端口。');
  }
  url.hash = '';
  return url;
}
function cleanLibraryText(text) {
  return text.normalize('NFC').replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f\ufeff\u202a-\u202e\u2066-\u2069]/g,
      char => char === '\n' ? '\n' : '')
    .replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
}
async function libraryDownload(url, limit) {
  const response = await fetch(url, {
    redirect: 'manual', signal: AbortSignal.timeout(8000),
    headers: { 'User-Agent': libraryAgent, Accept: 'text/plain' },
  });
  if (!response.ok) {
    await response.body?.cancel();
    return { status: response.status };
  }
  const type = response.headers.get('Content-Type') ?? '';
  if (!/^text\/plain(?:\s*;|$)/i.test(type) ||
      (/charset\s*=/i.test(type) && !/charset\s*=\s*["']?(utf-8|us-ascii)(?:["';\s]|$)/i.test(type))) {
    await response.body?.cancel();
    throw new Error('来源须返回 UTF-8 纯文本。');
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error('来源正文为空。');
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let bytes = 0;
  let text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return { status: response.status, text: text + decoder.decode() };
      bytes += value.byteLength;
      if (bytes > limit) throw new Error('文件超过大小限制，请按章登记。');
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
function libraryRobotsAllows(text, url) {
  // Apply even other agents’ exclusions conservatively. Never use Allow to override them.
  if (/^\s*(?:crawl-delay|request-rate|visit-time)\s*:/im.test(text)) return false;
  if (text.trimStart().startsWith('<')) return false;
  const path = decodeURIComponent(url.pathname + url.search);
  for (const line of text.split(/\r?\n/)) {
    const match = line.split('#', 1)[0].match(/^\s*disallow\s*:\s*(.*?)\s*$/i);
    if (!match?.[1]) continue;
    const raw = match[1];
    const end = raw.endsWith('$');
    const pattern = decodeURIComponent(end ? raw.slice(0, -1) : raw);
    if (!pattern.startsWith('/') && pattern !== '*') return false;
    // Match the literal chunks in order, avoiding backtracking on untrusted rules.
    const chunks = pattern.split('*');
    if (!path.startsWith(chunks[0])) continue;
    if (chunks.length === 1) {
      if (!end || path === pattern) return false;
      continue;
    }
    let offset = chunks.shift().length;
    const last = end ? chunks.pop() : '';
    if (end && !path.endsWith(last)) continue;
    let matched = true;
    for (const chunk of chunks) {
      const index = path.indexOf(chunk, offset);
      if (index < 0) { matched = false; break; }
      offset = index + chunk.length;
    }
    if (matched && offset <= path.length - last.length) return false;
  }
  return true;
}
function libraryDocument(title, summary, body, plain = false) {
  const sections = plain ? [{ heading: '', body }] : contentPublishing.splitSections(body);
  const content = plain ? { version: 1, sections: [{ heading: '', blocks:
    body.split(/\n\n+/).map(text => ({ type: 'paragraph', text })),
  }] } : contentPublishing.parse(sections);
  return { title, summary, body, sections, template: 'essay', content };
}
function libraryLegacyCapture(doc) {
  return doc.curated === true && doc.collectionVersion !== 2;
}
// V4.5: summaries and digests never qualify as formal collections.
function libraryFullTextInspection(doc, row = {}) {
  const a = doc?.acquisition || {};
  const original = qualityText(a.original?.body);
  const translated = qualityText(doc?.body);
  const issues = [];
  if (a.license_mode === 'digest') issues.push('导读不得进入正式馆藏');
  if (!original || original === qualityText(a.original?.abstract) || original === qualityText(doc?.summary)) issues.push('缺少独立原文正文');
  if (!translated || translated === qualityText(doc?.summary) || !['machine','edited'].includes(a.translation)) issues.push('缺少完整中文译文');
  if (original && translated.length < Math.max(100, Math.round(original.length * 0.20))) issues.push('译文与原文规模明显不符');
  if (!row.url || !/^https:\/\//i.test(row.url) || !row.rights || !row.evidence || !/^https:\/\//i.test(row.evidence)) issues.push('全文发布授权依据缺失');
  if (doc?.curated !== true && !['Project Gutenberg','Standard Ebooks'].includes(a.provider)) issues.push('全文来源尚无可验证的采集证据');
  if (doc?.curated === true && a.translation === 'machine' && (a.translationQA?.passed !== true || !Number.isInteger(a.translationQA?.checkedUnits) || !Number.isInteger(a.fidelity?.originalUnits) || a.translationQA.checkedUnits < a.fidelity.originalUnits + (a.fidelity.appendices || 0))) issues.push('缺少全篇翻译覆盖证明');
  const report = qualityInspection(doc, {url:row.url});
  return {ok: !issues.length && report.ok, issues:[...issues,...report.issues]};
}
const libraryPublicCapture = `(
  COALESCE(json_extract(i.live,'$.acquisition.audience_tier'),'public_academic')='public_academic'
  AND COALESCE(json_extract(i.live,'$.acquisition.moderation'),'ordinary') NOT IN ('explicit','blocked','contextual')
  AND COALESCE(json_extract(i.live,'$.acquisition.license_mode'),'full_text')='full_text'
  AND json_extract(i.live,'$.acquisition.translation') IN ('machine','edited')
  AND length(trim(COALESCE(json_extract(i.live,'$.acquisition.original.body'),'')))>0
  AND (json_extract(i.live,'$.curated')=1 OR json_extract(i.live,'$.acquisition.provider') IN ('Project Gutenberg','Standard Ebooks'))
)`;
const libraryCollected = "COALESCE(json_extract(i.live,'$.collectionVersion'),0)=2";
function libraryModule(module, suggestedModule, topic) {
  if (modules.includes(module)) return module;
  if (modules.includes(suggestedModule)) return suggestedModule;
  return topic === '精神分析' ? 'psychoanalysis' : 'classical';
}
function libraryPublication(doc, topic) {
  return { ...doc, module: libraryModule(doc.module, doc.acquisition?.quality?.selectedModule, topic) };
}

// Metadata is projected without moving full research texts into the homepage or browser bootstrap.
// A single publication identity and reading component are shared with original editorial work.
const libraryPublicProjection = `SELECT i.id,s.topic,s.author,s.edition,s.url,s.evidence,s.rights,
  json_extract(i.live,'$.title') title,json_extract(i.live,'$.summary') summary,
  json_extract(i.live,'$.template') template,json_extract(i.live,'$.module') module,json_extract(i.live,'$.acquisition.license_mode') license_mode,
  json_extract(i.live,'$.acquisition.quality.selectedModule') suggestedModule,
  length(json_extract(i.live,'$.body')) bodyLength,i.changed,i.live AS publicationSnapshot
  FROM library_items i JOIN library_sources s ON s.id=i.source
  WHERE i.live IS NOT NULL AND i.stage='published' AND s.state<>'revoked'
    AND ${libraryPublicCapture}
    AND length(trim(COALESCE(json_extract(i.live,'$.title'),'')))>0
    AND length(trim(COALESCE(json_extract(i.live,'$.summary'),'')))>0
    AND length(COALESCE(json_extract(i.live,'$.body'),''))>=100`;
function libraryEditorialEntry(row) {
  if (!/^[0-9a-f]{32}$/.test(row.id)) return null;
  const module = libraryModule(row.module, row.suggestedModule, row.topic);
  return {
    id: `collection-${row.id}`, origin: 'collection', contentOnDemand: true,
    title: row.title, thinker: row.author || '作者未详',
    era: row.edition?.slice(0, 100) || '开放典籍',
    readTime: `${Math.max(1, Math.ceil(row.bodyLength / 520))} 分钟`,
    difficulty: (row.license_mode==='digest'||row.acquisition?.license_mode==='digest')?'思想导读':'原典', module, summary: row.summary,
    tags: [row.topic],
    template: ['essay','paper','classic','visual'].includes(row.template) ? row.template : 'paper',
    related: [],
  };
}
// A common admission decision is applied to *every* public surface. SQL is only a
// preliminary index filter: it must never be treated as proof of quality or rights.
function libraryApproved(row) {
  if (!row || row.stage && row.stage !== 'published' || row.state === 'revoked') return false;
  try {
    const doc = parse(row.publicationSnapshot ?? row.live);
    return libraryFullTextInspection(doc, row).ok;
  } catch { return false; }
}
function libraryPageOptions(options = {}) {
  const size = Math.min(50, Math.max(1, Number(options.size) || 8));
  const cursor = options.cursor || '';
  if (cursor && !/^\d{1,15}:[0-9a-f]{32}$/.test(cursor)) fail(400, '分页标记无效。');
  const [cursorChanged, cursorId] = cursor ? cursor.split(':') : ['0',''];
  const module = options.module || '';
  if (module && !modules.includes(module)) fail(400, '文章分区无效。');
  const query = String(options.q ?? '').trim().slice(0, 120).toLowerCase();
  const thinker = String(options.thinker ?? '').trim().slice(0, 120).toLowerCase();
  const concept = String(options.concept ?? '').trim().slice(0, 120).toLowerCase();
  return { size, cursor, cursorChanged: Number(cursorChanged), cursorId, module, query, thinker, concept };
}
function libraryRowMatches(row, options) {
  if (!libraryApproved(row)) return false;
  const item = libraryEditorialEntry(row);
  if (!item) return false;
  if (options.module && item.module !== options.module) return false;
  if (options.thinker && item.thinker.toLowerCase() !== options.thinker) return false;
  if (options.concept && !item.tags.some(tag => tag.toLowerCase() === options.concept)) return false;
  if (options.query && ![item.title,item.thinker,item.summary,item.module,...item.tags]
    .some(value => String(value).toLowerCase().includes(options.query))) return false;
  return item;
}
// Keyset pagination over a stable (changed DESC,id ASC) index. Each bounded DB
// batch is checked using the same full validator used by the reading endpoint.
// Invalid legacy/counterfeit rows never reach cards, search, home or APIs.
async function libraryEditorialPage(db, options = {}) {
  await libraryInit(db);
  const o = libraryPageOptions(options);
  const found = [];
  let changed = o.cursorChanged;
  let id = o.cursorId;
  let exhausted = false;
  let scans = 0;
  while (found.length < o.size + 1 && !exhausted && scans++ < 300) {
    const rows = await db.all(`${libraryPublicProjection}
      AND (?=0 OR i.changed<? OR (i.changed=? AND i.id>?))
      ORDER BY i.changed DESC,i.id LIMIT 40`,changed,changed,changed,id);
    if (!rows.length) { exhausted = true; break; }
    for (const row of rows) {
      changed = Number(row.changed);
      id = row.id;
      const item = libraryRowMatches(row,o);
      if (item) {
        found.push({ item, cursor: `${changed}:${id}` });
        if (found.length > o.size) break;
      }
    }
    if (rows.length < 40) exhausted = true;
  }
  const items = found.slice(0,o.size).map(x => x.item);
  return { items, hasMore: found.length > o.size,
    nextCursor: found.length > o.size ? found[o.size-1].cursor : null };
}
// Compatibility helper for the isolated test harness only. Public endpoints
// never call this unbounded function.
async function libraryEditorialCatalog(db) {
  const items=[];
  let cursor='';
  for (let pages=0;pages<200;pages++) {
    const page=await libraryEditorialPage(db,{size:50,cursor});
    items.push(...page.items);
    if (!page.hasMore) break;
    cursor=page.nextCursor;
  }
  return items;
}
const coverageTarget = 10;
const dailyLifeSeries = '精神分析与日常生活';
const coverageLabels = {
  classical: '古希腊与古典哲学',
  idealism: '理性主义与德国古典',
  existentialism: '存在主义与现象学',
  psychoanalysis: '经典与当代精神分析',
  poststructural: '后结构与批判理论',
  eastern: '东方哲学与跨文化视野',
  'daily-life': dailyLifeSeries,
  unassigned: '尚无栏目证据',
};
function coverageKeys(module, series) {
  if (!modules.includes(module)) return ['unassigned'];
  return module === 'psychoanalysis' && series === dailyLifeSeries ? [module, 'daily-life'] : [module];
}
async function libraryCoverageVisible(db, { batchLimit = 150 } = {}) {
  const counts = Object.fromEntries(Object.keys(coverageLabels).map(key => [key, 0]));
  for (const article of await liveArticles(db)) {
    for (const key of coverageKeys(article.module, article.series)) counts[key]++;
  }
  for (const [key, count] of Object.entries(await libraryCoverageCollections(db, batchLimit))) counts[key] += count;
  return counts;
}
async function libraryCoverageCollections(db, batchLimit = 150) {
  const counts = Object.fromEntries(Object.keys(coverageLabels).map(key => [key, 0]));
  let changed = null, id = '';
  for (let batch = 0; batch < batchLimit; batch++) {
    const rows = await db.all(`${libraryPublicProjection}
      AND (? IS NULL OR i.changed<? OR (i.changed=? AND i.id>?))
      ORDER BY i.changed DESC,i.id LIMIT 40`, changed, changed, changed, id);
    for (const row of rows) {
      const item = libraryRowMatches(row, {});
      if (item) counts[item.module]++;
      changed = Number(row.changed);
      id = row.id;
    }
    if (rows.length < 40) return counts;
  }
  throw Error('馆藏统计超过扫描范围');
}
async function libraryCoverageInventory(db) {
  const [visible, editorial, collections, ready] = await Promise.all([
    libraryCoverageVisible(db),
    db.all(`SELECT json_extract(draft,'$.module') module,json_extract(draft,'$.series') series,count(*) n
      FROM articles GROUP BY 1,2`),
    db.all(`SELECT COALESCE(json_extract(COALESCE(i.live,i.draft),'$.module'),
      json_extract(COALESCE(i.live,i.draft),'$.acquisition.quality.selectedModule')) module, s.topic, i.stage='published' AND i.live IS NOT NULL AS published,count(*) n
      FROM library_items i JOIN library_sources s ON s.id=i.source
      WHERE COALESCE(json_extract(COALESCE(i.live,i.draft),'$.acquisition.license_mode'),'full_text')='full_text'
        AND COALESCE(json_extract(COALESCE(i.live,i.draft),'$.acquisition.audience_tier'),'public_academic')='public_academic'
        AND COALESCE(json_extract(COALESCE(i.live,i.draft),'$.acquisition.moderation'),'ordinary') NOT IN ('explicit','blocked','contextual')
      GROUP BY 1,2,3`),
    db.all(`SELECT i.draft,i.live,i.stage,s.url,s.evidence,s.rights,s.state,s.topic
      FROM library_items i JOIN library_sources s ON s.id=i.source
      WHERE i.live IS NULL AND i.stage IN ('pending','approved') AND s.state='active'
      AND json_extract(i.draft,'$.acquisition.translation') IN ('edited','machine')
      AND NOT EXISTS(SELECT 1 FROM publication_reviews p WHERE p.item=i.id AND p.status='pending')`),
  ]);
  const rows = Object.fromEntries(Object.entries(coverageLabels).map(([key, label]) =>
    [key, { label, inventory: 0, visible: visible[key], pending: 0 }]));
  for (const row of editorial) {
    for (const key of coverageKeys(row.module, row.series)) rows[key].inventory += row.n;
  }
  const topicKey = row => row.published || modules.includes(row.module) || row.topic === '精神分析'
    ? libraryModule(row.module, null, row.topic) : 'unassigned';
  for (const row of collections) rows[topicKey(row)].inventory += row.n;
  for (const row of ready) {
    const doc = parse(row.draft);
    if (!libraryFullTextInspection(doc,row).ok) continue;
    const a = doc.acquisition;
    if (a.quality?.semanticRequired === true && !await fidelitySealValid(doc)) continue;
    if (['Project Gutenberg','Standard Ebooks'].includes(a.provider) && a.sourceVerification !== 'official-match') continue;
    rows[topicKey({module:doc.module || a.quality?.selectedModule,topic:row.topic})].pending++;
  }
  return rows;
}
function libraryCoveragePanel(rows) {
  return `<section aria-labelledby="library-coverage"><h2 id="library-coverage">栏目馆藏覆盖率</h2>
    <p>目标为每栏 ${coverageTarget} 篇。库存含编辑与全文馆藏记录；待出版为通过全文检查且未公开的记录。日常生活同时计入精神分析。</p>
    <table><thead><tr><th scope="col">栏目</th><th scope="col">库存</th><th scope="col">有效文章</th>
    <th scope="col">待出版</th><th scope="col">缺口</th><th scope="col">覆盖率</th></tr></thead>
    <tbody>${Object.entries(rows).map(([key, row]) => {
      const hasTarget = key !== 'unassigned';
      return `<tr><th scope="row">${row.label}</th><td>${row.inventory}</td><td>${row.visible}</td><td>${row.pending}</td>
        <td>${hasTarget ? Math.max(0, coverageTarget - row.visible) : '—'}</td>
        <td>${hasTarget ? Math.min(100, row.visible * 100 / coverageTarget) + '%' : '—'}</td></tr>`;
    }).join('')}</tbody></table></section>`;
}
async function libraryEditorialFull(db, articleId) {
  if (typeof articleId !== 'string' || !/^collection-[0-9a-f]{32}$/.test(articleId)) fail(400, '文章编号无效。');
  await libraryInit(db);
  const id = articleId.slice('collection-'.length);
  const row = await db.first(`SELECT i.id,i.live,s.topic,s.author,s.edition,s.url,s.evidence,s.rights,
    s.state,i.stage FROM library_items i JOIN library_sources s ON i.source=s.id
    WHERE i.id=? AND i.live IS NOT NULL AND i.stage='published' AND s.state<>'revoked'
      AND ${libraryPublicCapture}`, id);
  if (!row) fail(404, '文章尚未公开或已撤回。');
  const doc = parse(row.live);
  if (!libraryFullTextInspection(doc,row).ok) fail(404, '完整馆藏准入未通过。');
  const entry = libraryEditorialEntry({ ...row, ...doc, bodyLength: doc.body.length,
    suggestedModule: doc.acquisition?.quality?.selectedModule });
  if (!entry) fail(404, '文章无法读取。');
  const sections = Array.isArray(doc.sections) && doc.sections.length &&
    doc.sections.every(section => typeof section?.heading === 'string' && typeof section?.body === 'string')
    ? doc.sections : contentPublishing.splitSections(doc.body);
  return {
    ...entry, contentOnDemand: false, sections, presentation:doc.presentation||null,
    content: contentPublishing.ready(doc.content) ? doc.content : doc.content ? {version:1,sections:sections.map(s=>({heading:s.heading,blocks:s.body.split(/\n\n+/).filter(t=>t.trim()).map(text=>({type:'paragraph',text}))}))} : contentPublishing.parse(sections),
    originalText: doc.acquisition.original.body,
    sourceInfo: {
      originalTitle: doc.acquisition?.original?.title || doc.acquisition?.originalTitle || row.title,
      edition: row.edition, translator: doc.acquisition?.translation === 'edited' ? '人工校订译文' :
        doc.acquisition?.translation === 'machine' ? '机器辅助译文' : '',
      sourceRights: row.rights, sourceUrl: row.url,
    },
    sources: doc.acquisition?.license_mode==='digest'?[{label:'阅读原文',url:row.url}]:[{ label: '原文来源', url: row.url }, { label: '转载授权依据', url: row.evidence }],
  };
}
async function homeEditorialFallback(db, limit) {
  if (limit <= 0) return [];
  const entries = [];
  let before = null;
  while (entries.length < limit) {
    const rows = before === null
      ? await db.all('SELECT rowid AS homeRowid,published FROM articles WHERE published IS NOT NULL ORDER BY rowid DESC LIMIT 16')
      : await db.all('SELECT rowid AS homeRowid,published FROM articles WHERE published IS NOT NULL AND rowid<? ORDER BY rowid DESC LIMIT 16', before);
    if (!rows.length) break;
    for (const row of rows) {
      const article = editorialReading(parse(row.published));
      if (article) entries.push(article);
      if (entries.length === limit) break;
    }
    if (rows.length < 16 || entries.length === limit) break;
    before = rows[rows.length - 1].homeRowid;
  }
  return entries;
}
async function editorialHome(db) {
  // Only a small, stable excerpt belongs on the immersive homepage. Every other
  // approved work is available in the same topic grid and modal reader.
  const collection = (await libraryEditorialPage(db,{size:8})).items
    .map(a => ({ ...a, href: `/library?article=${a.id}`, sort: 1 }));
  const editorial = (await homeEditorialFallback(db, 8 - collection.length)).map(a => ({id:a.id,title:a.title,summary:a.summary,thinker:a.thinker,module:a.module,readingScope:a.readingScope,href: `/library?article=${a.id}`, sort: 0}));
  const entries = [...collection, ...editorial].slice(0, 8);
  if (!entries.length) return '';
  return `<section class="home-literature" aria-labelledby="home-new-reading-title">
    <h2 id="home-new-reading-title">近期阅读</h2>
    <ul>${entries.map(a => `<li class="publication" data-theme="${contentPublishing.theme(a)}" data-template="essay">
      <p class="home-literature-topic">${escapeHTML(({classical:'古典哲学',idealism:'理性与德国古典',existentialism:'存在与现象学',psychoanalysis:'精神分析',poststructural:'批判理论',eastern:'东方哲学'})[a.module] || '思想阅读')}</p>
      <h3><a href="${escapeHTML(a.href)}">${escapeHTML(a.title)}</a></h3>
      <p class="home-literature-byline">${escapeHTML(a.thinker)} · ${escapeHTML(a.readTime || '')}</p>
      <p>${escapeHTML(a.summary)}</p></li>`).join('')}</ul>
    <p><a href="/library" class="entry-cue">浏览全部已公开文章 →</a></p>
  </section>`;
}

async function libraryHome(db) {
  let rows;
  try { rows = await db.all(`SELECT i.id,i.live AS publicationSnapshot,s.url,s.evidence,s.rights,s.topic,s.author,json_extract(i.live,'$.title') AS title,
    json_extract(i.live,'$.summary') AS summary,json_extract(i.live,'$.template') AS template FROM library_home_features f
    JOIN library_items i ON i.id=f.item JOIN library_sources s ON s.id=i.source
    WHERE i.live IS NOT NULL AND i.stage='published' AND s.state<>'revoked' AND ${libraryCollected}
      AND ${libraryPublicCapture}
    ORDER BY f.selected DESC,i.id LIMIT 32`); } catch(error) {
    if(/no such table: (?:main\.)?library_home_features\b/i.test(String(error))) return '';
    throw error;
  }
  const approvedRows = rows.filter(libraryApproved).slice(0,8);
  if (!approvedRows.length) return '';
  return `<section class="home-literature" aria-labelledby="home-literature-title">
    <h2 id="home-literature-title">精选阅读</h2><ul>
    ${approvedRows.map(row => `<li class="publication" data-theme="${contentPublishing.theme(libraryPublication({}, row.topic))}" data-template="${contentPublishing.templates.includes(row.template)?row.template:'paper'}">
      <p class="home-literature-topic">${escapeHTML(row.topic)}</p>
      <h3><a href="/library?article=collection-${row.id}">${escapeHTML(row.title)}</a></h3>
      <p class="home-literature-byline">${escapeHTML(row.author)}</p>
      <p>${escapeHTML(row.summary)}</p></li>`).join('')}
    </ul></section>`;
}
async function libraryCollect(db, sourceId) {
  const now = time();
  const row = await db.first(`UPDATE library_sources SET checked=?,result='检查中'
    WHERE id=(SELECT id FROM library_sources WHERE state='active' AND result NOT IN ('Europe PMC 自动策展','MDPI 自动策展','Frontiers in Psychology 自动策展','Frontiers in Psychiatry 自动策展','Frontiers in Sociology 自动策展','PLOS One 自动策展','PLOS Mental Health 自动策展','Political Philosophy 自动策展','Genealogy+Critique 自动策展','Open Library of Humanities 自动策展','Open Screens 自动策展','Free & Equal 自动策展','Zygon 自动策展','ASIANetwork Exchange 自动策展') AND result NOT LIKE 'Gutenberg 公版原文%' AND result<>'Standard Ebooks 核验原典' AND result<>'RSS 原创导读' AND rights<>'原创思想导读 · 仅基于来源元数据 · 原文外链' AND checked<=?
      AND (? IS NULL OR id=?) ORDER BY checked,id LIMIT 1) RETURNING *`,
    now, now - (sourceId ? 60 : 86400), sourceId, sourceId);
  if (!row) return { result: '没有到期的启用来源。' };
  let result;
  try {
    const url = libraryURL(row.url);
    const robots = await libraryDownload(new URL('/robots.txt', url), 512000);
    if (robots.status !== 200 || !libraryRobotsAllows(robots.text, url)) throw new Error('robots.txt 未明确允许本次采集。');
    const response = await libraryDownload(url, 250000);
    if (response.status !== 200) throw new Error(`来源返回 HTTP ${response.status}。`);
    const body = cleanLibraryText(response.text);
    if (!body || body.length > 100000 || /^\s*<(?:!doctype|html|\?xml)/i.test(body)) throw new Error('正文为空、超长或格式无效。');
    const hash = await digest(body.replace(/\s+/gu, ' '));
    const update = await db.run(`INSERT INTO library_items (id,source,fingerprint,draft,changed)
      SELECT ?,id,?,?,? FROM library_sources
      WHERE id=? AND state='active' AND checked=?
      AND NOT EXISTS (SELECT 1 FROM library_items WHERE fingerprint=?)
      AND NOT EXISTS (SELECT 1 FROM library_items WHERE source=? AND fingerprint<>? AND stage IN ('pending','approved'))
      ON CONFLICT(source,fingerprint) DO NOTHING`,
      random(16), hash, json(libraryDocument(row.label, '', body, true)), now, row.id, now, hash, row.id, hash);
    result = update.meta.changes ? '已加入待审核。' : '已有相同正文、该来源有未处理版本，或本次采集已取消。';
  } catch (error) {
    result = String(error.message).slice(0, 240);
  }
  await db.run('UPDATE library_sources SET result=? WHERE id=? AND checked=?', result, row.id, now);
  return { result };
}
async function libraryManage(db, action, data, env) {
  await libraryInit(db);
  if (action === 'content-batch') return adminContentBatch(db,data,env);
  if (action.startsWith('legacy-')) return legacyManage(db,action,data,env);
  if (action.startsWith('ops-')) return opsManage(db,action,data,env);
  if (action === 'archive-import') return originalImport(db, data);
  if (['auto-on','auto-off','auto-sweep','auto-resolve'].includes(action)) {
    if (!await autoInit(db)) fail(409,'请先在 D1 执行 007 和 008 数据库迁移。');
    if (action==='auto-on'||action==='auto-off') {
      await db.run('UPDATE publication_policy SET enabled=?,updated=? WHERE id=1',Number(action==='auto-on'),time());
      return {result: action==='auto-on'?'已开启：仅完整合格的普通文献自动出版，5% 抽检。':'自动出版已暂停。'};
    }
    if (action==='auto-sweep') return {result: '自动出版复核结果：'+json(await autoPublishSweep(db))};
    if (!/^[0-9a-f]{32}$/.test(data.id??'')) fail(400,'抽检编号无效。');
    const done=await db.run(`UPDATE publication_reviews SET status='resolved',resolved_at=?
      WHERE item=? AND reason='sample' AND status='pending'`,time(),data.id);
    if (!done.meta.changes) fail(409,'没有需要处理的抽检。');
    return {result:'抽检记录已标为完成。'};
  }
  if (action === 'curation-run') return { result: await curationRun(db, env, Date.now()) };
  if (['curation-on', 'curation-off'].includes(action)) {
    await curationInit(db);
    await db.run('UPDATE curation_settings SET enabled=? WHERE id=1', Number(action === 'curation-on'));
    return { result: action === 'curation-on' ? '自动策展开关已开启。' : '自动策展已暂停。' };
  }
  if (action === 'source') {
    const url = libraryURL(clip(data, 'url', 1, 1500));
    const evidence = libraryURL(clip(data, 'evidence', 1, 1500));
    if (!libraryTopics.includes(data.topic) || data.confirmed !== true) fail(400, '请选择主题并确认采集及转载授权。');
    const created = await db.run(`INSERT INTO library_sources (id,url,evidence,rights,label,author,edition,topic)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(url) DO NOTHING`, random(16), url.href, evidence.href,
      clip(data, 'rights', 10, 1000), clip(data, 'label', 1, 180), clip(data, 'author', 1, 150),
      clip(data, 'edition', 1, 250), data.topic);
    if (!created.meta.changes) fail(409, '该地址已登记。');
    return { result: '来源已登记。' };
  }
  if (typeof data.id !== 'string' || !/^[0-9a-f]{32}$/.test(data.id)) fail(400, '资料编号无效。');
  if (action === 'collect') return libraryCollect(db, data.id);
  if (['pause', 'resume', 'revoke'].includes(action)) {
    const state = { pause: 'paused', resume: 'active', revoke: 'revoked' }[action];
    const update = await db.run("UPDATE library_sources SET state=? WHERE id=? AND state<>'revoked'", state, data.id);
    if (!update.meta.changes) fail(409, '来源不存在或授权已撤销。');
    return { result: '来源状态已更新。' };
  }
  const row = await db.first(`SELECT i.*,s.state,s.url,s.topic,s.rights,s.evidence FROM library_items i
    JOIN library_sources s ON s.id=i.source WHERE i.id=?`, data.id);
  if (!row || row.revision !== data.revision) fail(409, '资料已更新，请刷新后重试。');
  if (action === 'unfeature') {
    await db.run('DELETE FROM library_home_features WHERE item=?', row.id);
    return { result: '已移出首页精选。' };
  }
  if (action === 'feature') {
    if (!row.live || !libraryFullTextInspection(parse(row.live),row).ok) fail(409, '需要通过本版质量审核后才可精选。');
    const change = await db.run(`INSERT INTO library_home_features (item,selected)
      SELECT i.id,? FROM library_items i JOIN library_sources s ON s.id=i.source
      WHERE i.id=? AND i.revision=? AND i.live IS NOT NULL AND i.stage='published' AND s.state<>'revoked' AND ${libraryCollected} AND ${libraryPublicCapture}
      ON CONFLICT(item) DO UPDATE SET selected=excluded.selected`, time(), row.id, row.revision);
    if (!change.meta.changes) fail(409, '请先发布已审核的采集文章。');
    return { result: '已加入首页精选。' };
  }
  let { draft, live, stage } = row;
  const doc = parse(draft);
  if (libraryLegacyCapture(doc) && ['save', 'approve', 'publish', 'restore'].includes(action)) {
    fail(409, '旧版自动摘要已隔离。可保留记录、撤回或拒绝。');
  }
  if (['approve','publish','restore'].includes(action)) {
    const candidate = action === 'restore'
      ? await db.first(`SELECT live FROM library_history WHERE item=? AND revision=?
        AND action IN ('publish','restore','approve')`, row.id, Number.isInteger(data.version) ? data.version : -1)
      : { live: draft };
    if (candidate?.live) {
      const candidateDoc = parse(candidate.live);
      if (['Project Gutenberg','Standard Ebooks'].includes(candidateDoc.acquisition?.provider) && candidateDoc.acquisition.sourceVerification !== 'official-match')
        fail(409,'原典尚未与官方全文独立核验；请在采集中心重新导入同一版本完成核验。');
      const report = libraryFullTextInspection(candidateDoc,row);
      if (!report.ok) fail(409, '质量审核不通过：' + report.issues.join('；'));
    }
  }
  if(action==='recheck'&&doc.acquisition?.license_mode==='digest')fail(409,'导读使用独立审核，不走全文翻译复核。');
  if(action==='recheck'&&doc.acquisition?.license_mode==='digest')fail(409,'导读使用独立审核，不走全文翻译复核。');
  if(action==='recheck'&&row.state==='active'&&['pending','approved'].includes(stage)&&doc.acquisition?.originalAI?.version===1){
    try{draft=json(await classicRecheckEdited(db,env,doc));stage='pending';}catch(error){fail(409,String(error.message).slice(0,180));}
  } else if (action === 'recheck' && row.state === 'active' && ['pending','approved'].includes(stage) &&
      doc.curated === true && doc.collectionVersion === 2) {
    try {
      draft = json(await curationRecheckDraft(db, env, doc));
      stage = 'pending';
    } catch (error) {
      if (error instanceof RequestError) throw error;
      fail(409, String(error.message).slice(0, 180));
    }
  } else if (action === 'reopen' && row.state === 'active' &&
      ['withdrawn','rejected'].includes(stage) && !libraryLegacyCapture(doc)) {
    stage = 'pending';
    live = null;
  } else if (action === 'translate' && row.state === 'active' && stage === 'pending' && doc.acquisition?.translation === 'manual') {
    try { draft = json(await curationRetryDraft(db, env, doc)); }
    catch (error) {
      if (error instanceof RequestError) throw error;
      fail(409, String(error.message).slice(0, 180));
    }
  } else if (action === 'save' && row.state !== 'revoked' && ['pending', 'approved'].includes(stage)) {
    const body = clip({ body: cleanLibraryText(clip(data, 'body', 1, 100000)) }, 'body', 1, 100000);
    const edited = libraryDocument(clip(data, 'title', 1, 180), clip(data, 'summary', 1, 1000), body);
    // The owner, not the collector, makes the final topic and visual-template choice.
    // Existing automated recommendations are only a default for the edit form.
    const module = data.module ?? doc.module ?? doc.acquisition?.quality?.selectedModule ??
      (row.topic === '精神分析' ? 'psychoanalysis' : 'classical');
    const template = data.template ?? doc.template ?? edited.template;
    if (!modules.includes(module) || !['essay','paper','classic','visual'].includes(template)) {
      fail(400, '请选择有效的文章专题和阅读版式。');
    }
    draft = json({ ...doc, ...edited, module, template,
      ...(doc.acquisition && { acquisition: { ...doc.acquisition,
        translation: doc.acquisition.license_mode==='digest'?'not-applicable':/\p{Script=Han}/u.test(body) ? 'edited' : 'manual',
        ...(doc.acquisition.license_mode==='digest'?{digestQA:{...doc.acquisition.digestQA,passed:false}}:{}),
        ...(doc.acquisition.audienceReview?{audienceReview:{...doc.acquisition.audienceReview,translationChecked:doc.acquisition.audienceReview.translationChecked===true&&edited.title===doc.title&&edited.summary===doc.summary&&edited.body===doc.body}}:{}),
        fidelity: { ...(doc.acquisition.fidelity ?? {}),
          reviewedByOwner: doc.acquisition.fidelity?.reviewedByOwner === true || (data.completeReviewed === true || data.completeReviewed === 'on') } } }),
    });
    stage = 'pending';
  } else if (action === 'approve' && row.state === 'active' && stage === 'pending' &&
      data.confirmed === true && doc.summary &&
      (!doc.acquisition || (doc.acquisition.translation !== 'manual' &&
        /\p{Script=Han}/u.test(doc.title) && /\p{Script=Han}/u.test(doc.body)))) {
    // Owner approval is the definitive public release, never a hidden terminal state.
    live = draft;
    stage = 'published';
  } else if (action === 'reject' && ['pending', 'approved'].includes(stage)) {
    stage = 'rejected';
  } else if (action === 'publish' && row.state === 'active' && stage === 'approved') {
    live = draft;
    stage = 'published';
  } else if (action === 'archive' && live===null && ['rejected','withdrawn'].includes(stage)) {
    stage = 'archived';
  } else if (action === 'withdraw' && live !== null) {
    live = null;
    stage = 'withdrawn';
  } else if (action === 'restore' && row.state === 'active') {
    const version = await db.first(`SELECT live FROM library_history WHERE item=? AND revision=?
      AND action IN ('publish','restore','approve')`, row.id, Number.isInteger(data.version) ? data.version : -1);
    if (!version?.live || libraryLegacyCapture(parse(version.live))) fail(400, '请选择可公开的历史版本。');
    live = version.live;
    stage = 'published';
  } else fail(409, '当前状态不允许此操作。请检查授权、摘要和审批状态。');

  // Publishing a replacement hides the previous capture atomically, while preserving history.
  const updated = await db.run(`UPDATE library_items SET draft=?,live=?,stage=?,revision=revision+1,action=?,changed=?
    WHERE id=? AND revision=? AND EXISTS (SELECT 1 FROM library_sources WHERE id=source AND state=?)`,
    draft, live, stage, action === 'approve' ? 'publish' : action, time(), row.id, row.revision, row.state);
  if (!updated.meta.changes) fail(409, '资料或授权已更新，请刷新后重试。');
  return { result: '资料已更新。' };
}

const libraryStatus = {
  active: '启用', paused: '暂停', revoked: '授权已撤销', pending: '待审核', approved: '已批准',
  archived: '已归档', rejected: '已拒绝', published: '已发布', withdrawn: '已撤回',
};
const libraryActions = {
  'curation-on': '开启自动策展', 'curation-off': '暂停自动策展', 'curation-run': '立即尝试采集一批',
  'ops-ai-enable':'开启','ops-ai-disable':'关闭','ops-provider-pause':'暂停模型','ops-provider-resume':'恢复模型','ops-source-pause':'暂停信源','ops-source-resume':'启用信源','ops-edition-pause':'暂停原典版本','ops-fidelity-accept':'确认争议译文并继续复核','ops-retry':'重新排队','legacy-retry':'重试旧馆藏翻译',
  'auto-on':'开启合格文献自动出版', 'auto-off':'暂停自动出版',
  'auto-sweep':'复核可自动出版的草稿', 'auto-resolve':'完成本篇抽检',
  feature: '加入首页精选', unfeature: '移出首页精选', recheck: '重新核验主题与原文', reopen: '转为待审核', translate: '用 AI 重译全文', save: '保存草稿', approve: '审核通过并公开', reject: '拒绝', publish: '发布',
  withdraw: '撤回', restore: '恢复此版', pause: '暂停采集', resume: '启用采集',
  revoke: '撤销授权并下架', collect: '立即采集',
};
function libraryPage(title, back, body, studio = false, dashboard = false) {
  return `<!doctype html><html lang="zh-CN"${studio ? '' : ' class="material-page"'}><head><meta charset="utf-8">
<meta name="color-scheme" content="light dark">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><title>${escapeHTML(title)} · ALETHEIA</title>
<link rel="icon" href="/assets/favicon.ico" sizes="16x16 32x32">
<link rel="icon" href="/assets/favicon.svg" type="image/svg+xml" sizes="any">
<link rel="apple-touch-icon" href="/assets/apple-touch-icon.png" sizes="180x180">
<link rel="stylesheet" href="/assets/studio.css"><link rel="stylesheet" href="/assets/library.css"><link rel="stylesheet" href="/assets/content.css"><link rel="stylesheet" href="/assets/mobile.css">
<script src="/assets/account-theme.js"></script>${studio ? '<link rel="stylesheet" href="/assets/admin-workspaces.css"><script defer src="/assets/library-studio.js"></script><script defer src="/assets/admin-content.js"></script><script defer src="/assets/admin-workspaces.js"></script><script defer src="/assets/legacy-translation-studio.js"></script><script defer src="/assets/publication-monitor.js"></script>' : ''}
${studio ? '' : '<link rel="stylesheet" href="/assets/material.css">'}
</head><body><a class="skip-link" href="#mainContent">跳到正文</a><header class="masthead"><div><a href="/" class="brand">ALETHEIA</a>
<a href="${back}">返回${studio ? '后台' : back === '/' ? '首页' : '典籍库'}</a></div></header>
<main id="mainContent" class="library-page${dashboard ? ' admin-library' : ''}"${studio ? '' : ' data-public-library'} tabindex="-1">${dashboard ? '' : `<h1>${escapeHTML(title)}</h1>`}${studio ? '<p id="library-status" role="status"></p>' : ''}${body}</main></body></html>`;
}
function libraryProvenance(row) {
  const safe = escapeHTML;
  return `<dl class="library-provenance"><dt>作者及译者</dt><dd>${safe(row.author)}</dd>
<dt>版本</dt><dd>${safe(row.edition)}</dd><dt>主题</dt><dd>${safe(row.topic)}</dd>
<dt>版权及署名</dt><dd>${safe(row.rights)}</dd>
<dt>出处</dt><dd><a href="${safe(row.url)}" rel="noreferrer">原始来源</a> · <a href="${safe(row.evidence)}" rel="noreferrer">授权依据</a></dd></dl>`;
}
function libraryText(doc, row, linkToPublic = true) {
  const safe = escapeHTML;
  const structured = contentPublishing.ready(doc.content);
  const paragraphs = structured ? contentPublishing.render(libraryPublication(doc, row.topic), 'library-reader')
    : doc.body.split(/\n\n+/).map(p => contentPublishing.renderPlain(p)).join('');
  return `${doc.template !== 'paper' || !structured ? '<p class="library-summary">' + safe(doc.summary) + '</p>' : ''}
    ${libraryProvenance(row)}
    ${linkToPublic?`<p><a href="/library?article=collection-${safe(row.id)}">打开沉浸阅读器（中文 / 原文 / 双语）</a></p>`:''}
    <article class="library-text"><h2>中文译文</h2>${paragraphs}</article>
    ${doc.acquisition?.original?.body ? `<details><summary>完整原文</summary><article class="library-text">${doc.acquisition.original.body.split(/\n\n+/).map(p=>contentPublishing.renderPlain(p)).join('')}</article></details>` : ''}`;
}
function libraryForm(action, id, revision, content, confirm = '') {
  return `<form data-action="${action}" data-id="${id}" data-revision="${revision ?? ''}" data-confirm="${confirm}">
    ${content ?? ''}<button type="submit">${libraryActions[action]}</button></form>`;
}
async function libraryGet(context, path) {
  const studio = path.startsWith('/studio/');
  const reading = path.startsWith('/reading/');
  const back = studio ? '/studio' : reading ? '/' : '/library';
  const { db, send, url, env } = context;
  const dashboard = studio && !path.split('/')[3];
  const render = async (title, body) => {
    if (!dashboard) return send(libraryPage(title, back, body, studio, dashboard),
      { type: 'text/html; charset=utf-8', privatePage: studio });
    const navStart = body.indexOf('<nav class="admin-nav"');
    const navEnd = body.indexOf('</nav>',navStart);
    const panelStart = body.indexOf('<div class="admin-panels">',navEnd);
    if (navStart < 0 || navEnd < 0 || panelStart < 0 || !body.endsWith('</div></div></div>')) throw Error('Invalid admin dashboard layout');
    const nav = body.slice(body.indexOf('>',navStart)+1,navEnd)
      .replaceAll('admin-overview','admin-library-overview').replace('<span>总览</span><small>馆藏状态</small>','<span>馆藏概览</span><small>馆藏状态</small>');
    const panels = body.slice(panelStart+'<div class="admin-panels">'.length,-'</div></div></div>'.length)
      .replaceAll('id="admin-overview"','id="admin-library-overview"');
    const controls=await monitorAIControls(db,env).catch(()=>'<p>开关读取失败，请刷新重试。</p>');
    const quick='<details id="owner-ai" open><summary>AI 功能开关</summary><div data-ai-quick>'+controls+'</div></details>';
    let page = source.studio
      .replace('</head>', '<link rel="stylesheet" href="/assets/library.css"><link rel="stylesheet" href="/assets/content.css"><script defer src="/assets/library-studio.js"></script><script defer src="/assets/admin-content.js"></script><script defer src="/assets/legacy-translation-studio.js"></script><script defer src="/assets/publication-monitor.js"></script></head>')
      .replace('<section id="studio" class="admin-shell" hidden>', '<p id="library-status" role="status"></p><section id="studio" class="admin-shell" data-unified hidden>')
      .replace(/<a class="admin-button"[^>]*href="\/studio\/library">进入资源管理台<\/a>/, '')
      .replace(/<a class="admin-button"[^>]*href="\/studio\/library">管理馆藏与自动出版<\/a>/, '<a class="admin-button" href="#admin-monitor" data-admin-tab="admin-monitor">查看自动出版</a>')
      .replace('<p class="hint">普通文献的自动采集、隔离及抽检在资源管理台处理。</p>','')
      .replace('<p>管理原创文章、专区章节及会员阅读权限。</p>','<p>内容创作、馆藏资源、自动出版与系统管理。</p>')
      .replace('<div class="admin-grid">',quick+'<div class="console-global-status"><a href="#admin-diagnostics" data-admin-tab="admin-diagnostics" data-diag-summary>故障诊断 · 等待检测</a></div><div class="admin-grid">')
      .replace(/<nav class="admin-nav"[\s\S]*?<\/nav>/, original => {
        const links = [...(original+nav+'<a href="#admin-diagnostics" data-admin-tab="admin-diagnostics"><span>故障诊断</span></a>').matchAll(/<a href="#([^"]+)" data-admin-tab="[^"]+">[\s\S]*?<\/a>/g)];
        const groups = [['运营',['admin-overview']],['内容创作',['admin-writing','admin-desire']],['馆藏资源',['admin-library-overview','admin-items','admin-sources']],['自动出版',['admin-monitor','admin-diagnostics','admin-acquisition','admin-publication']],['系统管理',['admin-ai','admin-access']]];
        return '<nav class="admin-nav" aria-label="管理导航">'+groups.map(([label,ids])=>'<div class="console-nav-group"><p>'+label+'</p>'+ids.map(id=>links.find(link=>link[1]===id)?.[0]||'').join('')+(label==='系统管理'?'<a href="/studio/club"><span>长桌管理</span><small>匿名讨论与身份审计</small></a><a href="/studio/club/security"><span>长桌安全迁移</span><small>加密状态与维护</small></a>':'')+'</div>').join('')+'</nav>';
      })
      .replace('<div class="admin-panels">','<div class="admin-panels">'+diagnosticsPanel()+panels);
    return send(page,{type:'text/html; charset=utf-8',privatePage:true});
  };
  if (studio && !await session(context, 'owner')) {
    if (dashboard && url.searchParams.has('consolePanel')) return send(json({error:'请先登录。'}),{status:401,privatePage:true});
    return send(null, { status: 302, privatePage: true, location: '/studio' });
  }
  if (!dashboard || url.searchParams.has('consolePanel')) await libraryInit(db);
  const safe = escapeHTML;
  const id = path.split('/')[reading ? 2 : 3];
  if (id) {
    const row = await db.first(`SELECT i.*,s.url,s.evidence,s.rights,s.label,s.author,s.edition,s.topic,s.state,
      EXISTS(SELECT 1 FROM library_home_features WHERE item=i.id) AS featured
      FROM library_items i JOIN library_sources s ON s.id=i.source
      WHERE i.id=? ${studio ? '' : `AND i.live IS NOT NULL AND s.state<>'revoked' AND ${libraryPublicCapture}`}`, id);
    if (!row) fail(404, '找不到该资料。');
    const doc = parse(studio ? row.draft : row.live);
    if (!studio) {
      if (row.stage !== 'published' || !libraryFullTextInspection(doc,row).ok) fail(404, '文章尚未公开或已撤回。');
      if (reading && doc.collectionVersion !== 2) fail(404, '找不到该文章。');
      if (!reading && doc.collectionVersion === 2) return send(null, { status: 302, location: '/reading/' + id });
      return render(doc.title, `${reading ? '' : '<p><a href="/library/collection">← 站内馆藏</a></p>'}${libraryText(doc, row)}`);
    }
    const form = (action, body, confirmation) => libraryForm(action, row.id, row.revision, body, confirmation);
    const requested = url.searchParams.get('version');
    let selected = doc;
    let versionLabel = '当前草稿';
    if (requested !== null) {
      if (!/^[1-9]\d{0,9}$/.test(requested)) fail(400,'版本号无效。');
      const old = await db.first('SELECT draft,live FROM library_history WHERE item=? AND revision=?',row.id,Number(requested));
      if (!old) fail(404,'找不到馆藏版本。');
      selected = parse(old.live || old.draft);
      versionLabel = '第 '+requested+' 版';
    }
    if (url.searchParams.get('view')==='preview') {
      return render(selected.title,`<p>${legacyScope(env)==='preview'?'预览':'正式'} · ${versionLabel} · 仅站长可见</p>${libraryText(selected,row,false)}`);
    }
    const versions = await db.all(`SELECT revision,action,changed,live IS NOT NULL publicSnapshot FROM library_history
      WHERE item=? ORDER BY revision DESC LIMIT 30`, row.id);
    const legacy = libraryLegacyCapture(doc);
    const reviewable = row.state !== 'revoked' && ['pending','approved'].includes(row.stage);
    const editable = reviewable && !legacy;
    const acquisition = doc.acquisition;
    return render(doc.title, `<p><a href="/studio/library#admin-items">← 内容管理</a></p>
      <p>${libraryStatus[row.stage]} · 来源${libraryStatus[row.state]} · 第 ${row.revision} 版 · ${legacyScope(env)==='preview'?'预览':'正式'} · 更新 ${monitorDate(row.changed)}</p>
      ${adminCollectionDetails(doc,row)}
      ${legacy ? '<p>旧版自动采集摘要已隔离，仅后台可见。</p>' : ''}
      ${['Project Gutenberg','Standard Ebooks'].includes(acquisition?.provider) ? `<p>原文来源校验 · ${acquisition.sourceVerification === 'official-match' ? '官方全文一致' : '尚未独立核验，禁止新发布'}</p>` : ''}
      ${acquisition ? `<p>翻译状态 · ${{ manual: '待人工翻译', machine: '机器初译待校对', edited: '已编辑待校对' }[acquisition.translation]}
        ${acquisition.issue ? ' · 采集时记录 · ' + safe(acquisition.issue) : ''}</p>
        ${acquisition.translationQA?.critical?.length ? `<details open><summary>术语硬告警（${acquisition.translationQA.criticalCount ?? acquisition.translationQA.critical.length}）</summary><ul>${acquisition.translationQA.critical.map(t => `<li>${safe(t)}</li>`).join('')}</ul></details>` : ''}
        ${acquisition.translationQA?.advisories?.length ? `<details><summary>术语校对提示（${acquisition.translationQA.advisoryCount ?? acquisition.translationQA.advisories.length}）</summary><ul>${acquisition.translationQA.advisories.map(t => `<li>${safe(t)}</li>`).join('')}</ul></details>` : ''}
        <details><summary>对照原文和许可</summary><p><a href="${safe(acquisition.xmlURL || acquisition.catalogURL || '')}" rel="noreferrer">${['Project Gutenberg','Standard Ebooks'].includes(acquisition.provider) ? '原著来源目录' : 'JATS 全文 XML'}</a></p>
        <p>${safe(acquisition.licenseText)}</p>
        <h3>${safe(acquisition.original.title)}</h3><p>${safe(acquisition.original.abstract)}</p>
        <article class="library-text">${acquisition.original.body.split(/\n\n+/).map(part => contentPublishing.renderPlain(part)).join('')}</article></details>` : ''}
      <details open><summary>阅读预览与出处 · ${versionLabel}</summary>
        ${requested?adminVersionComparison(doc,selected):''}
        <p><a href="?view=preview${requested?'&amp;version='+requested:''}" target="_blank" rel="noopener">单独打开阅读预览</a></p>
        <div data-library-preview data-preview-url="?view=preview${requested?'&amp;version='+requested:''}">
          <button type="button" data-preview-width="desktop">桌面预览</button>
          <button type="button" data-preview-width="mobile">移动预览</button>
        </div>
        <details><summary>在本页阅读所选版本</summary>${libraryText(selected,row,false)}</details></details>
      ${editable ? form('save', `<label>标题<input name="title" required maxlength="180" value="${safe(doc.title)}"></label>
        <label>摘要<textarea name="summary" required maxlength="1000" rows="3">${safe(doc.summary)}</textarea></label>
        <label>所属专题<select name="module" required>${[
          ['classical','古典哲学'],['idealism','理性与德国古典'],
          ['existentialism','存在主义与现象学'],['psychoanalysis','精神分析'],
          ['poststructural','后结构与批判理论'],['eastern','东方哲学'],
        ].map(([value,label])=>`<option value="${value}"${value===(doc.module || doc.acquisition?.quality?.selectedModule || (row.topic==='精神分析' ? 'psychoanalysis':'classical'))?' selected':''}>${label}</option>`).join('')}</select></label>
        <label>阅读版式<select name="template" required>${[
          ['essay','思想随笔'],['paper','学术论文'],['classic','原典文献'],['visual','图文阅读'],
        ].map(([value,label])=>`<option value="${value}"${value===(doc.template || 'essay')?' selected':''}>${label}</option>`).join('')}</select></label>
        <p>建议分类仅供参考；最终专题和版式以站长保存并审核发布的版本为准。</p>
        ${acquisition?.fidelity?.requiresReview ? '<label><input type="checkbox" name="completeReviewed" required>我已逐项检查图表、公式、脚注、参考文献的完整性、译文和各媒体单独授权</label>' : ''}
        <label>正文<textarea name="body" required maxlength="100000" rows="16">${safe(doc.body)}</textarea></label>`) : ''}
      <div class="library-actions">
      ${row.state === 'active' && ['pending','approved'].includes(row.stage) &&
        doc.curated === true && doc.collectionVersion === 2 &&
        (!acquisition?.quality || acquisition.quality.version !== qualityPolicyVersion) &&
        curationConfigured(env) ? form('recheck', '', '确认使用 AI 重新核验原始摘要及全文？这不会自动发布文章。') : ''}
      ${row.state==='active' && reviewable && acquisition?.originalAI?.version===1 && acquisition.translation==='edited' && acquisition.audienceReview?.translationChecked!==true && env.AI_V2_FREE_VERIFIED==='true' ? form('recheck','','重新核验编辑后的原典译文？不会自动发布。') : ''}
      ${row.state === 'active' && ['rejected','withdrawn','archived'].includes(row.stage) && !legacy
        ? form('reopen', '', '重新打开草稿进行审核？') : ''}
      ${row.state === 'active' && row.stage === 'pending' && acquisition?.translation === 'manual' && !['Project Gutenberg','Standard Ebooks'].includes(acquisition.provider) &&
        curationConfigured(env) ? form('translate') : ''}
      ${editable && row.stage === 'pending' && doc.summary && (!acquisition || acquisition.translation !== 'manual') ? form('approve', `<label><input type="checkbox" name="confirmed" required>
      我已逐项核对正文、译本、出处、署名、改写及站内转载权限</label>`) : ''}
      ${reviewable ? form('reject', '', '拒绝此采集版本？') : ''}
      ${!legacy && row.stage === 'approved' && row.state === 'active' ? form('publish', '', '正式发布到当前环境的站内馆藏？') : ''}
      ${row.live && row.state !== 'revoked' && parse(row.live).collectionVersion === 2
        ? form(row.featured ? 'unfeature' : 'feature') + `<a href="/reading/${row.id}">打开公开阅读页</a>` : ''}
      ${row.live ? form('withdraw', '', '从当前环境撤回该资料？') : ''}
      </div>
      <h2>版本历史</h2><p>展示最近 30 个版次。已保留公开快照的发布、批准或恢复记录可申请恢复。</p><ul>${versions.map(version => `<li><a href="?version=${version.revision}">预览第 ${version.revision} 版</a> · ${monitorEsc(version.action)} · <time datetime="${new Date(version.changed * 1000).toISOString()}">${new Date(version.changed * 1000).toISOString().slice(0,10)}</time>
        ${!legacy && row.state === 'active' && version.publicSnapshot && ['publish','restore','approve'].includes(version.action) ? form('restore', `<input type="hidden" name="version" value="${version.revision}">`, '恢复此版并替换同来源的当前公开版本？') : ''}</li>`).join('')}</ul>`);
  }
  if (studio) {
    const offset = name => Math.max(0, Math.min(200000, Number.parseInt(url.searchParams.get(name), 10) || 0));
    const sourcesOffset = offset('sources');
    const sourceQuery = (url.searchParams.get('sourceq') || '').trim().slice(0,100);
    const sourceState = ['active','paused','revoked'].includes(url.searchParams.get('sourceState')) ? url.searchParams.get('sourceState') : '';
    const option = (value,label,selected) => `<option value="${value}"${value === selected ? ' selected' : ''}>${label}</option>`;
    const pager = (name, current, more) => {
      const href = value => {
        const params = new URLSearchParams(url.searchParams);
        params.set(name, String(value));
        return escapeHTML('/studio/library?' + params + '#admin-' + name);
      };
      return `<nav aria-label="${name === 'sources' ? '来源翻页' : '审核列表翻页'}">
        ${current ? `<a href="${href(current - 50)}">上一页</a>` : ''}
        ${more ? `<a href="${href(current + 50)}">下一页</a>` : ''}</nav>`;
    };
    const requestedPanel = url.searchParams.get('consolePanel');
    const lazyPanels = ['admin-library-overview','admin-ai','admin-publication','admin-items','admin-acquisition','admin-sources'];
    if (requestedPanel !== null && !lazyPanels.includes(requestedPanel)) fail(400,'无效的管理模块。');
    const wanted = id => requestedPanel === id;
    const [curation, discovery, sources, items, qualityCounts, auto, ops, coverage] = await Promise.all([
      wanted('admin-acquisition') ? curationPanel(db, env) : '',
      wanted('admin-acquisition') ? discoveryPanel(db) : '',
      wanted('admin-sources') ? db.all(`SELECT * FROM library_sources WHERE (?='' OR instr(lower(label),lower(?))>0 OR instr(lower(author),lower(?))>0 OR instr(lower(url),lower(?))>0) AND (?='' OR state=?) ORDER BY label,id LIMIT 51 OFFSET ?`, sourceQuery,sourceQuery,sourceQuery,sourceQuery,sourceState,sourceState,sourcesOffset) : [],
      wanted('admin-items') ? adminContentRows(db,adminContentFilters(url.searchParams)).catch(error=>{
        console.error('Admin content query failed');
        return null;
      }) : null,
      wanted('admin-library-overview') ? db.first(`SELECT COUNT(*) total,
        SUM(CASE WHEN i.stage='pending' THEN 1 ELSE 0 END) pending,
        SUM(CASE WHEN json_extract(i.draft,'$.curated')=1 AND
          COALESCE(json_extract(i.draft,'$.collectionVersion'),0)<>2 THEN 1 ELSE 0 END) legacy,
        SUM(CASE WHEN json_extract(i.draft,'$.curated')=1 AND
          json_extract(i.draft,'$.collectionVersion')=2 AND
          COALESCE(json_extract(i.draft,'$.acquisition.quality.version'),0)<>4 THEN 1 ELSE 0 END) unverified,
        SUM(CASE WHEN i.live IS NOT NULL AND i.stage='published' AND s.state<>'revoked'
          AND ${libraryPublicCapture} THEN 1 ELSE 0 END) eligible
        FROM library_items i JOIN library_sources s ON s.id=i.source`) : {},
      wanted('admin-publication') ? autoPanel(db,url.searchParams.get('reviewReason')||'',url.searchParams.get('reviews')||0) : '',
      wanted('admin-ai') && typeof opsPanel==='function'?opsPanel(db,env).catch(()=>'<h2>AI 运营中心</h2><p>数据暂不可用，请检查迁移与数据库连接。</p>'):Promise.resolve('<p>AI 运营暂不可用。</p>'),
      wanted('admin-library-overview') ? libraryCoverageInventory(db).then(libraryCoveragePanel).catch(error => {
        console.error('Library coverage unavailable');
        return '<h2>栏目馆藏覆盖率</h2><p>统计暂时不可用。</p>';
      }) : '',
    ]);
    const n = value => Number(value || 0);
    const overview = `<section aria-labelledby="library-quality-overview"><h2 id="library-quality-overview">内容审核与公开状态</h2>
      <div class="admin-stats"><a class="admin-stat" href="/studio/library#admin-items"><span>馆藏记录</span><strong>${n(qualityCounts.total)}</strong></a><a class="admin-stat" href="/studio/library?stage=pending#admin-items"><span>待审核</span><strong>${n(qualityCounts.pending)}</strong></a><a class="admin-stat" href="/studio/library?stage=legacy#admin-items"><span>旧版隔离</span><strong>${n(qualityCounts.legacy)}</strong></a><a class="admin-stat" href="/studio/library?stage=unverified#admin-items"><span>缺少相关性证据</span><strong>${n(qualityCounts.unverified)}</strong></a><a class="admin-stat" href="/studio/library?stage=eligible#admin-items"><span>符合公开准入</span><strong>${n(qualityCounts.eligible)}</strong></a></div>
      <p>旧版错误记录保留供溯源，不进入首页、专题、检索或公开阅读。审核通过即在统一阅读器公开，撤回立即下架。</p></section>`;
    const dashboardHTML = `<div class="admin-shell"><div class="admin-heading"><div><p class="admin-kicker">ALETHEIA / LIBRARY</p><h1>资源管理台</h1><p>自动出版、文献采集、内容检查及授权管理。</p></div><a class="admin-button" href="/studio/salon/">思想会客厅管理</a><a class="admin-button" href="/studio">返回站长工作台</a></div><div class="admin-grid"><nav class="admin-nav" aria-label="管理导航"><a href="#admin-monitor" data-admin-tab="admin-monitor"><span>AI 自动出版</span><small>实时队列、模型与成本</small></a><a href="#admin-overview" data-admin-tab="admin-overview"><span>总览</span><small>馆藏状态</small></a><a href="#admin-ai" data-admin-tab="admin-ai"><span>运行设置</span><small>配额、模型与旧馆藏</small></a><a href="#admin-publication" data-admin-tab="admin-publication"><span>自动出版</span><small>抽检与隔离</small></a><a href="#admin-items" data-admin-tab="admin-items"><span>内容管理</span><small>待审与近期版本</small></a><a href="#admin-acquisition" data-admin-tab="admin-acquisition"><span>采集中心</span><small>自动采集与原典</small></a><a href="#admin-sources" data-admin-tab="admin-sources"><span>来源管理</span><small>授权与采集记录</small></a></nav><div class="admin-panels">${monitorShell(url.searchParams)}<section id="admin-overview" class="admin-panel">${coverage}${overview}<div class="admin-shortcuts"><a class="admin-button" href="#admin-publication" data-admin-tab="admin-publication">查看抽检与隔离</a><a class="admin-button" href="#admin-items" data-admin-tab="admin-items">查看馆藏内容</a><a class="admin-button" href="#admin-acquisition" data-admin-tab="admin-acquisition">打开采集中心</a><a class="admin-button" href="#admin-sources" data-admin-tab="admin-sources">管理授权来源</a></div></section><section id="admin-ai" class="admin-panel"><p>${legacyScope(env)==='preview'?'预览':'正式'} · 设置页快照 ${monitorDate(time())}（北京时间） · <a href="#admin-monitor" data-admin-tab="admin-monitor">实时队列、模型和预算</a></p>${wanted('admin-ai')?deepSeekFundingPanel():''}${ops}${wanted('admin-ai') && typeof legacyPanel==='function'?await legacyPanel(db,env):''}</section><section id="admin-publication" class="admin-panel">${auto}</section><section id="admin-acquisition" class="admin-panel"><h2>采集中心</h2>${curation}${discovery}${wanted('admin-acquisition')?await originalPanel():''}</section><section id="admin-sources" class="admin-panel"><h2>来源管理</h2><details><summary>＋ 登记已核验授权的来源</summary>
      <p>每条登记对应一份作品或章节。自动采集使用可直接访问的 UTF-8 纯文本地址。请核对原著及具体译本的授权范围。</p>
      <form data-action="source">
      <label>作品或章节<input name="label" maxlength="180" required></label>
      <label>作者、译者及署名<input name="author" maxlength="150" required></label>
      <label>版本及语言<input name="edition" maxlength="250" required></label>
      <label>主题<select name="topic">${libraryTopics.map(topic => `<option>${topic}</option>`).join('')}</select></label>
      <label>正文直达地址<input name="url" type="url" maxlength="1500" required></label>
      <label>公开授权依据<input name="evidence" type="url" maxlength="1500" required></label>
      <label>授权类型、地域范围及署名要求<textarea name="rights" required minlength="10" maxlength="1000" rows="4"></textarea></label>
      <label><input type="checkbox" name="confirmed" required>已核实自动采集及向本站读者转载的授权</label>
      <button type="submit">登记来源</button></form></details>
      <h2>来源与采集结果</h2><form class="admin-filter" method="get" action="/studio/library#admin-sources"><label>搜索全部来源<input type="search" name="sourceq" value="${safe(sourceQuery)}" placeholder="作品、作者或网址"></label><label>状态<select name="sourceState">${[['','全部状态'],['active','启用'],['paused','暂停'],['revoked','撤销']].map(([value,label])=>option(value,label,sourceState)).join('')}</select></label><button type="submit">筛选</button><a href="/studio/library#admin-sources">清除</a></form><ul class="admin-records">${sources.slice(0,50).map(item => `<li><details><summary>${safe(item.label)} · ${libraryStatus[item.state]}</summary>
      ${libraryProvenance(item)}<p>${item.checked ? new Date(item.checked * 1000).toISOString() : ''} ${safe(item.result || '尚未采集')}</p>
      <div class="library-actions">
      ${item.state === 'active' ? (['Europe PMC 自动策展','MDPI 自动策展','Frontiers in Psychology 自动策展','Frontiers in Psychiatry 自动策展','Frontiers in Sociology 自动策展','PLOS One 自动策展','PLOS Mental Health 自动策展','Political Philosophy 自动策展','Genealogy+Critique 自动策展','Open Library of Humanities 自动策展','Open Screens 自动策展','Free & Equal 自动策展','Zygon 自动策展','ASIANetwork Exchange 自动策展'].includes(item.result) ? '' : libraryForm('collect', item.id)) + libraryForm('pause', item.id) : ''}
      ${item.state === 'paused' ? libraryForm('resume', item.id) : ''}
      ${item.state !== 'revoked' ? libraryForm('revoke', item.id, null, '', '永久撤销此登记的授权，并下架所有相关正文？') : ''}
      </div></details></li>`).join('') || '<li>暂无已登记来源</li>'}</ul>${pager('sources', sourcesOffset, sources.length > 50)}</section>${adminContentPanel(url.searchParams,items,env)}</div></div></div>`;
    const markers = ['admin-monitor','admin-overview','admin-ai','admin-publication','admin-acquisition','admin-sources','admin-items'];
    const locate = id => dashboardHTML.indexOf('<section id="'+id+'" class="admin-panel');
    const chunks = markers.map((id,index)=>dashboardHTML.slice(locate(id),index+1<markers.length?locate(markers[index+1]):-'</div></div></div>'.length));
    if (markers.some(id=>locate(id)<0)) throw Error('Missing console panel');
    if (requestedPanel) {
      const id = requestedPanel==='admin-library-overview'?'admin-overview':requestedPanel;
      const html = chunks[markers.indexOf(id)].replace('id="admin-overview"','id="admin-library-overview"');
      return send(json({panel:requestedPanel,html}),{privatePage:true});
    }
    const placeholders = chunks.map((chunk,index)=>index===0?chunk:'<section id="'+markers[index]+'" class="admin-panel" data-console-lazy hidden><p role="status">打开模块后加载数据。</p></section>');
    return render('资源管理台',dashboardHTML.slice(0,locate(markers[0]))+placeholders.join('')+'</div></div></div>');
  }
  const query = (url.searchParams.get('q') ?? '').trim().slice(0,100).toLowerCase();
  const topic = url.searchParams.get('topic') ?? '';
  const page = Math.max(1, Math.min(10000, Number.parseInt(url.searchParams.get('page'), 10) || 1));
  const rows = await db.all(`SELECT i.id,json_extract(i.live,'$.title') AS title,
    json_extract(i.live,'$.summary') AS summary,s.author,s.topic,s.url,s.evidence,s.rights,i.live AS publicationSnapshot
    FROM library_items i JOIN library_sources s ON s.id=i.source
    WHERE i.live IS NOT NULL AND i.stage='published' AND s.state<>'revoked' AND ${libraryPublicCapture} AND NOT ${libraryCollected}
      AND length(COALESCE(json_extract(i.live,'$.body'),''))>=100 AND (?='' OR s.topic=?)
    AND instr(lower(json_extract(i.live,'$.title') || ' ' || json_extract(i.live,'$.summary') || ' ' || s.author || ' ' || s.topic),?)>0
    ORDER BY i.changed DESC,i.id LIMIT 21 OFFSET ?`, topic, topic, query, (page - 1) * 20);
  const link = number => '/library/collection?' + new URLSearchParams({ q: query, topic, page: number });
  return render('站内馆藏', `<form class="library-catalog-search" method="get" action="/library/collection">
    <label>搜索标题、作者、摘要与主题<input name="q" type="search" maxlength="100" value="${safe(query)}"></label>
    <label>主题<select name="topic"><option value="">全部</option>${libraryTopics.map(t => `<option${t === topic ? ' selected' : ''}>${t}</option>`).join('')}</select></label>
    <button type="submit">搜索</button><a href="/library/collection">清除</a></form>
    <p class="library-page-number">第 ${page} 页</p><ul class="library-results">${rows.filter(libraryApproved).slice(0,20).map(row => `<li><h2><a href="/library/collection/${row.id}">${safe(row.title)}</a></h2>
      <p>${safe(row.author)} · ${safe(row.topic)}</p><p>${safe(row.summary)}</p></li>`).join('') || '<li>当前没有匹配的馆藏。</li>'}</ul>
    <nav class="library-pagination" aria-label="翻页">${page > 1 ? `<a href="${safe(link(page-1))}">上一页</a>` : ''}
      ${rows.length > 20 ? `<a href="${safe(link(page+1))}">下一页</a>` : ''}</nav>`);
}

