const profileAvatars = ['linen', 'clay', 'olive', 'ink'];
const xpRules = {
  read: { points: 10, daily: 10 },
  comment: { points: 20, daily: 3 },
  publish: { points: 100, daily: null },
};
const xpLevels = [
  [0, '初见者'], [200, '追问者'], [600, '求索者'], [1200, '漫游者'], [2000, '思辨者'],
  [3200, '解构者'], [5000, '洞察者'], [7500, '创造者'], [11000, '超越者'], [16000, '自由者'],
];

function memberXP(db, member, action, target, eligible, ...args) {
  const current = time();
  const now = action === 'comment' ? current-current%86400 : current;
  const daily = xpRules[action].daily;
  const cap = daily === null ? '' : `AND
    (SELECT COUNT(*) FROM member_xp WHERE member=? AND action=? AND earned>=?)<?`;
  const capArgs = daily === null ? [] : [member, action, now - now % 86400, daily];
  return db.stmt(`INSERT INTO member_xp(member,action,target,earned)
    SELECT ?,?,?,? WHERE (${eligible}) ${cap}
    ON CONFLICT DO NOTHING`, member, action, String(target), now, ...args, ...capArgs);
}

async function profileMember(context, optional = false) {
  const active = await session(context, 'club');
  if (active) {
    const row = await context.db.first(`SELECT m.id,m.handle,m.name,p.bio,p.avatar,p.joined
      FROM club_members m LEFT JOIN member_profiles p ON p.member=m.id WHERE m.id=?`, active.member);
    if (row) return row;
  }
  if (!optional) fail(401, '请先登录 ALETHEIA 账户。');
  return null;
}

const memberBookmarkSQL = `SELECT a.id,json_extract(a.published,'$.title') AS title,
    json_extract(a.published,'$.thinker') AS author,
    json_extract(a.published,'$.module') AS module,b.saved
    FROM member_bookmarks b JOIN articles a ON a.id=b.article
    WHERE b.member=? AND a.published IS NOT NULL ORDER BY b.saved DESC,b.article`;
async function memberBookmarks(db, member) { return db.all(memberBookmarkSQL, member); }
const memberRecentSQL = `SELECT x.target AS id,x.earned,
        json_extract(a.published,'$.title') AS title,json_extract(a.published,'$.thinker') AS author
        FROM member_xp x JOIN articles a ON a.id=x.target AND a.published IS NOT NULL
        WHERE x.member=? AND x.action='read' ORDER BY x.earned DESC,x.target LIMIT 12`;

async function profileGet(context, path) {
  const { db, send } = context;
  // The identical HTML shell contains no member data. All account APIs below still authenticate.
  if (path === '/me') {
    return send(source.profile, { type: 'text/html; charset=utf-8', privatePage: true });
  }
  const member = await profileMember(context, path === '/api/me/bookmarks' || path === '/api/me/session');
  const privateJSON = value => send(json(value), { privatePage: true });
  if (path === '/api/me/session') return privateJSON({ account: member?.handle ?? null });
  if (path === '/api/me/bookmarks') {
    return privateJSON(member ? { account: member.handle, bookmarks: await memberBookmarks(db, member.id) } : { account: null });
  }
  if (path === '/api/me/notes') return privateJSON(await memberNotes(db,member.id,context.url.searchParams));
  if (path === '/api/me/history') return privateJSON(await memberReadingHistory(db,member.id,context.url.searchParams));
  if (path !== '/api/me') fail(404, '找不到此页面。');
  const id=member.id;
  const [countsResult,bookmarksResult,accessResult,requestsResult,recentResult]=await db.batch([
    db.stmt('SELECT action,COUNT(*) AS total FROM member_xp WHERE member=? GROUP BY action',id),
    db.stmt(memberBookmarkSQL,id),
    db.stmt(memberPermissionSQL,id,id,id,id),
    db.stmt(memberAccessRequestSQL,id),
    db.stmt(memberRecentSQL,id)
  ]);
  const counts=countsResult.results;
  const xp = counts.reduce((sum, row) => sum + xpRules[row.action].points * row.total, 0);
  const index = xpLevels.findLastIndex(([threshold]) => xp >= threshold);
  const [threshold, title] = xpLevels[index];
  const { handle, name, bio, avatar, joined } = member;
  return privateJSON({
    account: handle, name, bio: bio ?? '', avatar: avatar ?? 'linen', joined,
    growth: { xp, level: index + 1, title, threshold, next: xpLevels[index + 1]?.[0] ?? null },
    bookmarks: bookmarksResult.results,
    permissions: memberPermissionStates(accessResult.results[0],requestsResult.results),
    archive: {
      read: counts.find(r=>r.action==='read')?.total||0,
      discussion: counts.find(r=>r.action==='comment')?.total||0,
      published: counts.find(r=>r.action==='publish')?.total||0,
      recent: recentResult.results
    },
  });
}

