
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
const source=readFileSync(new URL('../deploy/pages/legacy-translation.js',import.meta.url),'utf8');
const ctx=vm.createContext({TextEncoder});
vm.runInContext(source+';globalThis.api={legacyPlan,legacyAssemble,legacyPieces,legacyRequestUnits,legacyStep,legacyRepairHints};',ctx);
const {legacyPlan,legacyAssemble,legacyPieces,legacyRequestUnits,legacyStep}=ctx.api;
const article=()=>({sections:[{heading:'原文 · A',body:'Erster Absatz.\n\nZweiter Absatz.'},{heading:'原注',body:'Eine Notiz.'},{heading:'导读',body:'编辑正文'}],content:{sections:[{heading:'原文 · A',blocks:[{type:'paragraph',text:'Erster Absatz.'}]},{heading:'原注',blocks:[{type:'paragraph',text:'Eine Notiz.'}]},{heading:'导读',blocks:[{type:'paragraph',text:'编辑正文'}]}]},sourceInfo:{sourceUrl:'https://example.org',sourceRights:'原著属公有领域'}});
test('source and notes preserved, complete pairing, no mutation',()=>{
 const a=article(),p=legacyPlan(a),before=JSON.stringify(a);
 assert.equal(p.units.length,3);
 assert.throws(()=>legacyAssemble(a,p,{0:'第一段'}),/不完整/);
 const b=legacyAssemble(a,p,{0:'第一段',1:'第二段',2:'一条注释'});
 assert.equal(JSON.stringify(a),before);
 assert.deepEqual(Array.from(b.sections,x=>x.heading),['原文 · A','中文译文 · A','原注','中文译文 · 原注','导读']);
 assert.equal(b.sections[1].body,'第一段\n\n第二段');
 assert.equal(b.content.sections[3].blocks[0].text,'一条注释');
 assert.throws(()=>legacyPlan(b),/已有译文/);
});
test('long paragraphs split without changing source and unknown rights fail closed',()=>{
 const p='Dies ist ein langer Satz. '.repeat(250);assert.equal(legacyPieces(p).join(''),p);
 const a=article();a.sourceInfo.sourceRights='未核实';assert.throws(()=>legacyPlan(a),/授权/);
});
test('queue unavailable does not invoke any model',async()=>{
 assert.equal(await legacyStep({first:async()=>null},{}),null);
});
test('migration zero-spend default, separate cap and shared ledger',()=>{
 const db=new DatabaseSync(':memory:');
 db.exec("CREATE TABLE articles(id TEXT PRIMARY KEY); CREATE TABLE ai_v2_spend(request TEXT PRIMARY KEY,month TEXT,model TEXT,reserved INTEGER,actual INTEGER,created INTEGER);");
 db.exec(readFileSync(new URL('../deploy/pages/migrations/017-legacy-translation.sql',import.meta.url),'utf8'));
 const put=db.prepare("INSERT INTO ai_v2_spend VALUES(?, '2026-11','deepseek-flash',?,NULL,0)");
 assert.throws(()=>put.run('legacy:zero',1),/legacy_translation_budget/);
 put.run('other',10);
 db.exec('UPDATE legacy_translation_settings SET enabled=1,budget_micro=100 WHERE id=1');
 put.run('legacy:a',60);assert.throws(()=>put.run('legacy:b',41),/legacy_translation_budget/);
 db.exec("UPDATE ai_v2_spend SET actual=40 WHERE request='legacy:a'");
 put.run('legacy:b',60);assert.throws(()=>put.run('legacy:c',1),/legacy_translation_budget/);
 db.exec('UPDATE legacy_translation_settings SET enabled=0 WHERE id=1');
 assert.throws(()=>put.run('legacy:paused',1),/legacy_translation_budget/);
 db.close();
});

test('larger first attempt packs small segments and backs off after output failure',()=>{
 const plan={units:Array.from({length:9},()=>({source:'a'.repeat(500)}))};
 const ids=plan.units.map((_,id)=>id);
 assert.equal(legacyRequestUnits(plan,ids,0).length,9);
 assert.equal(legacyRequestUnits(plan,ids,1).length,4);
 assert.equal(legacyRequestUnits(plan,ids,2).length,1);
});

test('repair hints preserve IDs, exact source boundary and bounded prior feedback',()=>{
 const plan={units:[{source:'vorher'},{source:'λόγος',continuesFromPrevious:true,continuesToNext:true},{source:'nachher'}]};
 const hints=ctx.api.legacyRepairHints(plan,[1],{1:{translation:'错'.repeat(800),reason:'遗漏否定'}});
 assert.equal(hints.length,1);assert.equal(hints[0].id,1);assert.equal(hints[0].language,'Ancient Greek');assert.equal(hints[0].previousSource,'vorher');assert.equal(hints[0].nextSource,'nachher');assert.equal(hints[0].previousTranslation.length,600);assert.equal(hints[0].reviewFeedback,'遗漏否定');assert.equal(plan.units[1].source,'λόγος');
});
