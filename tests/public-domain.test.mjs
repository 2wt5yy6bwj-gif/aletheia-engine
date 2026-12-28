import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {DatabaseSync} from 'node:sqlite';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
const root=new URL('../',import.meta.url);
const load=path=>readFile(new URL(path,root),'utf8');
const source=await load('deploy/pages/public-domain.js');
const quality=await load('deploy/pages/quality.js');
const schema=await load('deploy/pages/migrations/0000-core-library-curation.sql');
const catalog={id:75333,title:'On Dreams',authors:[{name:'Freud, Sigmund'}],languages:['en'],copyright:false,
  formats:{'text/plain; charset=utf-8':'https://www.gutenberg.org/cache/epub/75333/pg75333.txt'}};
const rawBody='CHAPTER I\n\n'+('This is a psychoanalytic dream and unconscious theory footnote [1].\n\n'.repeat(1700)) + '\nEND';
const text=`Header and preface\n*** START OF THE PROJECT GUTENBERG EBOOK ON DREAMS ***\n${rawBody}\n*** END OF THE PROJECT GUTENBERG EBOOK ON DREAMS ***\nLICENSE FOOTER`;
function harness(variant={},download=text,allow=true){
  const sq=new DatabaseSync(':memory:');sq.exec(schema);
  const database={
    stmt:(sql,...args)=>({sql,args}),
    first:async(sql,...args)=>sq.prepare(sql).get(...args),
    all:async(sql,...args)=>sq.prepare(sql).all(...args),
    run:async(sql,...args)=>({meta:{changes:sq.prepare(sql).run(...args).changes}}),
    batch:async(stmts)=>{sq.exec('BEGIN');try{for(const s of stmts)sq.prepare(s.sql).run(...s.args);sq.exec('COMMIT');}catch(e){sq.exec('ROLLBACK');throw e;}},
  };
  const hostCalls=[];
  const curationDownload=async url=>{hostCalls.push(String(url));if(url.hostname!=='gutendex.com')throw Error('untrusted host');return JSON.stringify({...catalog,...variant});};
  const libraryDownload=async url=>{hostCalls.push(String(url));return url.pathname==='/robots.txt'?{status:200,text:'User-agent: *\nAllow: /'}:{status:200,text:download};};
  const digest=async value=>createHash('sha256').update(value).digest('hex');
  const cleanLibraryText=value=>value.normalize('NFC').replace(/\r\n?/g,'\n').replace(/[ \t]+$/gm,'').replace(/\n{3,}/g,'\n\n').trim();
  const context={URL,Number,Map,Set,TextEncoder,Date,console,cleanLibraryText,
    curationDownload,libraryDownload,libraryRobotsAllows:()=>typeof allow==='function'?allow():allow,digest,random:()=>'',json:JSON.stringify,time:()=>12345,
    fail:(code,message)=>{throw Object.assign(new Error(message),{code})}};
  const api=runInNewContext(quality+'\n'+source+'\n({originalTextURL,originalBookMetadata,originalExtract,originalSplit,originalImport,qualityInspection})',context);
  return{sq,api,database,hostCalls};
}
test('allowlist, copyright, author and format restrictions protect source selection',()=>{
  const{api,sq}=harness();
  assert.equal(api.originalTextURL('http://www.gutenberg.org/cache/epub/75333/pg75333.txt',75333),null);
  assert.equal(api.originalTextURL('https://evil.test/cache/epub/75333/pg75333.txt',75333),null);
  assert.equal(api.originalTextURL('https://www.gutenberg.org/cache/epub/75332/pg75332.txt',75333),null);
  assert.ok(api.originalTextURL(catalog.formats['text/plain; charset=utf-8'],75333));
  assert.ok(api.originalBookMetadata(catalog));
  assert.equal(api.originalBookMetadata({...catalog,copyright:true}),null);
  assert.equal(api.originalBookMetadata({...catalog,authors:[{name:'Smith, Other'}]}),null);
  assert.equal(api.originalBookMetadata({...catalog,id:10}),null);
  sq.close();
});
test('original boundaries are required; content is preserved byte-for-byte after normalized framing',()=>{
  const{api,sq}=harness();
  assert.throws(()=>api.originalExtract('First page and nothing else'),/正文边界/);
  const body=api.originalExtract(text);
  const sections=api.originalSplit(body,5000);
  assert.ok(sections.length>5);
  assert.equal(sections.join(''),body);
  assert.ok(body.includes('CHAPTER I'));
  assert.ok(body.includes('[1]'));
  assert.ok(!body.includes('LICENSE FOOTER'));
  sq.close();
});
test('owner consent is required, imported complete text is private, idempotent and no short translated summary can publish',async()=>{
  const{api,sq,database,hostCalls}=harness();
  await assert.rejects(api.originalImport(database,{id:75333,confirmed:false,territory:'worldwide',translationRights:'on'}),/核实原版/);
  assert.equal(sq.prepare('SELECT COUNT(*) n FROM library_items').get().n,0);
  const result=await api.originalImport(database,{id:75333,confirmed:true,territory:'worldwide',translationRights:'on'});
  assert.match(result.result,/仍为待审/);
  const rows=sq.prepare('SELECT i.draft,i.live,i.stage,s.rights,s.url FROM library_items i JOIN library_sources s ON i.source=s.id ORDER BY s.edition').all();
  assert.ok(rows.length>=2);
  assert.ok(rows.every(r=>!r.live && r.stage==='pending'));
  const docs=rows.map(r=>JSON.parse(r.draft));
  assert.equal(docs.reduce((sum,d)=>sum+d.acquisition.original.body.length,0),api.originalExtract(text).length);
  assert.ok(docs.every(d=>d.acquisition.translation==='manual'));
  assert.ok(docs.every(d=>!api.qualityInspection(d).ok));
  assert.ok(docs.every(d=>!d.body));
  assert.equal(hostCalls.length,3);
  await api.originalImport(database,{id:75333,confirmed:true,territory:'worldwide',translationRights:'on'});
  assert.equal(sq.prepare('SELECT COUNT(*) n FROM library_items').get().n,rows.length);
  sq.close();
});
test('no partial records survive source failures or a protected edition mismatch',async()=>{
  const wrong=harness({copyright:true});
  await assert.rejects(wrong.api.originalImport(wrong.database,{id:75333,confirmed:true,territory:'worldwide',translationRights:'on'}),/元数据/);
  assert.equal(wrong.sq.prepare('SELECT COUNT(*) n FROM library_items').get().n,0);
  wrong.sq.close();
  const missing=harness({},'partial book missing markers');
  await assert.rejects(missing.api.originalImport(missing.database,{id:75333,confirmed:true,territory:'worldwide',translationRights:'on'}),/正文边界/);
  assert.equal(missing.sq.prepare('SELECT COUNT(*) n FROM library_items').get().n,0);
  missing.sq.close();
});