async function profilePost(context, path, data) {
  const { db, send } = context;
  if (path === '/api/me/login' || path === '/api/me/register') return memberAuth(context, data, path.endsWith('/register'));
  if (path === '/api/me/logout') return signOut(context, 'club');
  const member = await profileMember(context);
  if (data.account !== member.handle) fail(409, '登录账号已变更，请刷新页面。');
  const respond = value => send(json(value), { privatePage: true });
  if (path === '/api/me/notes') return respond(await memberNoteWrite(context,member.id,data));
  if (path === '/api/me/history') return respond(await memberReadingWrite(context,member.id,data));
  if (path === '/api/me/access-request') {
    if (!['adult','longtable'].includes(data.space)||data.ageConfirmed!==true) fail(400,'请确认你已年满十八岁。');
    await rateLimit(context,'member-access-request',6,member.id);
    const table=data.space==='adult'?'club_desire_access':'member_longtable_access';
    if (await db.first(`SELECT member FROM ${table} WHERE member=?`,member.id)) fail(409,'此空间已经授权。');
    await db.run(`INSERT INTO member_access_requests(member,space,status,requested,decided)
      SELECT ?,?,'pending',?,NULL WHERE NOT EXISTS(SELECT 1 FROM ${table} WHERE member=?)
      ON CONFLICT(member,space) DO UPDATE SET status='pending',requested=excluded.requested,decided=NULL
      WHERE member_access_requests.status<>'pending'`,member.id,data.space,time(),member.id);
    return respond({permissions:await memberOwnPermissions(db,member.id)});
  }
  if (path === '/api/me') {
    await rateLimit(context, 'profile-edit', 10, member.id);
    const name = clip({ name: typeof data.name === 'string' ? data.name.normalize('NFKC') : null }, 'name', 1, 40);
    const bio = clip(data, 'bio', 0, 280);
    if (/\p{C}/u.test(name) || /[\p{Cc}\p{Cf}]/u.test(bio.replace(/[\n\r\t]/g, '')) ||
        !profileAvatars.includes(data.avatar)) fail(400, '请检查昵称、简介和头像。');
    await db.batch([
      db.stmt('UPDATE club_members SET name=? WHERE id=?', name, member.id),
      db.stmt(`INSERT INTO member_profiles(member,bio,avatar) VALUES (?,?,?)
        ON CONFLICT(member) DO UPDATE SET bio=excluded.bio,avatar=excluded.avatar`, member.id, bio, data.avatar),
    ]);
    return respond({ name, bio, avatar: data.avatar });
  }
  if (!['/api/me/bookmarks', '/api/me/read/start', '/api/me/read/finish'].includes(path)) fail(404, '找不到此操作。');
  if (typeof data.article !== 'string' || !/^[a-z0-9-]{1,90}$/.test(data.article)) fail(400, '文章编号无效。');
  const article = data.article;
  await rateLimit(context, 'profile-' + path, 30, member.id);
  if (path === '/api/me/bookmarks') {
    if (typeof data.saved !== 'boolean') fail(400, '收藏状态无效。');
    if (data.saved) {
      const result = await db.run(`INSERT INTO member_bookmarks(member,article,saved)
        SELECT ?,id,? FROM articles WHERE id=? AND published IS NOT NULL
        ON CONFLICT(member,article) DO NOTHING`, member.id, Date.now(), article);
      if (!result.meta.changes && !await db.first('SELECT id FROM articles WHERE id=? AND published IS NOT NULL', article)) {
        fail(404, '这篇文章目前不可阅读。');
      }
    } else await db.run('DELETE FROM member_bookmarks WHERE member=? AND article=?', member.id, article);
    return respond({ saved: data.saved });
  }
  if (path.endsWith('/start')) {
    const token = random(16);
    const timer = await db.first(`INSERT INTO member_read_timer(member,article,token,started)
      SELECT ?,a.id,?,? FROM articles a WHERE a.id=? AND a.published IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM member_xp WHERE member=? AND action='read' AND target=a.id)
      ON CONFLICT(member) DO UPDATE SET article=excluded.article,token=excluded.token,started=excluded.started
      RETURNING token`, member.id, token, time(), article, member.id);
    return respond({ token: timer?.token ?? null });
  }
  if (typeof data.token !== 'string' || !/^[a-f0-9]{32}$/.test(data.token)) fail(400, '阅读凭证无效。');
  const now = time();
  const [award] = await db.batch([
    memberXP(db, member.id, 'read', article, `EXISTS (
      SELECT 1 FROM member_read_timer t JOIN articles a ON a.id=t.article
      WHERE t.member=? AND t.article=? AND t.token=? AND t.started BETWEEN ? AND ?
      AND a.published IS NOT NULL)`, member.id, article, data.token, now - 1800, now - 30),
    db.stmt('DELETE FROM member_read_timer WHERE member=? AND token=? AND started<=?', member.id, data.token, now - 30),
  ]);
  return respond({ awarded: Boolean(award.meta.changes) });
}

