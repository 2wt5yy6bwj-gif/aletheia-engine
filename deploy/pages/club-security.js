// Long Table cryptography, access and throttling. No external dependencies.
const clubSecureSchema = [
  "CREATE TABLE IF NOT EXISTS club_security_meta (id INTEGER PRIMARY KEY CHECK(id=1), phase TEXT NOT NULL, cursor INTEGER NOT NULL DEFAULT 0, key_check TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS club_topics_v2 (id INTEGER PRIMARY KEY, author_cipher TEXT NOT NULL, author_alias TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL, hidden INTEGER NOT NULL DEFAULT 0, kind TEXT NOT NULL)",
  "CREATE TABLE IF NOT EXISTS club_replies_v2 (id INTEGER PRIMARY KEY AUTOINCREMENT, topic INTEGER NOT NULL REFERENCES club_topics_v2(id), author_cipher TEXT NOT NULL, author_alias TEXT NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL, hidden INTEGER NOT NULL DEFAULT 0)",
  "CREATE TABLE IF NOT EXISTS club_settings_v2 (id INTEGER PRIMARY KEY CHECK(id=1), featured_topic INTEGER NOT NULL REFERENCES club_topics_v2(id))",
  "CREATE TABLE IF NOT EXISTS club_topic_aliases (topic INTEGER NOT NULL REFERENCES club_topics_v2(id), alias TEXT NOT NULL, seat INTEGER NOT NULL, PRIMARY KEY(topic,alias), UNIQUE(topic,seat))",
  "CREATE TABLE IF NOT EXISTS club_write_events (event TEXT PRIMARY KEY, actor TEXT NOT NULL, kind TEXT NOT NULL, created INTEGER NOT NULL)",
  "CREATE INDEX IF NOT EXISTS club_write_window ON club_write_events(actor,kind,created)",
  "CREATE INDEX IF NOT EXISTS club_write_expiry ON club_write_events(created)",
  "CREATE INDEX IF NOT EXISTS club_reply_order_v2 ON club_replies_v2(topic,hidden,id)",
  "CREATE INDEX IF NOT EXISTS club_topic_order_v2 ON club_topics_v2(hidden,created DESC,id DESC)",
  "CREATE TABLE IF NOT EXISTS club_auth_attempts (event TEXT PRIMARY KEY, actor TEXT NOT NULL, created INTEGER NOT NULL, state TEXT NOT NULL DEFAULT 'pending')",
  "CREATE INDEX IF NOT EXISTS club_auth_window ON club_auth_attempts(actor,created)",
  "CREATE INDEX IF NOT EXISTS club_auth_expiry ON club_auth_attempts(created)"
];
const clubCryptoText = new TextEncoder();
const clubCryptoDecode = new TextDecoder('utf-8',{fatal:true});
const clubB64 = bytes => btoa(String.fromCharCode(...bytes)).replace(/=/g,'').replace(/\+/g,'-').replace(/\//g,'_');
function clubUnB64(value) {
  if(typeof value!=='string'||! /^[A-Za-z0-9_-]+$/.test(value)) throw Error('invalid encoding');
  return Uint8Array.from(atob(value.replace(/-/g,'+').replace(/_/g,'/')+'='.repeat((4-value.length%4)%4)),c=>c.charCodeAt(0));
}
async function clubKeys(env) {
  let raw;
  try {
    const key=env.AUDIT_KEY;
    if(typeof key!=='string') throw Error('missing key');
    raw=/^[0-9a-f]{64}$/i.test(key)?Uint8Array.from(key.match(/../g),x=>parseInt(x,16)):clubUnB64(key.replace(/=+$/,'').replace(/\+/g,'-').replace(/\//g,'_'));
    if(raw.length!==32) throw Error('invalid key size');
    const material=await crypto.subtle.importKey('raw',raw,'HKDF',false,['deriveKey']);
    const derive=(label,algorithm,usage)=>crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:clubCryptoText.encode('ALETHEIA/long-table/v1'),info:clubCryptoText.encode(label)},material,algorithm,false,usage);
    const [aes,alias,rate,xp]=await Promise.all([
      derive('author-encryption',{name:'AES-GCM',length:256},['encrypt','decrypt']),
      derive('thread-alias',{name:'HMAC',hash:'SHA-256',length:256},['sign']),
      derive('rate-limiting',{name:'HMAC',hash:'SHA-256',length:256},['sign']),
      derive('comment-xp',{name:'HMAC',hash:'SHA-256',length:256},['sign'])
    ]);
    return {aes,alias,rate,xp};
  } catch {fail(503,'长桌安全密钥尚未配置。');}
  finally{raw?.fill(0);}
}
async function clubMac(key,value){return hex(await crypto.subtle.sign('HMAC',key,clubCryptoText.encode(value)));}
const clubAlias=(keys,topic,member)=>clubMac(keys.alias,topic+':'+member);
const clubCommentXP=(keys,topic,member)=>clubMac(keys.xp,topic+':'+member);
const clubActor=(keys,member)=>clubMac(keys.rate,'post:'+member);
const clubKeyCheck=keys=>clubMac(keys.rate,'key-check:v1');
async function clubEncrypt(keys,topic,alias,member,kind){
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const ciphertext=new Uint8Array(await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:clubCryptoText.encode(kind+':'+topic+':'+alias),tagLength:128},keys.aes,clubCryptoText.encode(String(member))));
  const packed=new Uint8Array(iv.length+ciphertext.length);packed.set(iv);packed.set(ciphertext,iv.length);
  return 'v1.'+clubB64(packed);
}
async function clubDecrypt(keys,topic,alias,packed,kind){
  if(typeof packed!=='string'||!packed.startsWith('v1.'))throw Error('invalid encrypted record');
  const data=clubUnB64(packed.slice(3));if(data.length<29)throw Error('invalid encrypted record');
  const plain=await crypto.subtle.decrypt({name:'AES-GCM',iv:data.slice(0,12),additionalData:clubCryptoText.encode(kind+':'+topic+':'+alias),tagLength:128},keys.aes,data.slice(12));
  const member=Number(clubCryptoDecode.decode(plain));if(!Number.isSafeInteger(member)||member<=0)throw Error('invalid encrypted record');
  return member;
}
async function clubReady(context){
  const keys=await clubKeys(context.env);
  let meta;
  try {meta=await context.db.first('SELECT phase,key_check FROM club_security_meta WHERE id=1');}catch{fail(503,'长桌安全迁移尚未完成。');}
  if(meta?.phase!=='ready'||!equals(meta.key_check,await clubKeyCheck(keys)))fail(503,'长桌安全迁移尚未完成。');
  return keys;
}
const clubDate = value => new Date(value*1000).toISOString().slice(0,10);
function clubPublicEntry(entry){
  const item={created_date:clubDate(entry.created)};
  for(const key of ['id','title','kind','body','excerpt','featured','replies'])
    if(Object.hasOwn(entry,key))item[key]=entry[key];
  return item;
}
async function clubEntries(db,keys,rows,audit,topic){
  if(!audit||!rows.length)return rows.map(clubPublicEntry);
  const members=await Promise.all(rows.map((row,i)=>clubDecrypt(keys,topic??row.id,
    row.author_alias,row.author_cipher,topic&&i?'reply':'topic')));
  const ids=JSON.stringify([...new Set(members)]);
  const people=await db.all('SELECT id,name,handle FROM club_members WHERE id IN (SELECT value FROM json_each(?))',ids);
  const identities=new Map(people.map(({id,name,handle})=>[Number(id),{name,handle}]));
  return rows.map((row,i)=>{
    const identity=identities.get(Number(members[i]));
    if(!identity)throw Error('author lookup failed');
    return {...clubPublicEntry(row),...identity};
  });
}

