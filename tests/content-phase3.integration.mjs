import assert from 'node:assert/strict';
import { test } from 'node:test';

// This suite runs only against Wrangler's disposable localhost D1.
const base = process.env.ALETHEIA_TEST_URL || 'http://localhost:8193';
const password = process.env.ALETHEIA_TEST_OWNER_PASSWORD || 'temporary owner password';
assert.ok(['localhost','127.0.0.1','[::1]'].includes(new URL(base).hostname));

async function api(path, data, cookie, status = 200) {
  const res = await fetch(base + path, {
    method: data === undefined ? 'GET' : 'POST',
    headers: {
      ...(cookie ? { cookie } : {}),
      ...(data === undefined ? {} : { origin: base, 'content-type': 'application/json' }),
    },
    body: data === undefined ? undefined : JSON.stringify(data),
  });
  const raw = await res.text();
  assert.equal(res.status, status, path + ': ' + raw.slice(0,400));
  return { data: res.headers.get('content-type')?.includes('application/json') && raw ? JSON.parse(raw) : raw,
    cookie: res.headers.get('set-cookie')?.split(';')[0] };
}

test('V4.1 publishing, canonical catalog and safe non-destructive history restore', async () => {
  const { cookie } = await api('/api/login', { password });
  const draft = {
    title: '第三阶段本地测试', thinker: '实验作者', era: '版本测试',
    readTime: '3 分钟', summary: '仅在隔离环境中使用的测试记录。',
    difficulty: '入门', module: 'psychoanalysis', template: 'paper',
    body: '## 第一章\n最初的内容与注释[^1]。\n\n[^1]: 来源备注\n\n@ 示例链接|https://example.org/reference',
    originalTitle: 'Test source', translator: '测试译者', edition: '测试版',
    sourceUrl: 'https://example.org/source',
    sourceRights: 'CC BY 4.0，仅用于本地自动化测试的虚拟授权字段。',
    tags: '意识、阅读', related: [], inSeries: false,
  };
  await api('/api/articles/history?id=bad-id', undefined, undefined, 401);
  await api('/api/articles/restore', { id: 'bad-id', revision: 1, version: 1 }, undefined, 401);
  // Existing V4 articles must never silently switch to the new renderer
  // when their draft is edited. Their live snapshot also stays in place.
  const existing = (await api('/api/articles', undefined, cookie)).data
    .find(entry => entry.published && !entry.article.content);
  assert.ok(existing, 'expected an existing classic article');
  const original = existing.article;
  const classic = (await api('/api/save', {
    id: original.id, revision: existing.revision,
    title: original.title, thinker: original.thinker, era: original.era,
    readTime: original.readTime, summary: original.summary,
    difficulty: original.difficulty, module: original.module,
    tags: (original.tags||[]).join('、'),
    related: original.related||[], inSeries: Boolean(original.series),
    body: original.sections.map(section =>
      (section.heading ? '## '+section.heading+'\\n' : '') + section.body).join('\\n\\n'),
  }, cookie)).data;
  assert.equal(classic.article.content,undefined,'Legacy article must not be auto-converted');
  assert.equal(classic.published,true);
  const saved = (await api('/api/save', draft, cookie)).data;
  const id = saved.article.id;
  assert.equal(saved.revision, 1);
  assert.equal(saved.article.content.version, 1);
  assert.equal(saved.article.content.sections[0].blocks[0].type, 'paragraph');
  assert.equal(saved.article.content.sections[0].blocks.at(-1).type, 'reference');
  assert.equal(saved.article.template, 'paper');
  assert.equal(saved.article.sourceInfo.translator, '测试译者');
  const publicBefore = (await api('/api/content/catalog?size=50')).data;
  assert.equal(publicBefore.items.some(x=>x.id===id),false,'Draft must not be exposed');
  const publish = (await api('/api/publish', {
    ...draft, id, revision: 1, body: '## 原文\nThe published argument stands on its own.\n\n## 中文译文\n已发布的新内容完整呈现了原论证。',
  },cookie)).data;
  assert.equal(publish.revision, 2);
  assert.equal(publish.published,true);
  const publicAfter = (await api('/api/content/catalog?module=psychoanalysis&size=50')).data;
  assert.ok(publicAfter.items.some(x=>x.id===id && x.kind==='article' && x.template==='paper'));
  const history = (await api('/api/articles/history?id='+id, undefined, cookie)).data;
  assert.deepEqual(history.map(x=>x.revision),[2,1]);
  assert.equal(history[0].action,'publish');
  const recovered = (await api('/api/articles/restore', {
    id, revision: 2, version: 1,
  },cookie)).data;
  assert.equal(recovered.revision,3);
  assert.equal(recovered.published,true,'Restoration must not replace the current live version');
  assert.match(recovered.article.sections[0].body,/最初的内容/);
  assert.equal(recovered.hasChanges,true);
  const afterRestore = (await api('/api/articles/history?id='+id,undefined,cookie)).data;
  assert.deepEqual(afterRestore.map(x=>x.revision),[3,2,1]);
  await api('/api/articles/restore',{id,revision:2,version:1},cookie,409);
  const withdrawn = (await api('/api/withdraw',{id,revision:3},cookie)).data;
  assert.equal(withdrawn.published,false);
  const publicWithdraw = (await api('/api/content/catalog?module=psychoanalysis&size=50')).data;
  assert.equal(publicWithdraw.items.some(x=>x.id===id),false);
  await api('/api/content/catalog?module=invalid',undefined,undefined,400);
  const broken = { ...draft, id, revision: 4, sourceRights:'' };
  await api('/api/publish',broken,cookie,400);
});