async function memberControlChange(context, id, action, granted) {
  const {db}=context;
  if (!await session(context,'owner')) fail(403,'仅站长可以执行此操作。');
  if (!['adult','longtable','suspend','logout','decline-adult','decline-longtable'].includes(action) || typeof granted!=='boolean') fail(400,'无效的会员操作。');
  if (!await db.first("SELECT id FROM club_members WHERE id=? AND hash<>''",id)) fail(404,'找不到该会员账号。');
  const now=time(), statements=[];
  if (action.startsWith('decline-')) {
    const space=action.slice(8);
    const [result]=await db.batch([
      db.stmt("UPDATE member_access_requests SET status='declined',decided=? WHERE member=? AND space=? AND status='pending'",now,id,space),
      db.stmt('INSERT INTO member_permission_audit(member,action,granted,created) SELECT ?,?,0,? WHERE changes()>0',id,action,now)
    ]);
    if(!result.meta.changes)fail(409,'申请已处理，请刷新。');
    return;
  }
  const table={adult:'club_desire_access',longtable:'member_longtable_access',suspend:'member_suspensions'}[action];
  if (table) statements.push(granted ?
    db.stmt(`INSERT INTO ${table} VALUES (?,?) ON CONFLICT(member) DO NOTHING`,id,now) :
    db.stmt(`DELETE FROM ${table} WHERE member=?`,id));
  if (['adult','longtable'].includes(action)) statements.push(db.stmt(
    "UPDATE member_access_requests SET status=?,decided=? WHERE member=? AND space=?",
    granted?'approved':'revoked',now,id,action));
  if (action==='logout' || (action==='suspend' && granted)) statements.push(db.stmt("DELETE FROM sessions WHERE member=? AND kind='club'",id));
  statements.push(db.stmt('INSERT INTO member_permission_audit(member,action,granted,created) VALUES (?,?,?,?)',id,action,Number(granted),now));
  await db.batch(statements);
}