// Fixed issuer and audience; never trust the injected header by itself.
const clubAccessCertCache=new Map();
async function clubVerifyAccess(request,env){
  const hostname=new URL(request.url).hostname;
  const diagnose=reason=>{if(env.ACCESS_DIAGNOSTICS==='true')console.warn('Access verification:',reason);return false;};
  if(env.ENV==='local'&&['localhost','127.0.0.1','[::1]'].includes(hostname))return true;
  const path=new URL(request.url).pathname;
  const strict=path==='/studio'||path.startsWith('/studio/')||path==='/api/studio'||path.startsWith('/api/studio/')||path==='/api/login'||path==='/owner-login';
  const jwt=request.headers.get('Cf-Access-Jwt-Assertion')||(!strict?request.headers.get('Cookie')?.match(/(?:^|;\s*)CF_Authorization=([A-Za-z0-9_.-]+)/)?.[1]:null);
  const issuer=typeof env.ACCESS_TEAM_DOMAIN==='string'?env.ACCESS_TEAM_DOMAIN.replace(/\/$/,''):'';
  const aud=env.ACCESS_AUD;
  if(!jwt)return diagnose('missing-assertion');
  if(jwt.length>12000||!/^https:\/\/[a-z0-9-]+\.cloudflareaccess\.com$/.test(issuer)||typeof aud!=='string'||!aud)return diagnose('configuration');
  try{
    const parts=jwt.split('.');if(parts.length!==3)return diagnose('format');
    const header=JSON.parse(clubCryptoDecode.decode(clubUnB64(parts[0])));
    const claims=JSON.parse(clubCryptoDecode.decode(clubUnB64(parts[1])));
    const now=time();
    if(header.alg!=='RS256'||typeof header.kid!=='string'||header.kid.length>200)return diagnose('algorithm');
    if(claims.iss!==issuer)return diagnose('issuer');
    if(!Array.isArray(claims.aud)||!claims.aud.includes(aud))return diagnose('audience');
    if(!Number.isSafeInteger(claims.exp)||claims.exp<=now)return diagnose('expiry');
    if(!Number.isSafeInteger(claims.iat)||claims.iat>now+60)return diagnose('issued-at');
    if(claims.nbf!==undefined&&(!Number.isSafeInteger(claims.nbf)||claims.nbf>now))return diagnose('not-before');
    if(claims.type!==undefined&&claims.type!=='app')return diagnose('token-type');
    let cached=clubAccessCertCache.get(issuer);
    if(!cached||cached.until<=now){
      const response=await fetch(issuer+'/cdn-cgi/access/certs',{redirect:'manual',signal:AbortSignal.timeout(5000)});
      if(response.status!==200)return diagnose('cert-response');
      const {keys}=await response.json();if(!Array.isArray(keys)||keys.length>20)return diagnose('cert-format');
      cached={keys,until:now+300};clubAccessCertCache.set(issuer,cached);
    }
    const jwk=cached.keys.find(k=>k.kid===header.kid&&k.kty==='RSA'&&(!k.alg||k.alg==='RS256'));
    if(!jwk)return diagnose('key-id');
    const key=await crypto.subtle.importKey('jwk',jwk,{name:'RSASSA-PKCS1-v1_5',hash:'SHA-256'},false,['verify']);
    const valid=await crypto.subtle.verify('RSASSA-PKCS1-v1_5',key,clubUnB64(parts[2]),clubCryptoText.encode(parts[0]+'.'+parts[1]));
    if(valid&&env.ACCESS_DIAGNOSTICS==='true')console.info('Access verification: verified');
    return valid||diagnose('signature');
  }catch{return diagnose('verification-exception');}
}
function clubAccessVerified(context){
  return context.accessVerification??=clubVerifyAccess(context.request,context.env);
}
async function clubRequireOwner(context){
  if(!await session(context,'owner'))fail(403,'禁止访问。');
}
async function clubAuthStart(context,data){
  const {db,env,request}=context;
  // Initialize only the bounded authentication table, including on existing DBs before migration.
  // In normal operation the migration has created these tables; bootstrap only for older databases.
  if(!await db.first("SELECT name FROM sqlite_schema WHERE type='table' AND name='club_auth_attempts'")) await db.batch(clubSecureSchema.slice(-3).map(sql=>db.stmt(sql)));
  const actor=await digest('club-auth:'+ (request.headers.get('CF-Connecting-IP')||'local'));
  const now=time(), event=random(16);
  const row=await db.first(`INSERT INTO club_auth_attempts(event,actor,created)
    SELECT ?,?,? WHERE (SELECT COUNT(*) FROM club_auth_attempts WHERE actor=? AND created>?)<5 RETURNING event`,event,actor,now,actor,now-300);
  if(!row)fail(429,'尝试次数过多，请五分钟后再试。');
  if(env.TURNSTILE_SECRET){
    const token=data.turnstileToken;
    if(typeof token!=='string'||!token||token.length>2048){await clubAuthFailure(context,{actor,event});fail(403,'请先完成人机验证。');}
    try{
      const body=new URLSearchParams({secret:env.TURNSTILE_SECRET,response:token});
      const ip=request.headers.get('CF-Connecting-IP');if(ip)body.set('remoteip',ip);
      const r=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{method:'POST',body,redirect:'manual',signal:AbortSignal.timeout(5000)});
      const result=await r.json();
      if(r.status!==200||result.success!==true||result.hostname!==new URL(request.url).hostname)fail(403,'人机验证失败。');
    }catch{await clubAuthFailure(context,{actor,event});fail(403,'人机验证失败。');}
  }
  return {actor,event,now};
}
async function clubAuthSuccess(context,attempt){
  await context.db.run("DELETE FROM club_auth_attempts WHERE actor=? AND (event=? OR (state='failed' AND created<=?))",attempt.actor,attempt.event,attempt.now);
}
async function clubAuthFailure(context,attempt){
  await context.db.run("UPDATE club_auth_attempts SET state='failed' WHERE actor=? AND event=?",attempt.actor,attempt.event);
}
function clubNewId(){const a=crypto.getRandomValues(new Uint8Array(6));return a.reduce((n,x)=>n*256+x,0)+1;}
function clubReserve(db,actor,kind,event,now,limit){
  return db.stmt(`INSERT INTO club_write_events(event,actor,kind,created)
    SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM club_write_events WHERE actor=? AND kind=? AND created>?)<?`,event,actor,kind,now,actor,kind,now-3600,limit);
}
