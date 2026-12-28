import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { composeWorker } from '../deploy/pages/worker-modules.mjs';

const root = new URL('../', import.meta.url);
const schema = async file => (await readFile(new URL('deploy/pages/migrations/' + file, root), 'utf8'))
  .split(/\n\n+/).map(statement => statement.trim()).filter(Boolean);

const document = (title, body) => '<!doctype html><html lang="en"><meta charset="utf-8">' +
  '<meta name="viewport" content="width=device-width, initial-scale=1">' +
  '<title>' + title + '</title><body>' + body + '</body></html>';
const source = {
  home: document('Aletheia Engine', '<h1>Aletheia Engine</h1><nav><a href="/library">Library</a> · <a href="/studio/library">Publishing operations</a> · <a href="/owner-login">Owner sign-in</a></nav>'),
  studio: await readFile(new URL('public/studio.html', root), 'utf8'),
  club: document('Member area', '<h1>Member area</h1><a href="/me">Account</a>'),
  profile: document('Account', '<h1>Account</h1>'),
  desire: document('Restricted collection', '<h1>Restricted collection</h1>'),
  profileSchema: await schema('001-member-profile.sql'),
  articleHistorySchema: await schema('002-article-history.sql'),
  memberPermissionSchema: await schema('099-member-permissions.sql'),
  memberNotesSchema: await schema('100-member-notes.sql'),
  memberReadingSchema: await schema('101-member-reading-history.sql'),
  articles: [],
  chapters: {},
  media: {},
};

const collector = spawnSync(process.execPath, ['deploy/pages/build-library-cron.mjs'], {
  cwd: root, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024,
});
if (collector.error) throw collector.error;
if (collector.status !== 0) throw new Error(collector.stderr || 'Collector build failed');

await Promise.all([
  mkdir(new URL('dist/', root), { recursive: true }),
  mkdir(new URL('dist-collector/', root), { recursive: true }),
]);
await cp(new URL('public/assets/', root), new URL('dist/assets/', root), { recursive: true });
await Promise.all([
  writeFile(new URL('dist/_worker.js', root), `const source = ${JSON.stringify(source)};\n${await composeWorker('pages')}\nexport default pagesWorker;\n`),
  writeFile(new URL('dist-collector/worker.mjs', root), collector.stdout),
  writeFile(new URL('dist/_routes.json', root), JSON.stringify({
    version: 1, include: ['/*'], exclude: ['/assets/*'],
  })),
]);