async function memberControlList(context) {
  if (!await session(context,'owner')) fail(403,'仅站长可以执行此操作。');
  const {db,url,send}=context;
  const detail=url.searchParams.get('member');
  if(detail!==null){
    const id=Number(detail);
    if(!Number.isSafeInteger(id)||id<=0)fail(400,'会员编号无效。');
    const audit=await db.all('SELECT action,granted,created FROM member_permission_audit WHERE member=? ORDER BY id DESC LIMIT 30',id);
    const requests=await db.all('SELECT space,status,requested,decided FROM member_access_requests WHERE member=? ORDER BY space',id);
    return send(json({audit,requests}),{privatePage:true});
  }
  const q=(url.searchParams.get('q')||'').trim().slice(0,40);
  const after=Number(url.searchParams.get('after')||0);
  if (!Number.isSafeInteger(after)||after<0) fail(400,'无效的分页参数。');
  const pending=url.searchParams.get('pending')==='1';
  const rows=await db.all(`SELECT m.id,m.handle,m.name,p.joined,
    EXISTS(SELECT 1 FROM club_desire_access a WHERE a.member=m.id) AS adult,
    EXISTS(SELECT 1 FROM member_longtable_access a WHERE a.member=m.id) AS longtable,
    EXISTS(SELECT 1 FROM member_suspensions a WHERE a.member=m.id) AS suspended,
    EXISTS(SELECT 1 FROM member_access_requests r WHERE r.member=m.id AND r.status='pending') AS pending,
    COALESCE((SELECT SUM(CASE action WHEN 'read' THEN 10 WHEN 'comment' THEN 20 WHEN 'publish' THEN 100 ELSE 0 END) FROM member_xp WHERE member=m.id),0) AS xp
    FROM club_members m LEFT JOIN member_profiles p ON p.member=m.id
    WHERE m.hash<>'' AND m.id>? AND (instr(lower(m.handle),lower(?))>0 OR instr(m.name,?)>0 OR ?='')
    AND (?=0 OR EXISTS(SELECT 1 FROM member_access_requests r WHERE r.member=m.id AND r.status='pending'))
    ORDER BY m.id LIMIT 51`,after,q,q,q,Number(pending));
  const members=rows.slice(0,50).map(row=>({...row,level:xpLevels.findLastIndex(([threshold])=>row.xp>=threshold)+1}));
  const stats=await db.first(`SELECT COUNT(*) AS total,
    SUM(EXISTS(SELECT 1 FROM club_desire_access a WHERE a.member=m.id)) AS adult,
    SUM(EXISTS(SELECT 1 FROM member_longtable_access a WHERE a.member=m.id)) AS longtable,
    SUM(EXISTS(SELECT 1 FROM member_suspensions a WHERE a.member=m.id)) AS suspended,
    SUM(EXISTS(SELECT 1 FROM member_access_requests a WHERE a.member=m.id AND a.status='pending')) AS pending
    FROM club_members m WHERE m.hash<>''`);
  return send(json({members,stats,next:rows.length>50?members.at(-1).id:null}),{privatePage:true});
}

async function memberControlPost(context,data) {
  if (!await session(context,'owner')) fail(403,'仅站长可以执行此操作。');
  if (!Number.isSafeInteger(data.id)||data.id<=0) fail(400,'会员编号无效。');
  if (['adult','longtable'].includes(data.action) && data.granted===true && data.ageVerified!==true) fail(400,'请先核验会员年满十八岁。');
  await rateLimit(context,'member-control',30);
  await memberControlChange(context,data.id,data.action,data.granted);
  return context.send(json({ok:true}),{privatePage:true});
}

const memberPermissionSQL=`SELECT EXISTS(SELECT 1 FROM club_desire_access WHERE member=?) AS adult,
    EXISTS(SELECT 1 FROM member_longtable_access WHERE member=?) AS longtable,
    (SELECT granted FROM member_permission_audit WHERE member=? AND action='adult' ORDER BY id DESC LIMIT 1) AS adultLast,
    (SELECT granted FROM member_permission_audit WHERE member=? AND action='longtable' ORDER BY id DESC LIMIT 1) AS longtableLast`;
