import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {runInNewContext} from 'node:vm';
import {test} from 'node:test';
const worker=await readFile(new URL('../deploy/pages/worker.js',import.meta.url),'utf8');
const source=worker.slice(worker.indexOf('async function bodyJSON('),worker.indexOf('const isLibraryPath'));
const bodyJSON=runInNewContext(`class RequestError extends Error {}\nconst fail=(code,msg)=>{throw Object.assign(new RequestError(msg),{code})};\nconst parse=JSON.parse;\n${source}\nbodyJSON`,{TextDecoder});
test('V4.2.5 owner archive-only JSON allowance accepts a 3MB text while ordinary cap rejects it',async()=>{
  const make=()=>new Request('https://site.test/api/studio/library/archive-import',{method:'POST',body:JSON.stringify({manualText:'中'.repeat(999000)})});
  assert.equal((await bodyJSON(make(),6500000)).manualText.length,999000);
  await assert.rejects(bodyJSON(make(),850000),e=>e.code===413);
  const post=worker.slice(worker.indexOf('async function post('));
  assert.ok(post.indexOf("!await session(context, 'owner')")<post.indexOf("path === '/api/studio/library/archive-import' ? 6_500_000"));
});
