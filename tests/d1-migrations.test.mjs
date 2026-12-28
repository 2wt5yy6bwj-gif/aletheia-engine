import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

const files = ['0000-core-library-curation.sql', '001-member-profile.sql', '002-article-history.sql', '003-curation-quality.sql', '004-catalog-index.sql', '005-literature-discovery.sql', '006-originals-audit.sql', '007-auto-publication.sql','008-stability-checkpoints.sql'];
const scripts = await Promise.all(files.map(file =>
  readFile(new URL('../deploy/pages/migrations/' + file, import.meta.url), 'utf8')));
const tableNames = [
  'app_meta', 'articles', 'club_members', 'club_topics', 'club_replies',
  'club_settings', 'club_desire_access', 'desire_chapters', 'sessions',
  'rate_limits', 'library_sources', 'library_items', 'library_history',
  'library_home_features', 'curation_settings', 'curation_seen',
  'curation_runs', 'member_profiles', 'member_bookmarks', 'member_xp',
  'member_read_timer', 'article_history', 'curation_rejections', 'curation_discoveries', 'curation_discovery_runs', 'curation_failures',
  'publication_policy','publication_auto_history','publication_reviews','curation_checkpoints','publication_inspections',
];
const triggers = [
  'library_history_insert', 'library_history_update', 'library_replace_live',
  'library_home_unfeature', 'member_profile_on_registration',
  'article_history_insert', 'article_history_update',
];

function makeDB() {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys=ON');
  return db;
}
function apply(db) { for (const sql of scripts) db.exec(sql); }
const values = db => Object.fromEntries(
  db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all().map(x => [x.name, db.prepare('SELECT count(*) AS n FROM "' + x.name + '"').get().n]));

test('empty database gets all V4 core, library, curation and membership structures', () => {
  const db = makeDB();
  try {
    apply(db);
    for (const name of tableNames) {
      assert.ok(db.prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name=?").get(name), name);
    }
    for (const name of triggers) {
      assert.ok(db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND name=?").get(name), name);
    }
    assert.equal(db.prepare('SELECT enabled FROM curation_settings WHERE id=1').get().enabled, 0);
    assert.deepEqual({...db.prepare('SELECT enabled,sample_percent,adult_requires_review FROM publication_policy WHERE id=1').get()},{enabled:0,sample_percent:5,adult_requires_review:1});
    assert.ok(db.prepare("SELECT name FROM sqlite_schema WHERE type='index' AND name='library_items_public_scan'").get());
    assert.ok(db.prepare("SELECT name FROM sqlite_schema WHERE type='index' AND name='library_sources_publicdomain_imports'").get());
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { db.close(); }
});

test('reapplying the migration preserves existing content and curation configuration', () => {
  const db = makeDB();
  try {
    apply(db);
    db.prepare("INSERT INTO articles (id,draft,published) VALUES ('example','{}','{}')").run();
    db.prepare("INSERT INTO club_members (id,handle,name,salt,hash) VALUES (7,'reader','Reader','salt','hash')").run();
    db.prepare("UPDATE curation_settings SET enabled=1 WHERE id=1").run();
    db.prepare("INSERT INTO member_bookmarks(member,article,saved) VALUES (7,'example',1234)").run();
    const before = values(db);
    apply(db);
    assert.deepEqual(values(db), before);
    assert.equal(db.prepare('SELECT enabled FROM curation_settings WHERE id=1').get().enabled, 1);
    assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);
  } finally { db.close(); }
});

test('the baseline restores the missing preview trigger without modifying article rows', () => {
  const db = makeDB();
  try {
    apply(db);
    db.exec("INSERT INTO library_sources(id,url,evidence,rights,label,author,edition,topic) VALUES ('s','https://example.org/x','e','r','t','a','v','哲学')");
    db.exec("INSERT INTO library_items(id,source,fingerprint,draft,live,changed) VALUES ('i','s','h','{}','{}',1)");
    db.exec("INSERT INTO library_home_features(item,selected) VALUES ('i',1)");
    db.exec('DROP TRIGGER library_home_unfeature');
    const before = values(db);
    apply(db);
    assert.deepEqual(values(db), before);
    assert.ok(db.prepare("SELECT name FROM sqlite_schema WHERE type='trigger' AND name='library_home_unfeature'").get());
    db.exec("UPDATE library_items SET live=NULL,revision=2,stage='withdrawn' WHERE id='i'");
    assert.equal(db.prepare("SELECT count(*) AS n FROM library_home_features").get().n, 0);
    assert.equal(db.prepare("SELECT count(*) AS n FROM library_history WHERE item='i'").get().n, 2);
  } finally { db.close(); }
});

test('migrations contain no destructive schema statements', () => {
  for (const script of scripts) {
    const ddl = script.replace(/--[^\n]*/g, '').replace(/CREATE TRIGGER[\s\S]*?END;/gi, '');
    assert.doesNotMatch(ddl, /\b(?:DROP|TRUNCATE|REPLACE INTO|DELETE FROM|ALTER TABLE|UPDATE)\b/i);
  }
});

test('both environment configurations use different databases and the same migration source', async () => {
  const config = JSON.parse(await readFile(new URL('./fixtures/deployment-topology.json', import.meta.url), 'utf8'));
  const prod = config.env.production.d1_databases.find(x => x.binding === 'DB');
  const preview = config.env.preview.d1_databases.find(x => x.binding === 'DB');
  assert.ok(prod && preview);
  assert.notEqual(prod.database_id, preview.database_id);
  assert.equal(prod.migrations_dir, 'deploy/pages/migrations');
  assert.equal(preview.migrations_dir, prod.migrations_dir);
});