const memberAccessRequestSQL='SELECT space,status FROM member_access_requests WHERE member=?';
async function memberOwnPermissions(db,id) {
  const [access,requests]=await db.batch([db.stmt(memberPermissionSQL,id,id,id,id),db.stmt(memberAccessRequestSQL,id)]);
  return memberPermissionStates(access.results[0],requests.results);
}
function memberPermissionStates(access,requests){
  return Object.fromEntries(['adult','longtable'].map(space=>{
    const request=requests.find(r=>r.space===space)?.status;
    const status=access[space]?'approved':request==='approved'?'revoked':request||(access[space+'Last']===0?'revoked':'unrequested');
    return [space,status];
  }));
}

async function memberNotes(db,member,params) {
  const id=params.get('id');
  if(id!==null){
    if(!/^[a-f0-9]{32}$/.test(id))fail(400,'手记编号无效。');
    const note=await db.first('SELECT id,title,body,created,updated,revision FROM member_notes WHERE member=? AND id=?',member,id);
    if(!note)fail(404,'找不到这篇手记。');
    return {note};
  }
  const raw=params.get('page')||'1';
  if(!/^[1-9][0-9]{0,1}$/.test(raw)||Number(raw)>10)fail(400,'页码无效。');
  const page=Number(raw);
  const [list,count]=await db.batch([
    db.stmt('SELECT id,title,substr(body,1,160) AS excerpt,created,updated,revision FROM member_notes WHERE member=? ORDER BY updated DESC,id DESC LIMIT 21 OFFSET ?',member,(page-1)*20),
    db.stmt('SELECT COUNT(*) AS total FROM member_notes WHERE member=?',member)
  ]);
  const rows=list.results;
  return {notes:rows.slice(0,20),page,more:rows.length>20,total:count.results[0].total};
}
async function memberNoteWrite(context,member,data) {
  const {db}=context;
  await rateLimit(context,'member-notes',30,member);
  const action=data.action;
  if(!['create','update','delete'].includes(action))fail(400,'无效的手记操作。');
  if(action!=='create'&&(!/^[a-f0-9]{32}$/.test(String(data.id))||!Number.isSafeInteger(data.revision)||data.revision<1))fail(400,'手记版本无效。');
  if(action==='delete'){
    const result=await db.run('DELETE FROM member_notes WHERE member=? AND id=? AND revision=?',member,data.id,data.revision);
    if(!result.meta.changes)fail(409,'手记已更新或不存在，请重新载入。');
    return {ok:true};
  }
  const title=clip(data,'title',1,120),body=clip(data,'body',0,12000);
  const now=time();
  if(action==='create'){
    const id=random(16);
    const note=await db.first(`INSERT INTO member_notes(id,member,title,body,created,updated)
      SELECT ?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM member_notes WHERE member=?)<200
      RETURNING id,title,body,created,updated,revision`,id,member,title,body,now,now,member);
    if(!note)fail(409,'手记已达到 200 篇上限。');
    return {note};
  }
  const note=await db.first(`UPDATE member_notes SET title=?,body=?,updated=?,revision=revision+1
    WHERE member=? AND id=? AND revision=? RETURNING id,title,body,created,updated,revision`,
    title,body,now,member,data.id,data.revision);
  if(!note)fail(409,'手记已更新或不存在，请保留文字并重新载入。');
  return {note};
}

