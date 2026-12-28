import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
const read=f=>readFileSync(new URL('../'+f,import.meta.url),'utf8');
const code=['public/assets/content.js','deploy/pages/vendor/saxes.js','deploy/pages/library.js','deploy/pages/curation.js','deploy/pages/auto-publication.js','deploy/pages/quality.js','deploy/pages/discovery.js'].map(read).join('\n');
function setup(){
 const calls=[];
 const api=runInNewContext(code+`
 v2ReviewEditorial=async(_db,_env,_ctx,role,prompt,data)=>respond(role,prompt,data);
 ({v2Screen,v2RedReview,v2PackRedEvidence,v2UnpackRedEvidence,v2EvidenceChoices,v2PaidInputBound,v2PaidMessages,v2EditorialPrompt,curationParseXML})
 `,{TextEncoder,URL,respond:(role,prompt,data)=>{
  calls.push({role,prompt,data});
  if(role==='lite')return {implicit_proposition:'本文讨论主体怎样理解欲望中的伦理及经验',anchor:'desire',fit:8,advertising:0,relevant:true};
  if(role==='blue')return {fatal:false,reason:'这篇文章的思想论证足以纳入双重来源审核'};
  if(!data.pools)return {shape:'unchanged'};
  const valid=pool=>data.pools[pool].find(id=>data.fragments[id].length>=24);
  return {depth:7,argument:7,completeness:7,tone:7,confidence:.96,reason:'这篇论文结合两条思想线索，提供了足够清楚而连贯的哲学论证与原文依据。',evidenceId:valid('excerpt'),abstractId:valid('abstract'),bodyId:valid('firstEight')};
 }});
 return {api,calls};
}
const env={AI_V2_EDITORIAL_PROVIDER:'deepseek',AI_V2_RELAXED_EDITORIAL:'true',AI_V2_SCOPE_EVIDENCE:'false'};
const bound=(api,call)=>api.v2PaidInputBound(api.v2PaidMessages(api.v2EditorialPrompt(call.prompt),call.data));
const base='Language, desire and philosophy reveal a structure of subjectivity across the essays. ';
const paragraph=Array.from({length:14},(_,i)=>`Section ${i}. ${base.repeat(20)}`);
const work={title:'Philosophy and the subject of desire',abstract:'The opening abstract establishes a separately traceable claim on ethical interpretation. '.repeat(8)};
test('packed evidence reconstructs every ordered pool, with no cross-pool quote substitution',()=>{
 const {api}=setup();
 const units=paragraph.map(text=>({text}));
 const regions=[paragraph[0],paragraph[8],paragraph[13]];
 const data=api.v2PackRedEvidence(regions,work,units,[],3900);
 const cmp=(p,s)=>assert.deepEqual([...data.pools[p]].map(id=>data.fragments[id]),[...api.v2EvidenceChoices(s)]);
 cmp('excerpt',regions);cmp('abstract',[work.abstract]);cmp('firstEight',paragraph.slice(0,8));
 const abs=data.pools.abstract[0],body=data.pools.firstEight.find(i=>data.fragments[i].length>=24);
 assert.equal(api.v2UnpackRedEvidence({evidenceId:body,abstractId:abs,bodyId:abs},data).bodyEvidence,null);
 assert.equal(api.v2UnpackRedEvidence({evidenceId:body,abstractId:String(abs),bodyId:body},data).abstractEvidence,null);
 assert.equal(api.v2UnpackRedEvidence({bodyId:body},data).bodyEvidence,data.fragments[body]);
});
test('ordinary DeepSeek and other providers keep their original shape, oversize cannot incur a call',async()=>{
 const {api,calls}=setup();
 const units=paragraph.map(text=>({text}));
 const simple={excerpt:'short',abstract:work.abstract,firstEight:base,examples:[],word_count:12};
 // Stub returns only after recording payload; short and other providers use old shape.
 assert.equal((await api.v2RedReview({},env,null,'short prompt',simple,[base],work,units)).shape,'unchanged');
 assert.equal(calls.length,1);assert.equal(calls[0].data,simple);
 const huge={...simple,examples:[{excerpt:'哲'.repeat(20000)}]};
 await assert.rejects(api.v2RedReview({},env,null,'short prompt',huge,[base],work,units),/主审证据去重后仍超/);
 assert.equal(calls.length,1);
 assert.equal((await api.v2RedReview({},{AI_V2_EDITORIAL_PROVIDER:'gemini'},null,'short prompt',huge,[base],work,units)).shape,'unchanged');
 assert.equal(calls[1].data,huge);
});
test('full editorial path preserves independent blue review for a long gray candidate',async()=>{
 const {api,calls}=setup();
 const units=paragraph.map(text=>({kind:'p',text}));
 const outcome=await api.v2Screen({all:async()=>[]},env,work,units,true);
 assert.equal(outcome.status,'accepted');
 assert.deepEqual(calls.map(c=>c.role),['lite','red','blue']);
 assert.ok(calls[1].data.pools);
 assert.ok(bound(api,calls[1])<=36000);
 assert.equal(calls[2].data.excerpt.length>19000,true);
});
if(process.env.ALETHEIA_EDITORIAL_JATS==='1')test('real MDPI JATS reproduces the input guard and passes it with the same source',async()=>{
 const {api,calls}=setup();
 const w=JSON.parse(read('fixtures/wang-work.json'));
 const f=api.curationParseXML(read('fixtures/philosophies-10-00131.xml'),w);
 assert.equal(f.reason,undefined);assert.equal(f.units.length,32);
 const original=JSON.stringify(f);
 const old=setup();
 await old.api.v2Screen({all:async()=>[]},{...env,AI_V2_EDITORIAL_PROVIDER:'gemini'},w,f.units,true);
 const outcome=await api.v2Screen({all:async()=>[]},env,w,f.units,true);
 assert.equal(outcome.status,'accepted');
 assert.deepEqual(calls.map(c=>c.role),['lite','red','blue']);
 assert.equal(old.calls[1].role,'red');assert.equal(calls[1].role,'red');
 assert.equal(bound(old.api,old.calls[1]),36746);
 assert.ok(bound(api,calls[1])<=36000);assert.equal(JSON.stringify(f),original);
 assert.equal(calls.length>=2,true);
 console.log('Real JATS input bound:',bound(old.api,old.calls[1]),'->',bound(api,calls[1]));
});

