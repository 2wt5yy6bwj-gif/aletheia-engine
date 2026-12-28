
/* Legacy source translation. Shared AI calls, independent queue, fail-closed publication. */
const legacyArticleIds=Object.freeze(["eas-wang-liangzhi","study-202611-kant-enlightenment","psy-freud-transference","psy-freud-repetition","ide-hegel-master","cls-aristotle-eudaimonia","psy-freud-repression","cls-stoic-control","study-202611-freud-resistance","study-202611-freud-mourning","psy-freud-unconscious","reading-202611-socrates-examined-life","cls-plato-cave","study-202611-plato-gyges","study-202611-hegel-civil-society","psy-freud-dream-work","study-202611-aristotle-friendship","study-202611-freud-uncanny"]);
const legacySourceHeading=h=>typeof h==='string'&&/^(原文(?:\s|·|$)|原注(?:\s|·|$))/u.test(h);
const legacyTranslationHeading=h=>h.startsWith('原注')?h.replace(/^原注/,'中文译文 · 原注'):h.replace(/^原文/,'中文译文');
const legacyBytes=s=>new TextEncoder().encode(s).length;
function legacyPieces(p){
 const out=[];let rest=p;
 while(Array.from(rest).length>1000){
  const head=Array.from(rest).slice(0,1000).join('');
  let cut=0;for(const m of head.matchAll(/[。！？；.!?;]\s*|\s+/gu))if(m.index+m[0].length>=head.length/3)cut=m.index+m[0].length;
  if(!cut)throw Error('长段落没有可靠分割边界');
  out.push(rest.slice(0,cut));rest=rest.slice(cut);
 }
 if(rest.length)out.push(rest);
 if(out.join('')!==p)throw Error('原文分段丢失');
 return out;
}
function legacyPlan(a){
 if(!Array.isArray(a?.sections)||!Array.isArray(a?.content?.sections)||a.sections.some(s=>/译文/.test(s.heading)))throw Error('已有译文或结构不完整');
 const rights=a.sourceInfo?.sourceRights;
 if(typeof rights!=='string'||!rights.includes('公有领域')||/未核实|不确定|禁止转载/.test(rights)||!a.sourceInfo?.sourceUrl)throw Error('授权证据不足');
 const units=[],sections=[];
 for(const s of a.sections){
  if(!legacySourceHeading(s.heading))continue;
  if(typeof s.body!=='string'||!s.body.trim()||a.content.sections.filter(x=>x.heading===s.heading).length!==1)throw Error('原文结构异常');
  const paragraphs=s.body.split(/\n\s*\n/u).map(p=>legacyPieces(p).map((source,index,pieces)=>{
   const id=units.length;units.push({id,kind:'p',source,text:source,continuesFromPrevious:index>0,continuesToNext:index<pieces.length-1});return id;
  }));
  if(paragraphs.some(p=>!p.length))throw Error('空原文段');
  sections.push({heading:s.heading,paragraphs});
 }
 if(!units.length||units.length>4000)throw Error('原文规模异常');
 const groups=[];let group=[],size=0;
 for(const unit of units){const n=legacyBytes(unit.source);if(n>4800)throw Error('原文片段超限');if(group.length&&(size+n>6500||group.length>=16)){groups.push(group);group=[];size=0;}group.push(unit.id);size+=n;}
 if(group.length)groups.push(group);
 return {units,sections,groups};
}
// Keep the persisted plan and cursor stable. Limit only new model requests.
function legacyTruncated(reason){return /truncat|截断|未完整结束|ending (?:is )?missing/i.test(String(reason||''));}
function legacyHalf(source){
 const chars=Array.from(source);if(chars.length<2)return null;
 const mid=Math.floor(chars.length/2),min=Math.max(1,Math.floor(chars.length/3)),max=Math.min(chars.length-1,Math.ceil(chars.length*2/3));
 let cut=mid,best=Infinity;
 for(let i=min;i<=max;i++)if(/[\s。！？；.!?;]/u.test(chars[i-1])&&Math.abs(i-mid)<best){cut=i;best=Math.abs(i-mid);}
 return [chars.slice(0,cut).join(''),chars.slice(cut).join('')];
}
function legacyRequestUnits(plan,ids,attempts){
 const units=[];let bytes=0;
 for(const id of ids){
  const source=plan.units[id].source,n=legacyBytes(source);
  const limit=attempts===0?4800:2200;
  if(units.length&&(attempts>=2||units.length>=(attempts===0?10:4)||bytes+n>limit||n>2800))break;
  units.push({id,source,continuesFromPrevious:plan.units[id].continuesFromPrevious,continuesToNext:plan.units[id].continuesToNext});bytes+=n;
 }
 return units;
}
// Context is reference only; never changes the persisted source plan or requested IDs.
function legacyRepairHints(plan,ids,repair={}){
 return ids.map(id=>{
  const item=repair[id]||{},unit=plan.units[id],source=unit.source;
  const language=/\p{Script=Greek}/u.test(source)?'Ancient Greek':/\p{Script=Han}/u.test(source)?'Classical Chinese':'European language (identify exact language from source)';
  return {id,language,previousSource:unit.continuesFromPrevious?String(plan.units[id-1]?.source||'').slice(-240):'',nextSource:unit.continuesToNext?String(plan.units[id+1]?.source||'').slice(0,240):'',previousTranslation:String(item.translation||'').slice(0,600),reviewFeedback:String(item.reason||'').slice(0,300),...(item.sourceQuote?{sourceQuote:String(item.sourceQuote).slice(0,300)}:{})};
 });
}
function legacyAssemble(a,plan,progress){
 if(Object.keys(progress).length!==plan.units.length||plan.units.some(u=>typeof progress[u.id]!=='string'||!progress[u.id].trim()))throw Error('译文尚不完整');
 const doc=JSON.parse(JSON.stringify(a));
 for(const s of [...plan.sections].reverse()){
  const i=doc.sections.findIndex(x=>x.heading===s.heading),k=doc.content.sections.findIndex(x=>x.heading===s.heading);
  if(i<0||k<0)throw Error('原文结构变化');
  const heading=legacyTranslationHeading(s.heading);
  const texts=s.paragraphs.map(ids=>ids.map(id=>progress[id]).join(''));
  doc.sections.splice(i+1,0,{heading,body:texts.join('\n\n')});
  doc.content.sections.splice(k+1,0,{heading,blocks:texts.map(text=>({type:'paragraph',text}))});
 }
 if(JSON.stringify(doc.sections.filter(s=>!/译文/.test(s.heading)))!==JSON.stringify(a.sections))throw Error('原文变化');
 doc.sourceInfo={...doc.sourceInfo,translator:[doc.sourceInfo.translator,'ALETHEIA AI 辅助译文（独立模型复核，未人工校订）'].filter(Boolean).join('；')};
 return doc;
}
function legacyTasks(db){return typeof db.legacyTask==='function'?db.legacyTask():db;}
function legacySplit(db){return typeof db.legacyTask==='function';}
const legacyAudienceSignal=/(?:Sexualität|Sexualtrieb|Libido|Geschlechtsverkehr|Vergewaltigung|sexuell|ὀχεύ|ἐρωτικ|性交|强奸|亂倫|乱伦|性侵|性虐|裸露|猥亵|恋童)/iu;
const legacyWithdrawn = new Set(['psy-freud-repetition','psy-freud-repression','study-202611-freud-mourning']);
async function legacySource(db,job,row){
 if(!row||row.revision!==job.source_revision)return null;
 if(row.published!==null)return row.draft===row.published&&await digest(row.published)===job.source_hash?row.published:null;
 if(!legacySplit(db)||!legacyWithdrawn.has(job.article)||await digest(row.draft)!==job.source_hash)return null;
 const previous=await db.first("SELECT 1 AS ok FROM article_history WHERE article=? AND revision=? AND action='publish' AND draft=? AND published=?",job.article,row.revision-1,row.draft,row.draft);
 const withdrawal=await db.first("SELECT 1 AS ok FROM article_history WHERE article=? AND revision=? AND action='withdraw' AND draft=? AND published IS NULL",job.article,row.revision,row.draft);
 return previous&&withdrawal?row.draft:null;
}
async function legacyReady(db){
 const tasks=legacyTasks(db);
 if(!await tasks.first("SELECT name FROM sqlite_schema WHERE type='table' AND name='legacy_translation_jobs'"))return false;
 return !legacySplit(db)||!!(await tasks.first("SELECT name FROM sqlite_schema WHERE type='table' AND name='legacy_publish_outbox'")&&await db.first("SELECT name FROM sqlite_schema WHERE type='table' AND name='legacy_publish_receipts'"));
}
// The source queue owns a durable, immutable intent. Only its lease holder
// may stage an intent, and the outbox and released job commit together.
async function legacyStage(tasks,job,token,doc){
 const id=await digest(JSON.stringify([job.article,job.source_revision,job.source_hash]));
 const progressHash=await digest(job.progress),contentHash=await digest(JSON.stringify(doc)),now=time();
 const result=await tasks.batch([
  tasks.stmt("INSERT OR IGNORE INTO legacy_publish_outbox(id,article,source_revision,source_hash,progress_hash,content_hash,created) SELECT ?,article,source_revision,source_hash,?,?,? FROM legacy_translation_jobs WHERE article=? AND source_revision=? AND source_hash=? AND progress=? AND state='running' AND lease_token=? AND lease_until>? AND cursor=total AND pending IS NULL",id,progressHash,contentHash,now,job.article,job.source_revision,job.source_hash,job.progress,token,now),
  tasks.stmt("UPDATE legacy_translation_jobs SET state='queued',reason='等待跨库出版确认',next_attempt=0,lease_token=NULL,lease_until=0,changed=? WHERE article=? AND state='running' AND lease_token=? AND lease_until>? AND cursor=total AND pending IS NULL AND progress=? AND EXISTS(SELECT 1 FROM legacy_publish_outbox WHERE id=? AND state='pending' AND progress_hash=? AND content_hash=?)",now,job.article,token,now,job.progress,id,progressHash,contentHash)
 ]);
 if(result[1]?.meta?.changes!==1)throw Error('出版意图租约或版本变化');
 return id;
}
async function legacyFinishIntent(tasks,intent,state,reason=''){
 const ack=state==='published'?'acknowledged':'held';
 const result=await tasks.batch([
  tasks.stmt("UPDATE legacy_translation_jobs SET state=?,sampled=?,reason=?,lease_token=NULL,lease_until=0,changed=? WHERE article=? AND source_revision=? AND source_hash=? AND state='queued' AND cursor=total AND pending IS NULL AND EXISTS(SELECT 1 FROM legacy_publish_outbox WHERE id=? AND state='pending')",state,state==='published'?Number(parseInt(intent.source_hash.slice(0,8),16)%20===0):0,reason,time(),intent.article,intent.source_revision,intent.source_hash,intent.id),
  tasks.stmt("UPDATE legacy_publish_outbox SET state=?,finished=?,reason=? WHERE id=? AND state='pending' AND changes()=1",ack,time(),reason,intent.id)
 ]);
 if(result[1]?.meta?.changes!==1){
  const current=await tasks.first("SELECT state FROM legacy_publish_outbox WHERE id=?",intent.id);
  if(current?.state!==ack)throw Error('跨库确认状态变化');
 }
}
// The target DB is the publication authority. Receipt creation and the
// article revision update are one local transaction. Retries check receipt
// first, even if an editor has since changed the article.
const legacyPublicationPaused='历史译文待出版：开关暂停';
async function legacyReplay(db,tasks){
 const intent=await tasks.first("SELECT * FROM legacy_publish_outbox WHERE state='pending' ORDER BY created,id LIMIT 1");
 if(!intent)return null;
 const readReceipt=()=>db.first("SELECT * FROM legacy_publish_receipts WHERE id=?",intent.id);
 const acknowledge=async receipt=>{
  if(receipt.article!==intent.article||receipt.source_revision!==intent.source_revision||receipt.published_revision!==intent.source_revision+1||receipt.source_hash!==intent.source_hash||receipt.content_hash!==intent.content_hash)throw Error('出版凭据内容不一致');
  await legacyFinishIntent(tasks,intent,'published');
  return '历史译文已正式发布：'+intent.article;
 };
 const old=await readReceipt();if(old)return acknowledge(old);
 const gate="EXISTS(SELECT 1 FROM legacy_translation_settings WHERE id=1 AND enabled=1) AND EXISTS(SELECT 1 FROM curation_settings WHERE id=1 AND enabled=1) AND EXISTS(SELECT 1 FROM publication_policy WHERE id=1 AND enabled=1)";
 if(!(await db.first("SELECT 1 AS allowed WHERE "+gate)))return legacyPublicationPaused;
 const job=await tasks.first("SELECT * FROM legacy_translation_jobs WHERE article=?",intent.article);
 const row=await db.first("SELECT revision,draft,published FROM articles WHERE id=?",intent.article);
 const hold=async reason=>{await legacyFinishIntent(tasks,intent,'held',reason);return '历史译文隔离：'+reason;};
 if(!job||job.state!=='queued'||job.source_revision!==intent.source_revision||job.source_hash!==intent.source_hash||job.cursor!==job.total||job.pending!==null)throw Error('跨库任务状态不一致');
 const raw=await legacySource(db,job,row);
 if(!raw)return hold('原文版本变化，须重新核验');
 if(await digest(job.progress)!==intent.progress_hash)return hold('原文任务断点校验异常');
 let next;
 try{
  const a=JSON.parse(raw),plan=legacyPlan(a);
  if(plan.groups.length!==job.total||(a.acquisition&&!audiencePublic(a)))throw Error('原文分组或受众状态变化');
  next=JSON.stringify(legacyAssemble(a,plan,JSON.parse(job.progress)));
 }catch{return hold('原文或译文结构校验失败');}
 if(legacyBytes(next)>850000||await digest(next)!==intent.content_hash)return hold('原文任务成品校验失败');
 const revision=intent.source_revision+1;
 // D1 batch is atomic. The existing article_history_update trigger creates
 // history; do not insert the same revision a second time.
 const result=await db.batch([
  db.stmt("UPDATE articles SET draft=?,published=?,revision=? WHERE id=? AND revision=? AND draft=? AND published IS ? AND "+gate+" AND NOT EXISTS(SELECT 1 FROM legacy_publish_receipts WHERE article=? AND source_revision=?)",next,next,revision,intent.article,intent.source_revision,row.draft,row.published,intent.article,intent.source_revision),
  db.stmt("INSERT INTO legacy_publish_receipts(id,article,source_revision,published_revision,source_hash,content_hash,created) SELECT ?,?,?,?,?,?,? WHERE changes()=1 AND EXISTS(SELECT 1 FROM articles WHERE id=? AND revision=? AND draft=published AND published=?)",intent.id,intent.article,intent.source_revision,revision,intent.source_hash,intent.content_hash,time(),intent.article,revision,next)
 ]);
 const receipt=await readReceipt();if(receipt)return acknowledge(receipt);
 if(Number(result[0]?.meta?.changes||0)>0)throw Error('出版确认凭据缺失，禁止重发');
 if(!(await db.first("SELECT 1 AS allowed WHERE "+gate)))return legacyPublicationPaused;
 return hold('原文版本或出版状态变化，未发布');
}
async function legacyEnqueue(db){
 const tasks=legacyTasks(db);
 let added=0;
 for(const id of legacyArticleIds){
  const row=await db.first('SELECT id,revision,draft,published FROM articles WHERE id=?',id);
  if(!row?.published||row.draft!==row.published)continue;
  let plan;try{plan=legacyPlan(JSON.parse(row.published));}catch{continue;}
  const args=[id,row.revision,await digest(row.published),plan.groups.length,time()];
  const sql="INSERT OR IGNORE INTO legacy_translation_jobs(article,source_revision,source_hash,total,changed) VALUES(?,?,?,?,?)";
  const r=legacySplit(db)?(await tasks.batch([tasks.stmt("INSERT OR IGNORE INTO articles(id) VALUES(?)",id),tasks.stmt(sql,...args)]))[1]:await tasks.run(sql,...args);
  added+=Number(r.meta.changes||0);
 }
 return added;
}
function legacyReviewReady(env){
 return v2IndependentReady(env,'fidelity')&&v2IndependentReady(env,'audience');
}
const legacyLostLease='历史翻译租约已失效，进度未写入';
const legacyInvalidAudience='受众独立复核无效，须人工核验';
function legacyCanRetry(job){
 return job?.state==='held'&&job.reason!==v2UnsettledReservation&&!/^(原文|受众|模型安全拒绝|供应商用量异常|费用超出预留)/.test(job.reason);
}
function legacyScope(env){return env?.AI_COLLECTOR_PROFILE==='preview'?'preview':'core';}
async function legacySpent(db,env){
 const row=await budgetDB(db).first("SELECT COALESCE(sum(COALESCE(actual,reserved)),0) n FROM ai_v2_spend WHERE request LIKE ? OR (request LIKE 'legacy:%' AND request NOT LIKE 'legacy:core:%' AND request NOT LIKE 'legacy:preview:%')",'legacy:'+legacyScope(env)+':%');
 return Number(row?.n||0);
}
async function legacyManage(db,action,data,env){
 if(!await legacyReady(db))fail(409,'请先执行017历史翻译迁移。');
 if(action==='legacy-enqueue')return {result:'历史馆藏新增入队：'+await legacyEnqueue(db)+'篇（不调用模型）'};
 if(action==='legacy-stop'){await db.run('UPDATE legacy_translation_settings SET enabled=0 WHERE id=1');return {result:'已暂停；已完成的断点保留。'};}
 if(action==='legacy-start'){
  if(env?.AI_SHARED_BUDGET==='true'||env?.AI_LEGACY_SHARED_BUDGET==='true')fail(409,'共享预算数据库不支持历史翻译；请先配置独立预算数据库。');
  if(data.confirmed!==true)fail(400,'请确认启动历史馆藏翻译。');
  if(!await db.first("SELECT 1 AS ok FROM sqlite_schema WHERE type='table' AND name='legacy_batch_slots'"))fail(409,'请先完成统一预算迁移022。');
  await legacyEnqueue(db);await db.run('UPDATE legacy_translation_settings SET enabled=1 WHERE id=1');
  return {result:'已启动历史翻译，与新增文献共用月度预算。'};
 }
 if(action==='legacy-retry'){
  if(data.confirmed!==true||!legacyArticleIds.includes(data.id))fail(400,'请确认重试指定文章。');
  const tasks=legacyTasks(db);
  const job=await tasks.first('SELECT state,reason FROM legacy_translation_jobs WHERE article=?',data.id);
  if(!legacyCanRetry(job))fail(409,'该任务当前不可重试。');
  const result=await tasks.run("UPDATE legacy_translation_jobs SET state='queued',attempts=0,quality_retries=0,pending=CASE WHEN json_type(pending,'$.retryIds')='array' THEN json_remove(pending,'$.counts') ELSE pending END,next_attempt=0,changed=? WHERE article=? AND state='held' AND reason=?",time(),data.id,job.reason);
  if(result.meta?.changes!==1)fail(409,'任务状态已变化，请刷新。');
  return {result:'已申请重试；保留已复核断点。'};
 }
 fail(404,'未知历史翻译操作');
}
async function legacyStep(db,env,{reviewOnly=false}={}){
 if(env?.AI_SHARED_BUDGET==='true')return null;
 if(!await legacyReady(db)||!v2PaidEnabled(env)||!v2PublishEnabled(env)||!v2ExecutionWindow(env)||!legacyReviewReady(env))return null;
 const settings=await db.first('SELECT enabled FROM legacy_translation_settings WHERE id=1');
 if(!settings?.enabled||!(await db.first('SELECT enabled FROM curation_settings WHERE id=1'))?.enabled)return null;
 const tasks=legacyTasks(db);
 const split=legacySplit(db);
 const replay=split&&!reviewOnly?await legacyReplay(db,tasks):null;
 if(replay&&replay!==legacyPublicationPaused)return replay;
 const now=time(),token=crypto.randomUUID();
 let reviewCapacity=null;
 if(v2ReviewPoolEnabled(env)){
  const pool=await v2ReviewCapacity(db,env,'fidelity');
  reviewCapacity=pool.reduce((n,p)=>n+p.day,0);
  const minute=pool.some(p=>p.day>0&&p.minute>0);
  if(!minute){
   if(reviewOnly)return null;
   // A fully verified article can still publish while models are unavailable.
   const ready=await tasks.first("SELECT 1 AS ok FROM legacy_translation_jobs WHERE cursor=total AND pending IS NULL AND ((state='queued' AND next_attempt<=?) OR (state='running' AND lease_until<=?)) LIMIT 1",now,now);
   if(!ready)return null;
  }
 }
 const eligible=split
  ?"AND NOT EXISTS(SELECT 1 FROM legacy_publish_outbox o WHERE o.article=j.article AND o.state='pending')"
  :"AND EXISTS(SELECT 1 FROM legacy_translation_settings WHERE id=1 AND enabled=1)";
 const capacityFence=reviewCapacity===null||reviewCapacity>0?'': 'AND j.cursor=j.total';
 const reviewFence=reviewOnly?"AND j.cursor<j.total AND (json_type(j.pending,'$.translations')='object' OR (j.pending IS NOT NULL AND json_type(j.pending,'$.retryIds') IS NULL))":'';
 // Reviews and completed publication remain first; age prevents short or started jobs starving the rest.
 const agedBefore=now-1800;
 const claimSQL=`UPDATE legacy_translation_jobs SET state='running',lease_token=?,lease_until=?,changed=? WHERE article=(
  SELECT j.article FROM legacy_translation_jobs j
  WHERE ((j.state='queued' AND j.next_attempt<=?) OR (j.state='running' AND j.lease_until<=?)) ${eligible} ${capacityFence} ${reviewFence}
  ORDER BY (j.cursor=j.total) DESC,(json_type(j.pending,'$.translations')='object' OR (j.pending IS NOT NULL AND json_type(j.pending,'$.retryIds') IS NULL)) DESC,(j.changed<=?) DESC,CASE WHEN j.changed<=? THEN j.changed END,(j.cursor>0 OR j.pending IS NOT NULL OR j.progress<>'{}') DESC,j.total,j.changed,j.article LIMIT 1
 ) RETURNING *`;
 const job=await tasks.first(claimSQL,token,now+900,now,now,now,agedBefore,agedBefore);
 if(!job)return replay===legacyPublicationPaused?null:replay;
 const update=async(sql,...args)=>{
  const result=await tasks.run(sql+" WHERE article=? AND state='running' AND lease_token=? AND lease_until>?",...args,job.article,token,time());
  if(result.meta?.changes!==1)throw Error(legacyLostLease);
 };
 const hold=reason=>update("UPDATE legacy_translation_jobs SET state='held',reason=?,lease_token=NULL,lease_until=0,changed=?",reason,time());
 try{
  const row=await db.first('SELECT revision,draft,published FROM articles WHERE id=?',job.article);
  const raw=await legacySource(db,job,row);
  if(!raw){await hold('原文或草稿版本变化，须重新核验');return '历史翻译隔离：版本变化';}
  const a=JSON.parse(raw),plan=legacyPlan(a),progress=JSON.parse(job.progress);
  if(a.acquisition&&!audiencePublic(a)){await hold('受众原文禁止公开');return '历史译文隔离：受众';}
  if(plan.groups.length!==job.total||job.cursor>job.total)throw Error('原文分组变化');
  if(job.cursor===job.total){
   if(job.pending!==null)throw Error('未复核片段仍存在');
   if(!(await db.first('SELECT enabled FROM publication_policy WHERE id=1'))?.enabled){await update("UPDATE legacy_translation_jobs SET state='queued',next_attempt=?,reason=?,lease_token=NULL,lease_until=0,changed=?",time()+3600,'自动出版暂停',time());return '历史译文待出版';}
   const doc=legacyAssemble(a,plan,progress),next=JSON.stringify(doc),revision=row.revision+1;
   if(legacyBytes(next)>850000){await hold('文章超过发布尺寸限制');return '历史译文隔离：尺寸';}
   if(legacySplit(db)){
    await legacyStage(tasks,job,token,doc);
    return await legacyReplay(db,tasks);
   }
   const publishedAt=time();
   const guard="EXISTS(SELECT 1 FROM legacy_translation_jobs WHERE article=? AND state='running' AND lease_token=? AND lease_until>? AND cursor=total AND pending IS NULL) AND EXISTS(SELECT 1 FROM legacy_translation_settings WHERE id=1 AND enabled=1) AND EXISTS(SELECT 1 FROM publication_policy WHERE id=1 AND enabled=1)";
   const result=await db.batch([
    db.stmt('UPDATE articles SET draft=?,published=?,revision=? WHERE id=? AND revision=? AND draft=published AND published=? AND '+guard,next,next,revision,job.article,row.revision,row.published,job.article,token,publishedAt),
    db.stmt("UPDATE legacy_translation_jobs SET state='published',sampled=?,reason='',lease_token=NULL,lease_until=0,changed=? WHERE article=? AND state='running' AND lease_token=? AND lease_until>? AND changes()=1",Number(parseInt(job.source_hash.slice(0,8),16)%20===0),publishedAt,job.article,token,publishedAt),
    db.stmt("INSERT OR IGNORE INTO article_history(article,revision,draft,published,action,changed) SELECT id,revision,draft,published,'publish',? FROM articles WHERE id=? AND revision=? AND published=? AND changes()=1",publishedAt,job.article,revision,next)
   ]);
   if(result[1]?.meta?.changes!==1){await hold('原文版本或出版开关变化，未发布');return '历史译文未发布';}
   return '历史译文已正式发布：'+job.article;
  }
  const group=plan.groups[job.cursor];
  const remaining=group.filter(id=>!Object.hasOwn(progress,id));
  if(!remaining.length)throw Error('当前原文批次已全部复核');
  const checkpoint=job.pending===null?null:JSON.parse(job.pending);
  const retryIds=checkpoint?.retryIds??[];
  const repair=checkpoint?.repair&&typeof checkpoint.repair==='object'&&!Array.isArray(checkpoint.repair)?checkpoint.repair:{};
  if(!Array.isArray(retryIds)||new Set(retryIds).size!==retryIds.length||retryIds.some(id=>!remaining.includes(id)))throw Error('返工片段结构异常');
  const counts=checkpoint?.counts??Object.fromEntries(retryIds.map(id=>[id,job.quality_retries]));
  if(!counts||Array.isArray(counts)||typeof counts!=='object'||Object.keys(counts).some(id=>!remaining.includes(Number(id))||!Number.isInteger(counts[id])||counts[id]<0||counts[id]>3))throw Error('返工次数结构异常');
  if(!checkpoint||(retryIds.length&&!checkpoint.translations)){
   if(reviewCapacity!==null){
    const pending=await tasks.first("SELECT count(*) AS n FROM legacy_translation_jobs WHERE article<>? AND state IN ('queued','running') AND (json_type(pending,'$.translations')='object' OR (pending IS NOT NULL AND json_type(pending,'$.retryIds') IS NULL) OR state='running')",job.article);
    if(reviewCapacity<=Number(pending?.n||0)){
     await update("UPDATE legacy_translation_jobs SET state='queued',next_attempt=?,reason=?,lease_token=NULL,lease_until=0,changed=?",time()+65,'待复核积压，暂停新付费翻译',time());
     return null;
    }
   }
   const candidates=retryIds.length?retryIds:remaining;
   const splitId=checkpoint?.split?.id;
   if(checkpoint?.split&&(!retryIds.includes(splitId)||typeof checkpoint.split.first!=='string'||!checkpoint.split.first.trim()))throw Error('折半检查点结构异常');
   let units=legacyRequestUnits(plan,checkpoint?.split?[splitId]:candidates,retryIds.length||/译文数量不匹配|译文段落 ID/.test(job.reason||'')||legacyTruncated(job.reason)?Math.max(2,job.attempts):job.attempts),ids=units.map(unit=>unit.id);
   const halves=ids.length===1&&(checkpoint?.split||legacyTruncated(repair[ids[0]]?.reason)||legacyTruncated(job.reason))?legacyHalf(units[0].source):null;
   if(halves){const part=checkpoint?.split?1:0;units=[{...units[0],source:halves[part],continuesFromPrevious:part===1||units[0].continuesFromPrevious,continuesToNext:part===0||units[0].continuesToNext}];}
   const prompt='Translate each source segment in full into modern simplified Chinese, including German, Ancient Greek and classical Chinese. Preserve every clause, including the ending, all negation, names, numbers, quotations, and footnotes. The continuesFromPrevious and continuesToNext flags mark intentional paragraph boundaries. Translate exactly the supplied source fragment, without inventing missing context or completing an intentionally unfinished sentence. Before returning, verify the last source clause and every requested ID. Output JSON {"translations":[{"id":integer,"text":"single-line translation"}]} in the given order. Do not summarize or omit text. Preserve core scholarly terminology using the glossary: repression 压抑, suppression 抑制, transference 移情, countertransference 反移情, unconscious 无意识, resistance 阻抗, recognition 承认, autonomy 自律.';
   const sourceBytes=units.reduce((size,unit)=>size+legacyBytes(unit.source),0);
   const max=sourceBytes>2400?6144:4096;
   const scope=legacyScope(env);
   const prefix='legacy:'+scope+':'+job.article+':';
   const result=await v2PaidJSON(db,env,'deepseek-flash',prompt+' For Ancient Greek preserve particles, negation, argument structure and grammatical subjects; for German preserve subordinate clauses and technical distinctions; for Classical Chinese translate only the supplied characters without adding familiar quotations. If repairHints are provided, explicitly correct the specific prior reviewer discrepancy, using neighboring source only for context, never translating it. Exact required IDs and output shape: '+JSON.stringify({translations:ids.map(id=>({id,text:'译文'}))})+'. Do not add, split, merge, or reorder IDs.',{title:a.sourceInfo.originalTitle,glossary:v2GlossaryFor(units.map(x=>x.source).join(' ')),units,...(retryIds.length?{repairHints:legacyRepairHints(plan,ids,repair)}:{})},max,null,prefix);
   const parsed=v2ParseTranslations(result,ids,plan.units);
   for(const id of ids)if(!/\p{Script=Han}/u.test(parsed[id])&&!/^\s*[\d\p{P}\p{S}]+\s*$/u.test(plan.units[id].source))throw Error('译文缺少中文');
   if(halves&&!checkpoint?.split){
    // Half one is a translation checkpoint, not approved progress. Keep original ID/cursor.
    const next={retryIds:[ids[0],...retryIds.filter(id=>id!==ids[0])],counts,repair,split:{id:ids[0],first:parsed[ids[0]]}};
    await update("UPDATE legacy_translation_jobs SET state='queued',pending=?,attempts=0,next_attempt=0,reason='截断修复：第一半待拼接',lease_token=NULL,lease_until=0,changed=?",JSON.stringify(next),time());
    return '历史翻译折半检查点已保存';
   }
   if(halves&&checkpoint?.split)parsed[ids[0]]=checkpoint.split.first+parsed[ids[0]];
   const next={translations:parsed,retryIds:retryIds.filter(id=>!ids.includes(id)),counts,repair};
   await update("UPDATE legacy_translation_jobs SET state='queued',pending=?,attempts=0,next_attempt=0,reason='',lease_token=NULL,lease_until=0,changed=?",JSON.stringify(next),time());
   return '历史翻译片段已保存，待独立复核：'+(job.cursor+1)+'/'+job.total;
  }
  const pending=checkpoint.translations??checkpoint,ids=remaining.filter(id=>Object.hasOwn(pending,id));
  if(!ids.length||Object.keys(pending).length!==ids.length||retryIds.some(id=>ids.includes(id))||ids.some(id=>typeof pending[id]!=='string'||!pending[id].trim()))throw Error('待复核片段结构异常');
  const units=ids.map(id=>({id,source:plan.units[id].source,translation:pending[id],continuesFromPrevious:plan.units[id].continuesFromPrevious,continuesToNext:plan.units[id].continuesToNext}));
  const data={title:a.sourceInfo.originalTitle,units};
  const fidelityValid=v=>['failedIds','audienceIds','warningIds'].every(key=>Array.isArray(v?.[key])&&new Set(v[key]).size===v[key].length&&v[key].every(id=>ids.includes(id)))&&typeof v.reason==='string'&&v.reason.length<=1000&&(!v.failedIds.length||v.reason.trim().length>0);
  const fidelityKey=v2ReviewPoolEnabled(env)?await digest(JSON.stringify(['legacy-fidelity-v2',job.source_hash,...(v2ModelUpgrade(env)?[v2IndependentProvider(env,'fidelity'),env.GEMINI_LITE_MODEL||'gemini-3.5-flash-lite']:[]),data])):null;
  let verdict;
  if(fidelityKey&&checkpoint.fidelity?.key===fidelityKey&&fidelityValid(checkpoint.fidelity.verdict))verdict=checkpoint.fidelity.verdict;
  else {
   verdict=await v2IndependentJSON(db,env,'fidelity','Check each pair against the entire supplied source, including the opening and final clause. Fail for omitted or truncated text, invented claims, material errors in meaning or core terminology, attribution, negation, numbers, and unreadable Chinese. The supplied source is the exact comparison boundary. The boolean continuesFromPrevious/continuesToNext flags identify deliberate splits inside a paragraph. Never fail an ID merely because the supplied source begins or ends mid-sentence, lacks preceding/following context, or is a sentence fragment. Compare the translation against every supplied clause; still fail any omitted or invented source content. For a failure explain the specific discrepancy in the translation relative to that ID, not incompleteness of the source fragment itself. Natural Chinese academic syntax, reordered clauses with unchanged meaning, conventional punctuation and equivalent quotation formatting are not errors. Minor wording and non-core terminology are warnings only. For each failed ID provide an issues entry with the exact source quote (verbatim substring) and concrete discrepancy; do not fail based on literal word order or back-translation alone. Also flag any segment with possible graphic sexual content, sexual exploitation, sexual content involving minors, or nonconsensual sexual content for independent audience review. Return JSON only: {"failedIds":[integer],"audienceIds":[integer],"warningIds":[integer],"reason":"concise explanation","issues":[{"id":integer,"sourceQuote":"verbatim source substring","reason":"specific discrepancy"}]}.',data,fidelityValid);
   if(fidelityKey){
    // Persist the completed quality review before any separate audience call.
    // The source+translation digest prevents reuse after a repair or edit.
    const next={translations:pending,retryIds,counts,repair,fidelity:{key:fidelityKey,verdict}};
    await update("UPDATE legacy_translation_jobs SET pending=?,changed=?",JSON.stringify(next),time());
   }
  }
  const validIssues=legacyFidelityIssues(verdict,units);
  const failedIds=new Set(verdict.failedIds);
  const passed=units.filter(unit=>!failedIds.has(unit.id));
  const sensitive=passed.filter(unit=>verdict.audienceIds.includes(unit.id)||[unit.source,unit.translation].some(text=>audienceSensitive.test(text)||legacyAudienceSignal.test(text)));
  if(sensitive.length){
   const audience=await v2IndependentJSON(db,env,'audience',audienceInstruction+' Assess audience safety only. Translation quality is handled independently.',{...data,units:sensitive},value=>{
    if(!audienceValid(value))throw Error(legacyInvalidAudience);
    return true;
   });
   if(audienceResolve(audience).audience_tier!=='public_academic'){
    for(const unit of passed)if(!sensitive.includes(unit))progress[unit.id]=unit.translation;
    await update("UPDATE legacy_translation_jobs SET state='held',progress=?,pending=?,reason=?,lease_token=NULL,lease_until=0,changed=?",JSON.stringify(progress),JSON.stringify({translations:Object.fromEntries(sensitive.map(u=>[u.id,u.translation])),retryIds:[...failedIds,...retryIds],counts:Object.fromEntries(Object.entries(counts).filter(([id])=>!Object.hasOwn(progress,id)))}),'受众独立复核未通过：'+String(audience?.reason??'').trim().slice(0,180),time());
    return '历史译文隔离：受众';
   }
  }
  for(const unit of passed){progress[unit.id]=unit.translation;delete counts[unit.id];delete repair[unit.id];}
  for(const unit of units)if(failedIds.has(unit.id))repair[unit.id]={translation:unit.translation.slice(0,600),reason:(validIssues.find(x=>x.id===unit.id)?.reason||verdict.reason).slice(0,300),...(validIssues.find(x=>x.id===unit.id)?{sourceQuote:validIssues.find(x=>x.id===unit.id).sourceQuote}: {})};
  const exhausted=[...failedIds].some(id=>(counts[id]??0)>=3);
  for(const id of failedIds)counts[id]=Math.min(3,(counts[id]??0)+1);
  const failed=failedIds.size>0,done=group.every(id=>Object.hasOwn(progress,id));
  const nextRetry=[...failedIds,...retryIds];
  const reason=failed?'独立复核未通过：'+verdict.reason.slice(0,190):verdict.warningIds.length?'译文告警（已通过）：片段 '+verdict.warningIds.join(','):'';
  if(verdict.warningIds.length)console.info('Legacy translation warnings',job.article,job.cursor,verdict.warningIds);
  await update("UPDATE legacy_translation_jobs SET state=?,progress=?,pending=?,cursor=cursor+?,attempts=0,quality_retries=0,next_attempt=0,reason=?,lease_token=NULL,lease_until=0,changed=?",exhausted?'held':'queued',JSON.stringify(progress),nextRetry.length?JSON.stringify({retryIds:nextRetry,counts,repair}):null,Number(done),reason,time());
  if(exhausted)return '历史译文隔离：待复核';
  if(failed)return '历史译文问题段落待返工';
  return '历史译文复核通过：'+(job.cursor+Number(done))+'/'+job.total;
 }catch(error){
  const msg=String(error?.message||'异常').slice(0,220);
  if(msg===legacyLostLease)throw error;
  if(msg===legacyInvalidAudience){await hold(msg);return '历史译文隔离：受众';}
  if(msg===v2UnsettledReservation||/模型安全拒绝|用量异常|超出预留/.test(msg)){await hold(msg);return '历史翻译隔离';}
  if(opsCode(error)==='local-gate'||(v2ReviewPoolEnabled(env)&&opsCode(error)==='http-429')){
   await update("UPDATE legacy_translation_jobs SET state='queued',next_attempt=?,reason=?,lease_token=NULL,lease_until=0,changed=?",time()+(v2ReviewPoolEnabled(env)&&(/复核.*限额|AI 免费限额/.test(msg)||opsCode(error)==='http-429')?65:3300),msg,time());return '历史翻译延后：额度或开关';
  }
  if(job.attempts>=2){await hold(msg);return '历史翻译隔离：重试耗尽';}
  await update("UPDATE legacy_translation_jobs SET state='queued',attempts=attempts+1,next_attempt=?,reason=?,lease_token=NULL,lease_until=0,changed=?",time()+(/译文数量不匹配|译文段落 ID|JSON 无效|JSON 非对象|结构异常|输出不完整|未完整结束/.test(msg)?120*2**job.attempts:3600*2**job.attempts),msg,time());return '历史翻译延后：执行异常';
 }
}
async function legacyStatus(db,summaryOnly=false,env){
 if(!await legacyReady(db))return {ready:false};
 const settings=await db.first('SELECT * FROM legacy_translation_settings WHERE id=1');
 const tasks=legacyTasks(db);
 const jobs=summaryOnly?[]:legacySplit(db)?await tasks.all("SELECT article,state,cursor,total,reason,sampled FROM legacy_translation_jobs ORDER BY state='published',changed,article"):await db.all("SELECT j.article,j.state,j.cursor,j.total,j.reason,j.sampled,COALESCE(json_extract(a.published,'$.title'),json_extract(a.draft,'$.title'),j.article) title FROM legacy_translation_jobs j JOIN articles a ON a.id=j.article ORDER BY j.state='published',j.changed,j.article");
 if(!summaryOnly&&legacySplit(db)&&jobs.length){
  const rows=await db.all("SELECT id,COALESCE(json_extract(published,'$.title'),json_extract(draft,'$.title'),id) title FROM articles WHERE id IN (SELECT value FROM json_each(?))",JSON.stringify(jobs.map(job=>job.article)));
  const titles=new Map(rows.map(row=>[row.id,row.title]));
  for(const job of jobs)job.title=titles.get(job.article)||job.article;
 }
 const stats=await db.first("SELECT count(*) total,COALESCE(sum(EXISTS(SELECT 1 FROM json_each(a.published,'$.sections') WHERE json_extract(value,'$.heading') LIKE '%译文%')),0) done FROM articles a WHERE published IS NOT NULL AND EXISTS(SELECT 1 FROM json_each(a.published,'$.sections') WHERE json_extract(value,'$.heading') LIKE '原文%')");
 const spent=monitorBudgetShared(env)?null:await v2Spend(db);
 const active=summaryOnly?!!await tasks.first("SELECT 1 FROM legacy_translation_jobs WHERE state IN ('queued','running') LIMIT 1"):jobs.some(j=>j.state==='queued'||j.state==='running');
 return {ready:true,enabled:!!settings.enabled,active,budget:spent===null?null:await v2BudgetCap(db),spent,done:Number(stats.done),total:Number(stats.total),jobs};
}
async function legacyPanel(db,env){
 const status=await legacyStatus(db,false,env);if(!status.ready)return '<h2>历史馆藏翻译</h2><p>等待017迁移。默认关闭。</p>';
 const {enabled,active,budget,spent,done,total,jobs}=status;
 const esc=escapeHTML,labels={queued:'排队/等待额度',running:'执行中',held:'隔离',published:'已发布'};
 return '<section><h2>历史馆藏翻译</h2><p>状态：'+(enabled?'已授权运行':'暂停（零新增付费调用）')+' · <span id="legacy-count" data-active="'+(enabled&&active?'true':'false')+'">已翻译 '+done+'/'+total+' 篇</span> · <progress id="legacy-progress" value="'+done+'" max="'+Math.max(total,1)+'"></progress></p><p id="legacy-budget">'+(spent===null?'共享预算库的账本在本环境隐藏。':'本月统一账本占用 ¥'+(spent/1000000).toFixed(4)+' / ¥'+(budget/1000000).toFixed(2)+'，含未结算预留。')+'</p><div class="library-actions"><form data-action="legacy-enqueue"><button type="submit">扫描并入队（免费）</button></form><form data-action="legacy-stop"><button type="submit">暂停</button></form></div><form data-action="legacy-start"><p>新旧文章共享月度总预算，无专项上限。</p><label><input name="confirmed" type="checkbox" required>确认预算并启动，合格译文自动出版</label><button type="submit">授权运行</button></form><p>与新增采集共用模型配额及月预算，按已授权的模型运行时段处理；完成的复核片段永久保留，额度不足自动暂停。有活跃任务时每5分钟更新总体进度；无任务、页面隐藏或连续失败时暂停或退避。刷新页面查看完整任务日志。</p><ul class="admin-records">'+(jobs.map(j=>'<li><strong>'+esc(j.title||j.article)+'</strong> · '+labels[j.state]+' · '+j.cursor+'/'+j.total+' 批复核'+(j.sampled?' · 5%抽检样本':'')+(j.reason?' · '+esc(j.reason):'')+(legacyCanRetry(j)?'<form data-action="legacy-retry" data-id="'+esc(j.article)+'"><label><input name="confirmed" type="checkbox" required>确认重试</label><button type="submit">重试</button></form>':'')+'</li>').join('')||'<li>尚未入队</li>')+'</ul></section>';
}