async function memberReadingWrite(context,member,data) {
  const {db}=context;
  await rateLimit(context,'member-reading-history',30,member);
  if(typeof data.article!=='string'||! /^[a-z0-9-]{1,90}$/.test(data.article))fail(400,'文章编号无效。');
  const article=data.article,now=Date.now();
  if(data.action==='open'){
    let title,author;
    if(/^collection-[0-9a-f]{32}$/.test(article)){
      const entry=await libraryEditorialFull(db,article);
      title=entry.title;author=entry.thinker;
    }else{
      const row=await db.first("SELECT json_extract(published,'$.title') AS title,json_extract(published,'$.thinker') AS author FROM articles WHERE id=? AND published IS NOT NULL",article);
      if(!row)fail(404,'这篇文章目前不可阅读。');
      title=row.title;author=row.author;
    }
    const generation=random(16);
    const [result]=await db.batch([
      db.stmt(`INSERT INTO member_reading_history(member,article,title,author,opened,updated,generation)
      VALUES(?,?,?,?,?,?,?) ON CONFLICT(member,article) DO UPDATE SET title=excluded.title,author=excluded.author,
      updated=excluded.updated,generation=excluded.generation,sequence=0 RETURNING position,generation`,member,article,title||'',author||'',now,now,generation),
      db.stmt(`DELETE FROM member_reading_history WHERE member=? AND article IN
      (SELECT article FROM member_reading_history WHERE member=? ORDER BY updated DESC,article LIMIT -1 OFFSET 500)`,member,member)
    ]);
    return result.results[0];
  }
  if(data.action==='save'){
    if(typeof data.generation!=='string'||! /^[a-f0-9]{32}$/.test(data.generation)||!Number.isSafeInteger(data.sequence)||data.sequence<1||
      !Number.isInteger(data.position)||data.position<0||data.position>1000)fail(400,'阅读进度无效。');
    const result=await db.run(`UPDATE member_reading_history SET position=?,sequence=?,updated=?
      WHERE member=? AND article=? AND generation=? AND sequence<?`,data.position,data.sequence,now,member,article,data.generation,data.sequence);
    return {saved:Boolean(result.meta.changes)};
  }
  if(data.action==='remove'){
    await db.run('DELETE FROM member_reading_history WHERE member=? AND article=?',member,article);
    return {ok:true};
  }
  fail(400,'无效的阅读档案操作。');
}
async function memberReadingHistory(db,member,params) {
  const raw=params.get('page')||'1';
  if(!/^[1-9][0-9]?$/.test(raw)||Number(raw)>25)fail(400,'页码无效。');
  const page=Number(raw);
  await libraryInit(db);
  // Return only stored metadata of currently public articles. Never expose a withdrawn record's title.
  const historySQL=`SELECT h.article AS id,h.position,h.updated,h.opened,h.title,h.author
    FROM member_reading_history h
    WHERE h.member=? AND (
      EXISTS(SELECT 1 FROM articles a WHERE a.id=h.article AND a.published IS NOT NULL)
      OR EXISTS(SELECT 1 FROM library_items i JOIN library_sources s ON s.id=i.source
        WHERE substr(h.article,1,11)='collection-' AND i.id=substr(h.article,12) AND i.live IS NOT NULL AND i.stage='published' AND s.state<>'revoked' AND ${libraryPublicCapture})
    ) ORDER BY h.updated DESC,h.article LIMIT 21 OFFSET ?`;
  let rows,timeline=[];
  if(page===1){
    const [historyResult,notesResult]=await db.batch([
      db.stmt(historySQL,member,0),
      db.stmt('SELECT id,title,created,updated FROM member_notes WHERE member=? ORDER BY updated DESC,id LIMIT 20',member)
    ]);
    rows=historyResult.results;
    const notes=notesResult.results;
    timeline=[...rows.slice(0,20).map(r=>({kind:'reading',id:r.id,title:r.title,at:r.updated,position:r.position})),
      ...notes.map(n=>({kind:'note',id:n.id,title:n.title,at:n.updated*1000}))].sort((a,b)=>b.at-a.at).slice(0,20);
  }else rows=await db.all(historySQL,member,(page-1)*20);
  return {history:rows.slice(0,20),page,more:rows.length>20&&page<25,timeline};
}