test('V4.2.5 manual edition mismatch or modified official text is refused',async()=>{
  const {api,sq,database}=harness();
  const consent={id:75333,confirmed:true,territory:'worldwide',translationRights:'on'};
  await assert.rejects(api.originalImport(database,{...consent,manualText:text.replaceAll('ON DREAMS','OTHER BOOK')}),/目录不一致/);
  await assert.rejects(api.originalImport(database,{...consent,manualText:text.replace('CHAPTER I','CHAPTER II')}),/SHA-256 不一致/);
  assert.equal(sq.prepare('SELECT count(*) n FROM library_items').get().n,0);
  sq.close();
});

test('V4.2.5 blocked official access leaves pasted text quarantined, verified reimport preserves edits',async()=>{
  let allow=false; const {api,sq,database}=harness({},text,()=>allow);
  const consent={id:75333,confirmed:true,territory:'worldwide',translationRights:'on'};
  await api.originalImport(database,{...consent,manualText:text});
  let row=sq.prepare('SELECT * FROM library_items LIMIT 1').get(); let doc=JSON.parse(row.draft);
  assert.equal(doc.acquisition.sourceVerification,'manual-unverified');
  assert.ok(api.qualityInspection(doc).issues.some(x=>x.includes('独立校验')));
  doc.title='站长修改的题名';
  sq.prepare('UPDATE library_items SET draft=?,revision=revision+1 WHERE id=?').run(JSON.stringify(doc),row.id);
  allow=true; await api.originalImport(database,consent);
  row=sq.prepare('SELECT * FROM library_items WHERE id=?').get(row.id);doc=JSON.parse(row.draft);
  assert.equal(doc.acquisition.sourceVerification,'official-match');
  assert.equal(doc.title,'站长修改的题名');assert.equal(row.stage,'pending');assert.equal(row.live,null);
  sq.close();
});
