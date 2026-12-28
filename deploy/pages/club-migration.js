// Explicit maintenance-only migration. Never runs as part of a production deployment.
const clubFreezeLegacy=[
  "CREATE TRIGGER IF NOT EXISTS club_freeze_topic_i BEFORE INSERT ON club_topics BEGIN SELECT RAISE(ABORT,'club migration'); END",
  "CREATE TRIGGER IF NOT EXISTS club_freeze_topic_u BEFORE UPDATE ON club_topics BEGIN SELECT RAISE(ABORT,'club migration'); END",
  "CREATE TRIGGER IF NOT EXISTS club_freeze_topic_d BEFORE DELETE ON club_topics BEGIN SELECT RAISE(ABORT,'club migration'); END",
  "CREATE TRIGGER IF NOT EXISTS club_freeze_reply_i BEFORE INSERT ON club_replies BEGIN SELECT RAISE(ABORT,'club migration'); END",
  "CREATE TRIGGER IF NOT EXISTS club_freeze_reply_u BEFORE UPDATE ON club_replies BEGIN SELECT RAISE(ABORT,'club migration'); END",
  "CREATE TRIGGER IF NOT EXISTS club_freeze_reply_d BEFORE DELETE ON club_replies BEGIN SELECT RAISE(ABORT,'club migration'); END",
  "CREATE TRIGGER IF NOT EXISTS club_freeze_feature_i BEFORE INSERT ON club_settings BEGIN SELECT RAISE(ABORT,'club migration'); END",
  "CREATE TRIGGER IF NOT EXISTS club_freeze_feature_u BEFORE UPDATE ON club_settings BEGIN SELECT RAISE(ABORT,'club migration'); END",
  "CREATE TRIGGER IF NOT EXISTS club_freeze_feature_d BEFORE DELETE ON club_settings BEGIN SELECT RAISE(ABORT,'club migration'); END"
];
async function clubMigration(context,data){
  await clubRequireOwner(context);
  const {db,env,reply}=context;
  const keys=await clubKeys(env), check=await clubKeyCheck(keys);
  const action=data.action;
  if(!['start','step','status','finalize'].includes(action))fail(400,'迁移操作无效。');
  if(action==='status'){
    const table=await db.first("SELECT name FROM sqlite_schema WHERE type='table' AND name='club_security_meta'");
    const state=table?await db.first('SELECT phase,cursor,key_check FROM club_security_meta WHERE id=1'):null;
    if(state&&!equals(state.key_check,check))fail(409,'迁移状态或密钥无效。');
    const legacy=await db.first("SELECT name FROM sqlite_schema WHERE type='table' AND name='club_topics'");
    const count=legacy?await db.first('SELECT (SELECT COUNT(*) FROM club_topics) AS topics,(SELECT COUNT(*) FROM club_replies) AS replies'):null;
    return reply({phase:state?.phase||'not_started',cursor:state?.cursor||0,legacy:count,environment:env.AI_COLLECTOR_PROFILE==='preview'?'preview':'production'});
  }
  if(action==='start'){
    await db.batch(clubSecureSchema.map(sql=>db.stmt(sql)));
    const current=await db.first('SELECT phase,key_check FROM club_security_meta WHERE id=1');
    if(!current)await db.batch([
      ...clubFreezeLegacy.map(sql=>db.stmt(sql)),
      db.stmt("INSERT INTO club_security_meta(id,phase,cursor,key_check) VALUES(1,'topics',0,?)",check)
    ]);
  }
  const meta=await db.first('SELECT phase,cursor,key_check FROM club_security_meta WHERE id=1');
  if(!meta||!equals(meta.key_check,check))fail(409,'迁移状态或密钥无效。');
  if(action==='status'||action==='start'||meta.phase==='ready')return reply({phase:meta.phase,cursor:meta.cursor});
  if(action==='finalize'){
    if(data.confirm!=='ERASE_LEGACY_AUTHORS'||meta.phase!=='verify')fail(409,'请先完成迁移和备份。');
    const counts=await db.first(`SELECT
      (SELECT COUNT(*) FROM club_topics) AS old_topics,(SELECT COUNT(*) FROM club_topics_v2) AS new_topics,
      (SELECT COUNT(*) FROM club_replies) AS old_replies,(SELECT COUNT(*) FROM club_replies_v2) AS new_replies,
      (SELECT COUNT(*) FROM member_xp WHERE action='comment' AND target NOT LIKE 'lt1:%') AS old_xp`);
    if(counts.old_topics!==counts.new_topics||counts.old_replies!==counts.new_replies||counts.old_xp!==0)fail(409,'迁移数量校验失败。');
    // Verify content and original numbering before atomic removal of plaintext tables.
    const mismatch=await db.first(`SELECT
      EXISTS(SELECT 1 FROM club_topics t LEFT JOIN club_topics_v2 n ON t.id=n.id
      WHERE n.id IS NULL OR t.title<>n.title OR t.body<>n.body OR t.created<>n.created OR t.hidden<>n.hidden OR n.kind<>CASE WHEN t.kind IN ('idea','question','discussion') THEN 'discussion' ELSE t.kind END)
      OR EXISTS(SELECT 1 FROM club_replies r LEFT JOIN club_replies_v2 n ON r.id=n.id
      WHERE n.id IS NULL OR r.topic<>n.topic OR r.body<>n.body OR r.created<>n.created OR r.hidden<>n.hidden) AS bad`);
    if(mismatch.bad)fail(409,'迁移内容校验失败。');
    await db.batch([
      db.stmt('INSERT INTO club_settings_v2(id,featured_topic) SELECT id,featured_topic FROM club_settings WHERE 1 ON CONFLICT(id) DO NOTHING'),
      db.stmt("DELETE FROM rate_limits WHERE kind='member-post'"),
      db.stmt('DROP TABLE club_settings'),db.stmt('DROP TABLE club_replies'),db.stmt('DROP TABLE club_topics'),
      db.stmt("UPDATE club_security_meta SET phase='ready',cursor=0 WHERE id=1 AND phase='verify'")
    ]);
    return reply({phase:'ready',topics:counts.new_topics,replies:counts.new_replies});
  }
  if(meta.phase==='verify')return reply({phase:'verify',cursor:meta.cursor});
  const cursor=meta.cursor;
  let rows, next, statements=[];
  if(meta.phase==='topics'){
    rows=await db.all('SELECT id,author,title,body,created,hidden,kind FROM club_topics WHERE id>? ORDER BY id LIMIT 10',cursor);next='replies';
    for(const r of rows){
      const alias=await clubAlias(keys,r.id,r.author), cipher=await clubEncrypt(keys,r.id,alias,r.author,'topic');
      statements.push(db.stmt('INSERT OR IGNORE INTO club_topics_v2(id,author_cipher,author_alias,title,body,created,hidden,kind) VALUES(?,?,?,?,?,?,?,?)',r.id,cipher,alias,r.title,r.body,r.created,r.hidden,clubKind(r.kind)||'discussion'));
      statements.push(db.stmt('INSERT OR IGNORE INTO club_topic_aliases(topic,alias,seat) VALUES(?,?,0)',r.id,alias));
      if(r.created>time()-3600)statements.push(db.stmt('INSERT OR IGNORE INTO club_write_events VALUES(?,?,?,?)','legacy-t:'+r.id,await clubActor(keys,r.author),'topic',r.created));
    }
  }else if(meta.phase==='replies'){
    rows=await db.all('SELECT id,topic,author,body,created,hidden FROM club_replies WHERE id>? ORDER BY id LIMIT 10',cursor);next='xp';
    for(const r of rows){
      const alias=await clubAlias(keys,r.topic,r.author), cipher=await clubEncrypt(keys,r.topic,alias,r.author,'reply');
      statements.push(db.stmt('INSERT OR IGNORE INTO club_topic_aliases(topic,alias,seat) SELECT ?,?,COALESCE(MAX(seat),0)+1 FROM club_topic_aliases WHERE topic=?',r.topic,alias,r.topic));
      statements.push(db.stmt('INSERT OR IGNORE INTO club_replies_v2(id,topic,author_cipher,author_alias,body,created,hidden) VALUES(?,?,?,?,?,?,?)',r.id,r.topic,cipher,alias,r.body,r.created,r.hidden));
      if(r.created>time()-3600)statements.push(db.stmt('INSERT OR IGNORE INTO club_write_events VALUES(?,?,?,?)','legacy-r:'+r.id,await clubActor(keys,r.author),'reply',r.created));
    }
  }else if(meta.phase==='xp'){
    rows=await db.all("SELECT rowid AS id,member,target,earned FROM member_xp WHERE action='comment' AND target NOT LIKE 'lt1:%' AND rowid>? ORDER BY rowid LIMIT 10",cursor);next='verify';
    for(const r of rows)statements.push(db.stmt("UPDATE member_xp SET target=?,earned=? WHERE rowid=? AND action='comment' AND target=?", 'lt1:'+await clubCommentXP(keys,r.target,r.member),r.earned-r.earned%86400,r.id,r.target));
  }else fail(409,'迁移阶段无效。');
  const phase=rows.length?meta.phase:next, after=rows.length?rows.at(-1).id:0;
  statements.push(db.stmt('UPDATE club_security_meta SET phase=?,cursor=? WHERE id=1 AND phase=? AND cursor=?',phase,after,meta.phase,cursor));
  await db.batch(statements);
  return reply({phase,cursor:after,processed:rows.length});
}
