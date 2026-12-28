/* ALETHEIA V4.2.1: public-domain originals; protected owner import only.
 * Catalog entries are not a grant of worldwide rights. No scheduled job imports
 * or publishes content. ISBN/DOI metadata alone can never grant text rights.
 */
const originalCatalogSeeds = Object.freeze([
  { id: 66048, label: '《梦的解析》· 英语早期译本', author: 'Freud', topic: '精神分析' },
  { id: 40739, label: '《梦的解析》· 德语原著', author: 'Freud', topic: '精神分析' },
  { id: 15489, label: '《梦的心理学》', author: 'Freud', topic: '精神分析' },
  { id: 67332, label: '《日常生活的精神病理学》', author: 'Freud', topic: '精神分析' },
  { id: 75333, label: '《论梦》', author: 'Freud', topic: '精神分析' },
  { id: 75810, label: '《精神分析引论》', author: 'Freud', topic: '精神分析' },
  { id: 1497, label: '《理想国》', author: 'Plato', topic: '哲学' },
  { id: 4363, label: '《善恶的彼岸》', author: 'Nietzsche', topic: '哲学' },
]);
const originalSeedsById = new Map(originalCatalogSeeds.map(s => [s.id,s]));
const originalCatalogPolicy = 'https://www.gutenberg.org/policy/license';
function originalBookMetadata(raw) {
  if (!raw || !Number.isInteger(raw.id) || !originalSeedsById.has(raw.id) || raw.copyright !== false ||
      !Array.isArray(raw.languages) || !raw.languages.some(x => ['en','de'].includes(x)) ||
      !Array.isArray(raw.authors)) return null;
  const seed = originalSeedsById.get(raw.id);
  const authors = raw.authors.map(x => String(x?.name || '')).filter(Boolean);
  if (!authors.some(x => x.toLowerCase().includes(seed.author.toLowerCase()))) return null;
  const title = cleanLibraryText(String(raw.title || '')).slice(0,180);
  if (title.length < 4) return null;
  const urls = Object.entries(raw.formats || {}).filter(([type]) => type.toLowerCase().startsWith('text/plain'));
  const url = urls.map(([,href]) => originalTextURL(href,raw.id)).find(Boolean);
  if (!url) return null;
  return { id: raw.id, title, author: authors.slice(0,3).join('; ').slice(0,150),
    language: raw.languages.find(x=>['en','de'].includes(x)), topic: seed.topic,
    catalogURL: 'https://www.gutenberg.org/ebooks/'+raw.id, textURL: url,
    rights: 'US public-domain catalog entry; worldwide redistribution and translation rights require independent owner verification',
    evidenceURL: originalCatalogPolicy };
}
function originalTextURL(value,id) {
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || !['www.gutenberg.org','gutenberg.org'].includes(url.hostname) ||
      url.username || url.password || url.port || url.search || url.hash ||
      !(/^\/cache\/epub\/\d+\/pg\d+\.txt$/i.test(url.pathname) ||
        /^\/files\/\d+\/\d+(?:-0)?\.txt$/i.test(url.pathname) ||
        /^\/ebooks\/\d+\.txt\.utf-8$/i.test(url.pathname))) return null;
  const parts = url.pathname.match(/\d+/g) || [];
  // A legacy `-0.txt` quality suffix is not a second book identifier.
  if (parts.length < 1 || parts[0] !== String(id) || (parts.length > 1 && parts[1] !== String(id))) return null;
  return url.href;
}
async function originalFetchBook(id) {
  if (!Number.isInteger(id) || !originalSeedsById.has(id)) throw new Error('作品不在已核查来源名单');
  const url=new URL('https://gutendex.com/books/'+id);
  const payload=JSON.parse(await curationDownload(url,240000));
  const book=originalBookMetadata(payload);
  if (!book || book.id !== id) throw new Error('元数据、作者、许可或纯文本格式验证失败');
  return book;
}
function originalExtract(raw) {
  const normalized=cleanLibraryText(raw.replace(/^\uFEFF/,''));
  const start=/\*\*\*\s*START OF (?:THE|THIS) PROJECT GUTENBERG EBOOK[^\n]*\*\*\*/i.exec(normalized);
  const end=/\*\*\*\s*END OF (?:THE|THIS) PROJECT GUTENBERG EBOOK[^\n]*\*\*\*/i.exec(normalized);
  if (!start || !end || end.index <= start.index+start[0].length) throw new Error('无法识别完整正文边界，拒绝截取不明文本');
  const body=normalized.slice(start.index+start[0].length,end.index).trim();
  if (body.length<1500) throw new Error('提取正文过短');
  return body;
}
// The official title in both Gutenberg boundary markers is a metadata check,
// not a signature. Only comparing independent official full text verifies bytes.
function originalManualIdentity(raw, book) {
  const norm = v => String(v).normalize('NFKD').toLowerCase().replace(/\p{M}/gu,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim();
  const marks = [...raw.matchAll(/\*\*\*\s*(?:START|END) OF (?:THE|THIS) PROJECT GUTENBERG EBOOK\s+([^\n]*?)\s*\*\*\*/gi)];
  const expected = norm(book.title);
  return marks.length === 2 && marks.every(mark => norm(mark[1]) === expected || norm(mark[1]) === String(book.id));
}
async function originalOfficialText(book) {
  const robots = await libraryDownload(new URL('https://www.gutenberg.org/robots.txt'),200000);
  if (robots.status !== 200 || !libraryRobotsAllows(robots.text,new URL(book.textURL))) {
    fail(409,'来源 robots.txt 未明确允许自动抓取；可手动导入私密原文，待官方全文独立校验后再出版。');
  }
  const result=await libraryDownload(new URL(book.textURL),3000000);
  if(result.status!==200)fail(409,'原著下载失败：HTTP '+result.status);
  return result.text;
}
function originalSplit(text,bytes=50000) {
  // Preserve source text exactly apart from normalizing newlines and Gutenberg
  // wrapper. No paragraphs or source marks may be silently dropped.
  const blocks=[];
  let begin=0;
  while(begin<text.length) {
    if(text.length-begin<=bytes) { blocks.push(text.slice(begin));break; }
    let end=text.lastIndexOf('\n\n',begin+bytes);
    if(end<=begin+bytes/2)end=text.lastIndexOf('\n',begin+bytes);
    if(end<=begin+bytes/2)end=begin+bytes;
    else end+=text.slice(end,end+2)==='\n\n'?2:1;
    if (end < text.length && /[\uD800-\uDBFF]/.test(text[end-1])) end--;
    blocks.push(text.slice(begin,end));begin=end;
  }
  if (blocks.length > 1 && blocks.at(-1).trim().length < 700) blocks[blocks.length-2] += blocks.pop();
  if(blocks.join('')!==text)throw new Error('原文分卷完整性校验失败');
  if(blocks.length>60)throw new Error('原著超出当前数据库单次导入上限，请使用分章方式');
  return blocks;
}
async function originalImport(db, data) {
  if(data.provider==='standard-ebooks')return originalImportStandard(db,data);
  const id=Number(data.id);
  if (!Number.isInteger(id) || !originalSeedsById.has(id) ||
      data.confirmed !== true || data.territory !== 'worldwide' || ![true,'on'].includes(data.translationRights)) {
    fail(400,'仅在核实原版、译者和全球发行地域权利后，才可将公版原文导入出版审核。');
  }
  const book=await originalFetchBook(id);
  const manualText = typeof data.manualText === 'string' && data.manualText.trim() ? data.manualText : null;
  let rawText, sourceVerification='official-match';
  if (manualText) {
    if (new TextEncoder().encode(manualText).length > 3000000) fail(413, '手工提供的原著文本超过 3 MB UTF-8 上限。');
    if (!originalManualIdentity(manualText,book)) fail(409,'手工原文 START/END 书名或编号与官方目录不一致。');
    rawText=manualText;
    let official;
    try { official=await originalOfficialText(book); }
    catch { sourceVerification='manual-unverified'; }
    if (official !== undefined && await digest(originalExtract(official)) !== await digest(originalExtract(manualText)))
      fail(409,'手工原文与官方完整正文 SHA-256 不一致，拒绝导入。');
  } else rawText=await originalOfficialText(book);
  const original=originalExtract(rawText);
  const parts=originalSplit(original);
  const checksum=await digest(original);
  const now=time();
  const prefix=`gutenberg-${id}`;
  const sourcePrefix=book.catalogURL+'#aletheia-part-';
  const existing=await db.all(`SELECT s.id,s.edition,s.state,i.id AS item,i.draft,i.revision,i.stage
    FROM library_sources s LEFT JOIN library_items i ON i.source=s.id
    WHERE substr(s.url,1,?)=?`,sourcePrefix.length,sourcePrefix);
  if (existing.some(row=>row.state!=='active'||!String(row.edition).includes('SHA256 '+checksum+' ·')))
    fail(409,'该原典已有不同版本或授权已停用；请先核对馆藏版本，未覆盖原有数据。');
  // Idempotent archive: one unchanged edition always maps to the same fingerprint.
  // Never auto publish; editing and scholarly review remain required for every part.
  const statements=[];
  for (let i=0;i<parts.length;i++) {
    const idHash=(await digest(prefix+':'+checksum+':'+String(i))).slice(0,32);
    const sourceHash=(await digest(prefix+':part:'+String(i))).slice(0,32);
    const sourceUrl=book.catalogURL+'#aletheia-part-'+String(i+1);
    const body=parts[i];
    const doc={title:book.title+` · 原文分卷 ${i+1}/${parts.length}`,summary:'',body:'',template:'classic',
      module:book.topic==='精神分析'?'psychoanalysis':'classical',
      acquisition:{provider:'Project Gutenberg',license_mode:'full_text',genre:'classic',catalogURL:book.catalogURL,xmlURL:book.catalogURL,textURL:book.textURL,
        original:{title:book.title,abstract:'',body,language:book.language,part:i+1,parts:parts.length,wholeBookSHA256:checksum},
        license:book.rights,licenseText:`版权核对记录：站长确认原著与具体译者/版本的全球转载及翻译权利；原文来源 ${book.catalogURL}；有关 Gutenberg 品牌的发行条款 ${originalCatalogPolicy}`,
        translation:'manual',rightsVerified:true,rightsTerritory:'worldwide',sourceVerification,sourceSHA256:await digest(body),
        fidelity:{requiresReview:false,reviewedByOwner:false}}};
    statements.push(db.stmt(`INSERT INTO library_sources(id,url,evidence,rights,label,author,edition,topic,state,checked,result)
      SELECT ?,?,?,?,?,?,?,?,'active',?,'Gutenberg 公版原文，经站长核对地域授权后导入'
      WHERE NOT EXISTS (SELECT 1 FROM library_sources WHERE substr(url,1,?)=? AND (state<>'active' OR instr(edition,?)=0))
      ON CONFLICT(url) DO NOTHING`,sourceHash,sourceUrl,originalCatalogPolicy,
      `来源页 ${book.catalogURL} · 站长已确认全球版权与译者版本 · 保留来源署名与条款`,doc.title,
      book.author,`${book.language} · SHA256 ${checksum} · 原文分卷 ${i+1}/${parts.length}`,book.topic,now,sourcePrefix.length,sourcePrefix,'SHA256 '+checksum+' ·'));
    statements.push(db.stmt(`INSERT INTO library_items(id,source,fingerprint,draft,changed)
      SELECT ?,s.id,?,?,? FROM library_sources s WHERE s.url=? AND s.state='active' AND instr(s.edition,?)>0
      AND NOT EXISTS (SELECT 1 FROM library_items i WHERE i.source=s.id)
      ON CONFLICT DO NOTHING`,idHash,await digest(body),json(doc),now,sourceUrl,'SHA256 '+checksum+' ·'));
  }
  // A repeat official import verifies the existing private drafts without
  // replacing their translations, metadata or revision history.
  if (sourceVerification==='official-match') for (const row of existing) {
    if (!row.item || !['pending','approved'].includes(row.stage)) continue;
    const doc=JSON.parse(row.draft), acq=doc.acquisition;
    const part=acq?.original?.part;
    if (acq?.provider!=='Project Gutenberg'||acq.original.wholeBookSHA256!==checksum||
        !Number.isInteger(part)||part<1||part>parts.length||acq.original.body!==parts[part-1])
      fail(409,'既有原文分卷与独立核验结果不一致，未修改任何记录。');
    if (acq.sourceVerification!=='official-match') {
      acq.sourceVerification='official-match';
      statements.push(db.stmt(`UPDATE library_items SET draft=?,revision=revision+1,action='verify-original',changed=?
        WHERE id=? AND revision=? AND stage IN ('pending','approved') AND live IS NULL
        AND EXISTS(SELECT 1 FROM library_sources WHERE id=source AND state='active')`,json(doc),now,row.item,row.revision));
    }
  }
  await db.batch(statements);
  const saved=await db.all(`SELECT s.url,i.draft FROM library_sources s JOIN library_items i ON i.source=s.id
    WHERE substr(s.url,1,?)=? AND s.state='active'`,sourcePrefix.length,sourcePrefix);
  if(saved.length!==parts.length||saved.some(row=>JSON.parse(row.draft).acquisition?.original?.wholeBookSHA256!==checksum))
    fail(409,'导入遇到并发版本冲突，请刷新核对馆藏；未覆盖旧稿。');
  return { result:`已保存完整原文 ${parts.length} 卷（${original.length} 字符），SHA-256 ${checksum.slice(0,16)}…。仍为待审，未公开；${sourceVerification==='official-match'?'官方全文独立校验一致。':'手工原文尚未通过独立校验，不能出版；官方允许抓取后重新导入同一版本即可核验。'} 每卷需补充中文全文、核对译本后再批准。` };
}
async function originalPanel() {
  return `<section><h2>哲学与精神分析公版原典（独立核对版权后导入）</h2>
    <p>Project Gutenberg 标注的“美国公有领域”不自动等于全球可转载。请逐一核实具体版本、译者、所在地和本网站覆盖地域。导入只进入待审核草稿，不会自动发布。原文按连续分卷保存，保留来源、校验和与版本记录。手工粘贴限 3 MB UTF-8；官方全文未独立核验时保持隔离，可在官方允许抓取后重试同版本导入以核验，不覆盖译稿。</p>
    <ul>${originalCatalogSeeds.map(seed=>`<li><a target="_blank" rel="noopener noreferrer" href="https://www.gutenberg.org/ebooks/${seed.id}">${seed.label}</a> · Gutenberg #${seed.id} · ${seed.author} · ${seed.topic}
      <form data-action="archive-import"><input type="hidden" name="id" value="${seed.id}">
      <input type="hidden" name="territory" value="worldwide">
      <label><input type="checkbox" name="confirmed" required>已核对原著、译者与版本在本站全球提供全文的权利</label>
      <label><input type="checkbox" name="translationRights" required>已核对转载、翻译、署名和 Gutenberg 授权条款</label>
      <details><summary>如自动抓取被 robots.txt 拦截，可手动粘贴 Gutenberg 纯文本（含 START/END 标记）</summary>
      <textarea name="manualText" rows="4" placeholder="可选：粘贴从官方页面下载的完整 UTF-8 纯文本"></textarea></details>
      <button type="submit">导入完整原文到待审稿</button></form></li>`).join('')}</ul><h3>Standard Ebooks · 沉思录</h3><form data-action="archive-import"><input type="hidden" name="provider" value="standard-ebooks"><input type="hidden" name="territory" value="worldwide"><label>卷号<select name="id">${Array.from({length:12},(_,i)=>`<option value="${i+1}">第 ${i+1} 卷</option>`).join('')}</select></label><label><input type="checkbox" name="confirmed" required>已核对 Marcus Aurelius 原著及 George Long 译本具体版本</label><label><input type="checkbox" name="translationRights" required>已确认全球转载及翻译权利</label><button type="submit">核验并导入原典卷及脚注</button></form></section>`;
}

// Round-robin catalog acquisition uses the same bounded transport and verified
// seed list. Catalog records are never a grant of publication permission.
async function rrOriginalCatalog(now,remainingMs){
 const seed=originalCatalogSeeds[Math.floor(now/86400000)%originalCatalogSeeds.length];
 const raw=JSON.parse(await rrDownload(new URL('https://gutendex.com/books/'+seed.id),remainingMs));
 const book=originalBookMetadata(raw);
 if(!book||book.id!==seed.id)throw Error('原典目录身份核验失败');
 return [{...v434GutenbergRecord(book),license_mode:'full_text',license_verified:false,genre:'classic-candidate'}];
}


// Verified classic editions: fixed upstream files, no arbitrary URL fetching.
const classicSE=Object.freeze({
 repo:'marcus-aurelius_meditations_george-long',
 commit:'35f00fda240d7f06102e8f0617df99d11d69f4f2',
 catalogURL:'https://standardebooks.org/ebooks/marcus-aurelius/meditations/george-long',
 title:'Meditations',author:'Marcus Aurelius',translator:'George Long',books:12
});
function classicSEURL(path){
 if(!/^(?:LICENSE\.md|src\/epub\/content\.opf|src\/epub\/text\/(?:book-(?:[1-9]|1[0-2])|endnotes)\.xhtml)$/.test(path))throw Error('原典路径不在名单');
 return new URL('https://raw.githubusercontent.com/standardebooks/'+classicSE.repo+'/'+classicSE.commit+'/'+path);
}
function classicXML(xml,handlers){
 if(typeof xml!=='string'||new TextEncoder().encode(xml).length>256000||/<!DOCTYPE|<!ENTITY/i.test(xml))throw Error('原典 XML 不安全或超限');
 const parser=new curationXML.SaxesParser({xmlns:false});let depth=0;
 parser.on('error',e=>{throw e;});
 parser.on('opentag',t=>{if(++depth>64)throw Error('原典 XML 深度异常');handlers.open?.(t,depth);});
 parser.on('text',t=>handlers.text?.(t));parser.on('cdata',t=>handlers.text?.(t));
 parser.on('closetag',t=>{handlers.close?.(t,depth);depth--;});
 parser.write(xml).close();
}
function classicSEManifest(xml,book){
 if(!Number.isInteger(book)||book<1||book>classicSE.books)throw Error('原典卷号无效');
 const vals={},items=new Map(),spine=[];let field=null,depth=0;
 classicXML(xml,{open(t,d){
  if(['dc:identifier','dc:title','dc:creator','dc:contributor','dc:rights'].includes(t.name)){field=t.name;depth=d;vals[field]??=[];vals[field].push('');}
  if(t.name==='item')items.set(t.attributes.id,t.attributes.href);
  if(t.name==='itemref')spine.push(t.attributes.idref);
 },text(s){if(field)vals[field][vals[field].length-1]+=s;},close(t,d){if(field&&d===depth)field=null;}});
 if(!vals['dc:identifier']?.includes(classicSE.catalogURL)||!vals['dc:title']?.includes(classicSE.title)||!vals['dc:creator']?.includes(classicSE.author)||!vals['dc:contributor']?.includes(classicSE.translator)||!vals['dc:rights']?.some(x=>x.includes('https://creativecommons.org/publicdomain/zero/1.0/')))throw Error('原典版本身份或许可记录不一致');
 const id='book-'+book+'.xhtml';
 if(items.get(id)!=='text/'+id||!spine.includes(id)||items.get('endnotes.xhtml')!=='text/endnotes.xhtml'||!spine.includes('endnotes.xhtml'))throw Error('原典目录缺少完整卷或注释');
 return {chapter:'src/epub/text/'+id,notes:'src/epub/text/endnotes.xhtml',spine:spine.filter(x=>/^book-\d+\.xhtml$/.test(x))};
}
function classicSEParse(chapter,notes,book){
 const units=[],refs=new Set(),noteMap=new Map();
 let inBody=false,section=false,cap=null,skip=0;
 const clean=s=>cleanLibraryText(s.replace(/\s+/gu,' '));
 const unsupported=new Set(['img','svg','math','table','audio','video','script','iframe','object','pre','br','ol','ul','dl']);
 classicXML(chapter,{open(t,d){
  if(t.name==='body'){inBody=true;return;}
  if(!inBody)return;
  if(unsupported.has(t.name))throw Error('原典卷含尚未支持的非普通段落元素：'+t.name);
  if(t.name==='section'&&t.attributes.id==='book-'+book)section=true;
  if(t.name==='p'||/^h[1-6]$/.test(t.name)){if(cap)throw Error('原典段落嵌套异常');cap={kind:t.name==='p'?'p':'title',depth:d,text:''};}
  if(t.name==='a'&&cap&&String(t.attributes['epub:type']||'').split(/\s+/).includes('noteref')){
   const m=/^endnotes\.xhtml#(note-\d+)$/.exec(t.attributes.href||'');
   if(!m)throw Error('原典脚注链接异常');
   cap.text+='[^'+m[1]+']';refs.add(m[1]);skip=d;
  }
 },text(t){if(!inBody||skip)return;if(cap)cap.text+=t;else if(t.trim())throw Error('原典存在未归入段落的正文');},
 close(t,d){if(skip===d){skip=0;return;}if(cap?.depth===d){const text=clean(cap.text);if(!text)throw Error('原典空段落');units.push({kind:cap.kind,text});cap=null;}if(t.name==='body')inBody=false;}});
 if(!section||units.length<3||units[0].kind!=='title')throw Error('原典卷结构不完整');
 let note=null,back=0;
 classicXML(notes,{open(t,d){
  if(t.name==='li'&&/^note-\d+$/.test(t.attributes.id||'')){if(note)throw Error('注释嵌套异常');note={id:t.attributes.id,depth:d,text:''};}
  if(note&&refs.has(note.id)&&['img','svg','math','table','audio','video','script','iframe','object','pre','br'].includes(t.name))throw Error('原典注释含尚未支持的非文本元素');
  if(note&&t.name==='a'&&String(t.attributes['epub:type']||'').split(/\s+/).includes('backlink'))back=d;
  if(note&&t.name==='p')note.text+=' ';
 },text(t){if(note&&!back)note.text+=t;},close(t,d){if(back===d){back=0;return;}if(note?.depth===d){if(noteMap.has(note.id))throw Error('脚注编号重复');noteMap.set(note.id,clean(note.text));note=null;}}});
 for(const key of refs){if(!noteMap.get(key))throw Error('原典缺少脚注 '+key);units.push({kind:'p',noteKey:key,text:noteMap.get(key)});}
 return {units,paragraphs:units.filter(x=>x.kind==='p'&&!x.noteKey).length,notes:refs.size};
}
async function classicSEFetch(book){
 const license=await rrDownload(classicSEURL('LICENSE.md'),8000);
 if(!license.includes('United States public domain')||!license.includes('https://creativecommons.org/publicdomain/zero/1.0/'))throw Error('原典许可文本变化');
 const opf=await rrDownload(classicSEURL('src/epub/content.opf'),8000),manifest=classicSEManifest(opf,book);
 const chapter=await rrDownload(classicSEURL(manifest.chapter),8000),notes=await rrDownload(classicSEURL(manifest.notes),8000);
 const parsed=classicSEParse(chapter,notes,book);
 return {...parsed,manifest,chapterHash:await digest(chapter),notesHash:await digest(notes),licenseHash:await digest(license),opfHash:await digest(opf)};
}
async function originalImportStandard(db,data){
 return classicImportStandard(db,Number(data.id),data);
}
async function classicImportStandard(db,book,data=null){
 const hasRegistry=!!await db.first("SELECT name FROM sqlite_schema WHERE name='library_classic_editions'");
 const editionId='standard-ebooks:'+classicSE.repo;
 const approval=hasRegistry?await db.first("SELECT * FROM library_classic_editions WHERE id=? AND state='active' AND version_hash=? AND evidence=?",editionId,classicSE.commit,classicSEURL('LICENSE.md').href):null;
 if(!Number.isInteger(book)||book<1||book>12||(!approval&&(!data||data.confirmed!==true||data.territory!=='worldwide'||![true,'on'].includes(data.translationRights))))fail(400,'先确认具体原著及译者版本');
 const result=await classicSEFetch(book),body=curationContent(result.units).body;
 if(body.length<700||new TextEncoder().encode(body).length>128000)fail(409,'原典卷超出当前全文大小边界');
 const url=classicSE.catalogURL+'#aletheia-book-'+book,evidence=classicSEURL('LICENSE.md').href,hash=await digest(body),unitsHash=await digest(JSON.stringify(result.units)),source=(await digest('se-source:'+url)).slice(0,32),id=(await digest('se-item:'+url+':'+hash)).slice(0,32),now=time();
 const title=classicSE.title+' · Book '+book;
 const doc={title,summary:'',body:'',template:'classic',module:'classical',acquisition:{provider:'Standard Ebooks',license_mode:'full_text',genre:'classic',catalogURL:classicSE.catalogURL,xmlURL:classicSEURL(result.manifest.chapter).href,license:evidence,licenseText:'固定版本原典；站长已确认具体原著与译者版本的全球转载及翻译权利。',original:{title,abstract:'',body,units:result.units,language:'en',part:book,parts:12,editionCommit:classicSE.commit},rightsVerified:true,rightsTerritory:'worldwide',sourceVerification:'official-match',sourceSHA256:hash,unitsSHA256:unitsHash,editionEvidence:{chapterHash:result.chapterHash,notesHash:result.notesHash,licenseHash:result.licenseHash,opfHash:result.opfHash},translation:'manual',fidelity:{requiresReview:false,reviewedByOwner:false}}};
 await db.batch([db.stmt("INSERT INTO library_sources(id,url,evidence,rights,label,author,edition,topic,state,checked,result) VALUES(?,?,?,?,?,?,?,?,'active',?,'Standard Ebooks 核验原典') ON CONFLICT(url) DO NOTHING",source,url,evidence,'具体版本全球转载及翻译权利已由站长核验',title,classicSE.author+' · '+classicSE.translator,classicSE.commit+' · '+hash,'哲学',now),
 db.stmt("INSERT INTO library_items(id,source,fingerprint,draft,changed) SELECT ?,id,?,?,? FROM library_sources WHERE id=? AND url=? AND state='active' AND edition=? AND NOT EXISTS(SELECT 1 FROM library_items WHERE source=?) ON CONFLICT DO NOTHING",id,hash,JSON.stringify(doc),now,source,url,classicSE.commit+' · '+hash,source)]);
 const saved=await db.first('SELECT id FROM library_items WHERE id=? AND source=?',id,source);
 if(!saved)fail(409,'原典版本冲突，未覆盖原有草稿');
 if(hasRegistry&&data&&!approval)await db.run("INSERT INTO library_classic_editions(id,provider,version_hash,evidence,approved_at) VALUES(?,'Standard Ebooks',?,?,?) ON CONFLICT(id) DO NOTHING",editionId,classicSE.commit,evidence,now);
 return {result:'已核验并保存第 '+book+' 卷，正文 '+result.paragraphs+' 段，脚注 '+result.notes+' 条；进入翻译与质量审核队列。'};
}
// Existing verified Gutenberg volumes remain byte-identical. Identify actual
// source headings and split overly long paragraphs with contiguous offsets.
function classicChapterPlan(body){
 if(typeof body!=='string'||!body.trim()||body.length>180000)throw Error('原典分卷长度异常');
 const units=[],spans=[];const enc=new TextEncoder();
 for(const match of body.matchAll(/\S[\s\S]*?(?=\n[ \t]*\n|$)/gu)){
  const raw=match[0].trimEnd(),begin=match.index;let pos=0;
  while(pos<raw.length){
   let end=Math.min(raw.length,pos+1800);
   if(end<raw.length){const boundary=raw.lastIndexOf(' ',end);if(boundary>pos+600)end=boundary+1;if(/[\uD800-\uDBFF]/.test(raw[end-1]))end--;}
   const segment=raw.slice(pos,end),text=segment.trim();if(text){
    if(enc.encode(text).length>7000)throw Error('原典段落超过翻译限制');
    const heading=pos===0&&end===raw.length&&/^(?:BOOK|CHAPTER|PART|SECTION)\s+(?:[IVXLCDM]+|\d+|[A-Z]+)(?:[.: —-][^\n]{0,100})?$/i.test(text)&&text.length<=140;
    units.push({kind:heading?'title':'p',text});spans.push({start:begin+pos,end:begin+end});
   }
   pos=end;
  }
 }
 if(units.length<2||body.replace(/\s/gu,'')!==units.map(x=>x.text).join('').replace(/\s/gu,''))throw Error('原典分章文本覆盖不完整');
 return {units,spans,sourceLength:body.length};
}
function classicEligible(doc){
 const a=doc?.acquisition||{};
 return ['Project Gutenberg','Standard Ebooks'].includes(a.provider)&&doc.template==='classic'&&a.license_mode==='full_text'&&a.rightsVerified===true&&a.rightsTerritory==='worldwide'&&a.sourceVerification==='official-match'&&a.original?.language==='en'&&typeof a.original?.body==='string'&&a.original.body.length>=700&&/^[0-9a-f]{64}$/.test(a.sourceSHA256||'');
}
async function classicUnits(doc){
 if(!classicEligible(doc)||await digest(doc.acquisition.original.body)!==doc.acquisition.sourceSHA256)throw Error('原典版本或正文校验失败');
 const a=doc.acquisition;
 if(a.provider==='Standard Ebooks'){
  const units=a.original.units;
  if(!Array.isArray(units)||units.length<2||await digest(JSON.stringify(units))!==a.unitsSHA256||curationContent(units).body!==a.original.body||a.original.editionCommit!==classicSE.commit)throw Error('结构化原典版本校验失败');
  return units;
 }
 return classicChapterPlan(a.original.body).units;
}
async function classicQueueOne(db,env,now=Date.now()){
 if(env.AI_V2_ORIGINAL_TRANSLATE!=='true'||!v2PaidEnabled(env)||!(await db.first('SELECT enabled FROM curation_settings WHERE id=1'))?.enabled)return null;
 const row=await db.first("SELECT i.id,i.draft,i.revision,s.url FROM library_items i JOIN library_sources s ON s.id=i.source WHERE i.stage='pending' AND i.live IS NULL AND s.state='active' AND json_extract(i.draft,'$.acquisition.provider') IN ('Project Gutenberg','Standard Ebooks') AND json_extract(i.draft,'$.acquisition.sourceVerification')='official-match' AND json_extract(i.draft,'$.acquisition.rightsVerified')=1 AND json_extract(i.draft,'$.acquisition.rightsTerritory')='worldwide' AND json_extract(i.draft,'$.acquisition.original.language')='en' AND json_extract(i.draft,'$.acquisition.translation')='manual' AND COALESCE(json_extract(i.draft,'$.body'),'')='' AND NOT EXISTS(SELECT 1 FROM ai_v2_candidates c WHERE c.provider='original-verified' AND json_extract(c.payload,'$.item')=i.id AND json_extract(c.payload,'$.revision')=i.revision) ORDER BY i.changed,i.id LIMIT 1");
 if(!row)return null;
 const doc=JSON.parse(row.draft);let units;
 try{units=await classicUnits(doc);if(v2TranslationBatches([{kind:'title',text:doc.title},...units]).length>24)throw Error('原典需进一步分卷');}
 catch(e){await db.run("INSERT OR IGNORE INTO ai_v2_candidates(id,provider,title,url,payload,status,feedback_reason,changed) VALUES(?,'original-verified',?,?,?,'rejected',?,?)",'original:'+row.id+':'+row.revision,doc.title,row.url,JSON.stringify({item:row.id,revision:row.revision,license_mode:'full_text'}),String(e.message).slice(0,160),Math.floor(now/1000));return null;}
 const hash=await digest(JSON.stringify([doc.title,doc.acquisition.sourceSHA256,units])),id='original:'+row.id+':'+row.revision,stamp=Math.floor(now/1000),payload=JSON.stringify({item:row.id,revision:row.revision,license_mode:'full_text',sourceHash:hash});
 await db.batch([db.stmt("INSERT OR IGNORE INTO ai_v2_candidates(id,provider,title,url,payload,status,evidence,changed) SELECT ?,'original-verified',?,?,?,'accepted',?,? WHERE EXISTS(SELECT 1 FROM library_items i JOIN library_sources s ON s.id=i.source WHERE i.id=? AND i.revision=? AND i.stage='pending' AND i.live IS NULL AND s.state='active')",id,doc.title,row.url,payload,JSON.stringify({status:'accepted',originalEdition:true}),stamp,row.id,row.revision),
 db.stmt("INSERT OR IGNORE INTO ai_v2_translation_jobs(candidate,state,source_hash,changed) SELECT id,'queued',?,? FROM ai_v2_candidates WHERE id=? AND status='accepted'",hash,stamp,id)]);
 return id;
}
async function classicTranslateJob(db,env,job,row,save,progress){
 if(env.AI_V2_ORIGINAL_TRANSLATE!=='true')return save('deferred',progress,'原典翻译开关关闭',86400);
 if(row.status!=='accepted')return save('rejected',{},'原典任务状态异常');
 const p=JSON.parse(row.payload);
 const load=()=>db.first("SELECT i.draft,i.revision,s.url FROM library_items i JOIN library_sources s ON s.id=i.source WHERE i.id=? AND i.revision=? AND i.stage='pending' AND i.live IS NULL AND s.state='active'",p.item,p.revision);
 const original=await load();
 if(!original){
  const completed=await db.first("SELECT i.draft,i.live,i.stage,s.state FROM library_items i JOIN library_sources s ON s.id=i.source WHERE i.id=?",p.item);
  const d=completed&&JSON.parse(completed.draft);
  if(completed?.state==='active'&&d?.acquisition?.originalAI?.candidate===job.candidate&&d.acquisition.originalAI.sourceHash===job.source_hash){
   if(completed.stage==='published'&&completed.live!==null){await db.run("UPDATE ai_v2_candidates SET status='metadata' WHERE id=?",job.candidate);return save('published',{},'原典已发布',0,p.item);}
   if(!v2PublishEnabled(env)||env.AI_V2_SEMANTIC_QA!=='true')return save('ready',{},'原典发布开关关闭',3600,p.item);
   await db.run('UPDATE ai_v2_translation_jobs SET item=? WHERE candidate=? AND lease_token=?',p.item,job.candidate,job.lease_token);
   const result=await autoPublishOne(db,p.item,true,false,true);
   if(result.status==='published')await db.run("UPDATE ai_v2_candidates SET status='metadata' WHERE id=?",job.candidate);
   return save(result.status==='published'?'published':result.status==='quality'?'rejected':'ready',{},result.status,3600,p.item);
  }
  return save('rejected',{},'原典草稿已被站长修改或来源停用');
 }
 const doc=JSON.parse(original.draft);
 if(env.AI_V2_SEMANTIC_QA==='true'&&doc.acquisition?.provider==='Standard Ebooks'){
  if(!await db.first("SELECT name FROM sqlite_schema WHERE name='library_classic_editions'")||!await db.first("SELECT id FROM library_classic_editions WHERE id=? AND state='active' AND version_hash=? AND evidence=?",'standard-ebooks:'+classicSE.repo,classicSE.commit,classicSEURL('LICENSE.md').href))return save('deferred',progress,'原典版本白名单未启用',86400);
 }
 const body=await classicUnits(doc);
 if(await digest(JSON.stringify([doc.title,doc.acquisition.sourceSHA256,body]))!==job.source_hash)return save('rejected',{},'原典版本发生变化');
 const ctx=v2ReviewContext(job.candidate,job.lease_token,'translation',job.source_hash);
 const review=await v2AudienceScan(db,env,{title:doc.title,abstract:''},body,false,ctx);
 if(review.tier!=='public_academic'){
  if(review.tier==='club_adult')await curationClubDraft(db,{title:doc.title,url:original.url},review);
  return save('rejected',{},'原典需独立人工受众审核');
 }
 if(!await v2Admission(db,job.candidate))return save('deferred',progress,'今日文献准入配额已满',3600);
 const units=[{kind:'title',text:doc.title},...body],groups=v2TranslationBatches(units);
 if(groups.length>24)return save('rejected',{},'原典需进一步分卷');
 progress.direct??={};progress.polish??={};progress.failures??={};
 const phase=groups.some(g=>g.some(i=>!(i in progress.direct)))?'direct':'polish',index=groups.findIndex(g=>g.some(i=>!(i in progress[phase])));
 if(index>=0){
  const ids=groups[index],key=phase+':'+index;
  if(!await load()||!await db.first("SELECT 1 FROM ai_v2_translation_jobs WHERE candidate=? AND lease_token=? AND lease_until>?",job.candidate,job.lease_token,Math.floor(Date.now()/1000)))return save('rejected',{},'原典任务失效');
  const data={glossary:v2GlossaryFor(ids.map(i=>units[i].text).join(' ')),units:ids.map(id=>({id,kind:units[id].kind,source:units[id].text,...(phase==='polish'?{translation:progress.direct[id]}:{})}))};
  try{const result=await v2PaidJSON(db,env,'deepseek-flash',v2TranslationPrompt(phase,ids),data,4096);Object.assign(progress[phase],v2ParseTranslations(result,ids,units));delete progress.failures[key];}
  catch(error){return v46TranslationFailure(save,progress,error);}
  delete progress.retry;
  return save('queued',progress,'原典 '+phase+' '+(index+1)+'/'+groups.length);
 }
 const translated=body.map((u,i)=>({...u,text:progress.polish[i+1]})),title=progress.polish[0],qa=v46TranslationAudit(body,translated),issues=qa.errors;
 if(issues.length||!curationChinese(title,180))return save('rejected',{},'原典译文硬质检未通过：'+issues.join('；').slice(0,300));
 let semantic=null;
 if(env.AI_V2_SEMANTIC_QA==='true'){
  const verdict=await fidelityStep(db,env,job,units,[{kind:'title',text:title},...translated],progress);
  if(verdict.state!=='passed'){if(verdict.state==='queued')delete progress.retry;return save(verdict.state,progress,verdict.reason||'语义复核继续');}
  semantic=verdict.report;
 }
 const excerpt=translated.find(x=>x.kind==='p'&&!x.noteKey)?.text||'',summary='译文节选：'+excerpt.slice(0,220);
 const check=await v2AudienceScan(db,env,{title,abstract:summary},translated,review.contextual,ctx);
 if(check.tier!=='public_academic')return save('rejected',{},'原典译文受众审核未通过');
 const display=curationContent(translated,{originalText:doc.acquisition.original.body,references:[{label:'原典来源',url:doc.acquisition.catalogURL}]}),draft={...doc,...display,title,summary,template:'classic',collectionVersion:2,presentation:bindingPresentation('classic','philosophy'),acquisition:{...doc.acquisition,translation:'machine',moderation:'ordinary',audience_tier:'public_academic',audienceReview:{...review,translationChecked:true,contextual:review.contextual||check.contextual},translationQA:{...qa,v2HardPassed:true},originalAI:{version:1,candidate:job.candidate,sourceHash:job.source_hash,units:body.length,complete:true}}};
 if(semantic)draft.acquisition.translationQA.semantic=await fidelitySeal(draft,semantic);
 const result=await db.run("UPDATE library_items SET draft=?,revision=revision+1,action='original-ai-draft',changed=? WHERE id=? AND revision=? AND stage='pending' AND live IS NULL AND EXISTS(SELECT 1 FROM library_sources WHERE id=source AND state='active') AND EXISTS(SELECT 1 FROM ai_v2_translation_jobs WHERE candidate=? AND lease_token=? AND lease_until>?)",JSON.stringify(draft),time(),p.item,p.revision,job.candidate,job.lease_token,Math.floor(Date.now()/1000));
 if(!result.meta?.changes)return save('rejected',{},'原典草稿并发修改，未覆盖');
 if(!semantic){
  await db.run("UPDATE ai_v2_candidates SET status='metadata',feedback_reason='原典译文完成，等待语义审核' WHERE id=? AND status='accepted'",job.candidate);
  return save('ready',{},'原典译文完成，语义复核尚未启用',0,p.item);
 }
 await db.run("UPDATE ai_v2_translation_jobs SET item=? WHERE candidate=? AND lease_token=?",p.item,job.candidate,job.lease_token);
 if(!v2PublishEnabled(env))return save('ready',{},'原典已质检，发布开关关闭',3600,p.item);
 const outcome=await autoPublishOne(db,p.item,true,false,true);
 if(outcome.status==='published')await db.run("UPDATE ai_v2_candidates SET status='metadata',feedback_reason='原典已自动出版' WHERE id=?",job.candidate);
 return save(outcome.status==='published'?'published':outcome.status==='quality'?'rejected':'ready',{},outcome.status,3600,p.item);
}

// Owner edits invalidate previous translation-side audience evidence. Recheck
// only bounded edited volumes; long volumes remain pending for future jobs.
async function classicRecheckEdited(db,env,doc){
 if(!classicEligible(doc)||doc.acquisition.originalAI?.version!==1||doc.acquisition.translation!=='edited'||!env.AI||env.AI_V2_FREE_VERIFIED!=='true')throw Error('原典复核条件尚未满足');
 await classicUnits(doc);
 if(doc.body.length>12000)throw Error('原典译文过长，需分卷复核');
 const check=await v2AudienceScan(db,env,{title:doc.title,abstract:doc.summary},[{text:doc.body}],true);
 if(check.tier!=='public_academic'||check.complete!==true||check.graphic!==false)throw Error('原典译文受众复核未通过');
 return {...doc,acquisition:{...doc.acquisition,moderation:'ordinary',audience_tier:'public_academic',audienceReview:{...check,translationChecked:true}}};
}

async function classicImportNext(db,env,now){
 if(env.AI_V2_ORIGINAL_TRANSLATE!=='true'||!v2PaidEnabled(env)||!await db.first("SELECT name FROM sqlite_schema WHERE name='library_classic_editions'"))return false;
 const key='standard-ebooks:'+classicSE.repo;
 const row=await db.first("SELECT next_part FROM library_classic_editions WHERE id=? AND state='active' AND version_hash=? AND next_part<=12",key,classicSE.commit);
 if(!row)return false;
 if(!await v2Quota(db,'classic-import',v2Day(now),1))return false;
 await classicImportStandard(db,row.next_part);
 await db.run("UPDATE library_classic_editions SET next_part=next_part+1 WHERE id=? AND state='active' AND next_part=?",key,row.next_part);
 return true;
}
function classicAutoEligible(doc){
 return classicEligible(doc)&&doc.collectionVersion===2&&doc.acquisition.originalAI?.version===1;
}
async function classicPublicationProof(db,doc,row){
 if(!classicAutoEligible(doc)||doc.acquisition.translation!=='machine')return false;
 const a=doc.acquisition,units=await classicUnits(doc);
 if(a.originalAI.units!==units.length||a.originalAI.candidate!==row.candidate||a.originalAI.sourceHash!==row.source_hash)return false;
 if(a.provider==='Standard Ebooks'){
  if(row.url!==classicSE.catalogURL+'#aletheia-book-'+a.original.part||row.evidence!==classicSEURL('LICENSE.md').href)return false;
  if(!await db.first("SELECT id FROM library_classic_editions WHERE id=? AND state='active' AND version_hash=? AND evidence=?", 'standard-ebooks:'+classicSE.repo,classicSE.commit,row.evidence))return false;
 }else{
  if(!/^https:\/\/www\.gutenberg\.org\/ebooks\/\d+#aletheia-part-\d+$/.test(row.url)||row.evidence!==originalCatalogPolicy||!a.original.wholeBookSHA256||!String(row.edition).includes('SHA256 '+a.original.wholeBookSHA256+' ·')||!String(row.rights).includes('站长已确认全球版权与译者版本'))return false;
 }
 return await fidelitySealValid(doc);
}