function scopeSetup(red,blue={fatal:false,reason:'独立复核确认是本馆主题，原文可读，未发现销售宣传。'},lite=null){
 const calls=[];
 const api=runInNewContext((process.env.ALETHEIA_TEST_WORKER?readFileSync(process.env.ALETHEIA_TEST_WORKER,'utf8').replace('export default {','const testWorkerEntry = {'):code)+`
 v2ReviewEditorial=async(_db,_env,_ctx,role,prompt,data)=>mockScopeReview(role,prompt,data);
 ({v2Screen,v2EditorialAccepted,qualityInspection,qualityScopeEvidence,curationParseXML,autoEvaluate})
 `,{TextEncoder,URL,mockScopeReview:(role,prompt,data)=>{
  calls.push({role,prompt,data});
  if(role==='lite')return lite??{implicit_proposition:'本文讨论主体怎样理解欲望中的伦理及经验',anchor:'desire',fit:8,advertising:0,relevant:true};
  if(role==='blue')return blue;
  return typeof red==='function'?red(data):red;
 }});
 return {api,calls};
}
const scopeEnv={...env,AI_V2_SCOPE_EVIDENCE:'true'};
const sampleText='A sustained analysis of desire can clarify the conceptual relation of self and recognition. ';
const draftWork={title:'Selfhood in philosophy and psychoanalysis',abstract:'This paper examines how selfhood depends on recognition, against a philosophy of isolated desire. '.repeat(3)};
const draftUnits=Array.from({length:4},()=>({kind:'p',text:sampleText.repeat(9)}));
const proof={reason:'这段引文表明文章的核心论题是主体如何在欲望与承认的关系中形成。',evidence:sampleText.trim(),abstractEvidence:draftWork.abstract.trim().split('. ')[0]+'.',bodyEvidence:sampleText.trim()};
test('scope-only review admits grounded on-topic writing without confidence or merit scores',async()=>{
 for(const red of [proof,{...proof,confidence:0.01,depth:1,argument:1,completeness:1,tone:1}]){
  const {api,calls}=scopeSetup(red);
  const out=await api.v2Screen({},scopeEnv,draftWork,draftUnits);
  assert.equal(out.status,'accepted',JSON.stringify(out));
  assert.equal(out.quality.policy,'scope-evidence-v1');
  assert.equal(out.score,undefined);
  assert.equal(out.quality.confidence,undefined);
  assert.ok(api.v2EditorialAccepted(out));
  assert.equal(api.v2EditorialAccepted({...out,blue:null}),false);
  assert.deepEqual(calls.map(c=>c.role),['lite','red','blue']);
 }
});
test('scope-only review still blocks wrong quotes, duplicate excerpts, unrelated themes and promotion',async()=>{
 for(const red of [{...proof,bodyEvidence:'This quotation does not occur in the actual source.'},{...proof,bodyEvidence:proof.abstractEvidence},{...proof,evidence:'An invented quote not in the sample statement.'}]){
  const {api}=scopeSetup(red);
  assert.equal((await api.v2Screen({},scopeEnv,draftWork,draftUnits)).status,'rejected');
 }
 for(const fields of [{fit:2,relevant:false},{advertising:10}]){
  const {api,calls}=scopeSetup(proof,undefined,{implicit_proposition:'该文没有以馆藏相关主题作为中心问题',anchor:'desire',fit:8,advertising:0,relevant:true,...fields});
  assert.equal((await api.v2Screen({},scopeEnv,draftWork,draftUnits)).status,'rejected');
  assert.equal(calls.length,1);
 }
 const {api}=scopeSetup(proof,{fatal:true,reason:'这是明确的销售宣传，不属于我们的专题范围。'});
 assert.equal((await api.v2Screen({},scopeEnv,draftWork,draftUnits)).status,'rejected');
});
test('scope receipt is rechecked at publication with intact rights and translation gates',()=>{
 const {api}=scopeSetup(proof);
 const quality=api.qualityScopeEvidence(draftWork,draftUnits,{...proof,relevant:true,topic:'哲学'});
 const p='本论文梳理主体在欲望与他人承认中形成，并探讨论证中的哲学传统。'.repeat(18);
 const license='https://creativecommons.org/licenses/by/4.0/';
 const doc={title:'主体与欲望',summary:'关于承认与主体的哲学研究',body:p,template:'paper',curated:true,collectionVersion:2,
  acquisition:{provider:'Europe PMC',pmcid:'PMC1234',xmlURL:'https://pmc.ncbi.nlm.nih.gov/articles/PMC1234/',license,moderation:'ordinary',translation:'machine',original:{...draftWork,body:draftUnits.map(u=>u.text).join('\n')},quality,
  translationQA:{version:1,passed:true,checkedUnits:4},fidelity:{requiresReview:false,unrenderableMedia:0,originalUnits:4,appendices:0}}};
 const row={stage:'pending',live:null,state:'active',url:'https://europepmc.org/articles/PMC1234',evidence:license,rights:'CC BY · 已核对'};
 assert.equal(api.autoEvaluate({doc,row}).ok,true);
 assert.equal(api.autoEvaluate({doc,row:{...row,evidence:'https://example.org/no-rights'}}).ok,false);
 for(const acquisition of [{...doc.acquisition,translationQA:{version:1,passed:false}},{...doc.acquisition,fidelity:{requiresReview:true}},{...doc.acquisition,quality:{...quality,bodyEvidence:'An invented quote never present in the original document.'}}])
  assert.equal(api.autoEvaluate({doc:{...doc,acquisition},row}).ok,false);
});
if(process.env.ALETHEIA_EDITORIAL_JATS==='1')test('archived 0.72 evidence validates against the exact public JATS without rerunning',async()=>{
 const saved=JSON.parse(read('fixtures/wang-review.json'));
 const {api}=scopeSetup(saved.red,saved.blue,saved.lite);
 const w=JSON.parse(read('fixtures/wang-work.json'));
 const f=api.curationParseXML(read('fixtures/philosophies-10-00131.xml'),w);
 assert.equal(f.reason,undefined);
 const result=await api.v2Screen({},scopeEnv,w,f.units,true);
 assert.equal(result.status,'accepted',JSON.stringify(result));
 assert.equal(saved.red.confidence,.72);
 assert.equal(result.quality.confidence,undefined);
});
