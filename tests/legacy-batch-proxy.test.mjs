import {test} from 'node:test';
import assert from 'node:assert/strict';
import worker from '../dist/_worker.js';
const origin='https://engine.example';
const auth='Bearer '+'a'.repeat(64);
test('fixed production route, forwards only dedicated authorization; no cookie or arbitrary headers',async()=>{
 let called=0;const env={LEGACY_BATCH_HOST:"engine.example",LEGACY_COLLECTOR:{fetch:async r=>{called++;assert.equal(r.url,'https://collector.internal/internal/batch/status');assert.equal(r.headers.get('authorization'),auth);assert.equal(r.headers.get('cookie'),null);assert.equal(r.headers.get('x-target'),null);return new Response('{"ok":true}');}}};
 const r=await worker.fetch(new Request(origin+'/internal/batch/status',{headers:{authorization:auth,cookie:'private','x-target':'other'}}),env);
 assert.equal(r.status,200);assert.equal(r.headers.get('cache-control'),'no-store');assert.equal(called,1);
 for(const [url,status] of [[origin+'/internal/batch/status?x=1',401],['https://preview.engine.example/internal/batch/status',404],[origin+'/internal/batch/other',404]]){
  assert.equal((await worker.fetch(new Request(url,{headers:{authorization:auth}}),env)).status,status);
 }
 assert.equal((await worker.fetch(new Request(origin+'/internal/batch/status'),env)).status,401);
 assert.equal((await worker.fetch(new Request(origin+'/internal/batch/status',{headers:{authorization:auth}}),{...env,AI_COLLECTOR_PROFILE:'preview'})).status,404);
 assert.equal(called,1);
});
test('strict method and bounded request body; no fallback to public internet',async()=>{
 let called=0;const env={LEGACY_BATCH_HOST:"engine.example",LEGACY_COLLECTOR:{fetch:async r=>{called++;assert.equal(await r.text(),'{}');return new Response('{}');}}};
 const url=origin+'/internal/batch/step';
 assert.equal((await worker.fetch(new Request(url,{headers:{authorization:auth}}),env)).status,405);
 const send=body=>worker.fetch(new Request(url,{method:'POST',headers:{authorization:auth,'content-type':'application/json'},body}),env);
 assert.equal((await send('x'.repeat(1025))).status,413);
 assert.equal((await send('{}')).status,200);assert.equal(called,1);
 assert.equal((await worker.fetch(new Request(url,{method:'POST',headers:{authorization:auth,'content-type':'application/json'},body:'{}'}),{LEGACY_BATCH_HOST:"engine.example",LEGACY_COLLECTOR:{fetch:async()=>{throw Error('private error');}}})).status,503);
});
