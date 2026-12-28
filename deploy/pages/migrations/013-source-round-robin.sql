-- V4.3.4 unified catalog scheduler. Additive; existing article sources stay unchanged.
CREATE TABLE IF NOT EXISTS library_source_config (
 id TEXT PRIMARY KEY,label TEXT NOT NULL,endpoint TEXT,adapter TEXT NOT NULL,
 license_mode TEXT NOT NULL CHECK(license_mode IN ('full_text','digest')),
 language TEXT NOT NULL DEFAULT 'en',topic TEXT NOT NULL DEFAULT 'philosophy',
 state TEXT NOT NULL DEFAULT 'reserved' CHECK(state IN ('active','paused','reserved')),
 poll_interval_hours INTEGER NOT NULL DEFAULT 24 CHECK(poll_interval_hours BETWEEN 24 AND 168),
 accept_rate REAL CHECK(accept_rate IS NULL OR accept_rate BETWEEN 0 AND 1),
 sample_count INTEGER NOT NULL DEFAULT 0 CHECK(sample_count BETWEEN 0 AND 20),
 last_checked INTEGER NOT NULL DEFAULT 0,next_poll INTEGER NOT NULL DEFAULT 0,
 lease_token TEXT,lease_until INTEGER NOT NULL DEFAULT 0,failure_count INTEGER NOT NULL DEFAULT 0,last_error TEXT NOT NULL DEFAULT '',
 CHECK(state<>'active' OR endpoint IS NOT NULL)
);
CREATE INDEX IF NOT EXISTS library_source_config_due ON library_source_config(state,last_checked,id);
INSERT OR IGNORE INTO library_source_config(id,label,endpoint,adapter,license_mode,language,state) VALUES
 ('doaj','DOAJ','https://doaj.org/api/search/articles/','doaj','full_text','en','active'),
 ('pdr','The Public Domain Review','https://publicdomainreview.org/rss.xml','rss','full_text','en','paused'),
 ('philarchive','PhilArchive',NULL,'oai','full_text','en','reserved'),
 ('standard-ebooks','Standard Ebooks',NULL,'atom','full_text','en','reserved'),
 ('ergo','Ergo',NULL,'api','full_text','en','reserved'),
 ('openedition','OpenEdition Journals','https://metadata.openedition.org/oai','oai','full_text','mul','reserved'),
 ('free-associations','Free Associations',NULL,'oai','full_text','en','reserved'),
 ('psyarxiv','PsyArXiv',NULL,'osf','full_text','en','reserved'),
 ('socarxiv','SocArXiv',NULL,'osf','full_text','en','reserved'),
 ('ohp','Open Humanities Press',NULL,'api','full_text','en','reserved'),
 ('hal-shs','HAL-SHS',NULL,'api','full_text','mul','reserved'),
 ('wikisource','Wikisource',NULL,'mediawiki','full_text','mul','reserved'),
 ('internet-archive','Internet Archive',NULL,'api','full_text','mul','reserved'),
 ('gutenberg','Project Gutenberg','https://gutendex.com/books/','gutenberg','full_text','mul','paused'),
 ('europe-pmc','Europe PMC','https://www.ebi.ac.uk/europepmc/webservices/rest/search','pmc','full_text','en','active'),
 ('aeon','Aeon','https://aeon.co/feed.rss','rss','digest','en','paused'),
 ('psyche','Psyche','https://psyche.co/feed.rss','rss','digest','en','paused'),
 ('the-point','The Point','https://thepointmag.com/feed/','rss','digest','en','paused'),
 ('marginalian','The Marginalian',NULL,'rss','digest','en','reserved'),
 ('mubi-notebook','MUBI Notebook',NULL,'rss','digest','en','reserved'),
 ('jstor-daily','JSTOR Daily',NULL,'rss','digest','en','reserved'),
 ('parapraxis','Parapraxis Magazine',NULL,'rss','digest','en','reserved'),
 ('e-flux','e-flux Journal',NULL,'rss','digest','en','reserved'),
 ('white-review','The White Review',NULL,'rss','digest','en','reserved'),
 ('senses-cinema','Senses of Cinema',NULL,'rss','digest','en','reserved'),
 ('reverse-shot','Reverse Shot',NULL,'rss','digest','en','reserved'),
 ('another-gaze','Another Gaze',NULL,'rss','digest','en','reserved'),
 ('larb','Los Angeles Review of Books',NULL,'rss','digest','en','reserved'),
 ('public-books','Public Books',NULL,'rss','digest','en','reserved'),
 ('hedgehog-review','The Hedgehog Review',NULL,'rss','digest','en','reserved'),
 ('3am','3:AM Magazine',NULL,'rss','digest','en','reserved'),
 ('sep','Stanford Encyclopedia of Philosophy',NULL,'rss','digest','en','reserved'),
 ('nplus1','n+1',NULL,'rss','digest','en','reserved'),
 ('cabinet','Cabinet Magazine',NULL,'rss','digest','en','reserved'),
 ('frieze','Frieze',NULL,'rss','digest','en','reserved'),
 ('the-drift','The Drift',NULL,'rss','digest','en','reserved'),
 ('tank','Tank Magazine',NULL,'rss','digest','en','reserved'),
 ('thepaper-thought','澎湃·思想市场',NULL,'rss','digest','zh','reserved'),
 ('jishengzhi','结绳志',NULL,'rss','digest','zh','reserved'),
 ('single-read','单读',NULL,'rss','digest','zh','reserved'),
 ('artforum-cn','Artforum 中文网',NULL,'rss','digest','zh','reserved'),
 ('iris','虹膜',NULL,'rss','digest','zh','reserved');
CREATE TABLE IF NOT EXISTS library_source_review_events (
 seq INTEGER PRIMARY KEY AUTOINCREMENT,source TEXT NOT NULL REFERENCES library_source_config(id),
 candidate TEXT NOT NULL UNIQUE,accepted INTEGER NOT NULL CHECK(accepted IN (0,1)),decided INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS library_source_review_recent ON library_source_review_events(source,seq DESC);
CREATE TRIGGER IF NOT EXISTS library_source_review_rollup AFTER INSERT ON library_source_review_events
BEGIN
 UPDATE library_source_config SET
 sample_count=(SELECT count(*) FROM (SELECT accepted FROM library_source_review_events WHERE source=NEW.source ORDER BY seq DESC LIMIT 20)),
 accept_rate=(SELECT avg(accepted) FROM (SELECT accepted FROM library_source_review_events WHERE source=NEW.source ORDER BY seq DESC LIMIT 20)),
 poll_interval_hours=CASE WHEN (SELECT count(*) FROM (SELECT accepted FROM library_source_review_events WHERE source=NEW.source ORDER BY seq DESC LIMIT 20))=20 AND (SELECT avg(accepted) FROM (SELECT accepted FROM library_source_review_events WHERE source=NEW.source ORDER BY seq DESC LIMIT 20))<0.10 THEN 168 ELSE 24 END WHERE id=NEW.source;
 UPDATE library_source_config SET next_poll=CASE WHEN poll_interval_hours=168 THEN max(next_poll,last_checked+168*3600) ELSE min(next_poll,last_checked+24*3600) END WHERE id=NEW.source;
END;
CREATE TRIGGER IF NOT EXISTS library_source_review_insert AFTER INSERT ON ai_v2_candidates
WHEN NEW.status IN ('accepted','rejected') 
AND COALESCE(NEW.feedback_reason,'') NOT LIKE '模型拒绝%'
AND COALESCE(json_extract(NEW.evidence,'$.audience_tier'),'public_academic')<>'club_adult'
BEGIN
 INSERT OR IGNORE INTO library_source_review_events(source,candidate,accepted,decided)
 SELECT id,NEW.id,CASE WHEN NEW.status='accepted' THEN 1 ELSE 0 END,NEW.changed
 FROM library_source_config WHERE id=COALESCE(json_extract(NEW.payload,'$.discoveryOrigin.provider'),NEW.provider);
END;
CREATE TRIGGER IF NOT EXISTS library_source_review_update AFTER UPDATE OF status ON ai_v2_candidates
WHEN NEW.status IN ('accepted','rejected') AND OLD.status NOT IN ('accepted','rejected')
AND COALESCE(NEW.feedback_reason,'') NOT LIKE '模型拒绝%'
AND COALESCE(json_extract(NEW.evidence,'$.audience_tier'),'public_academic')<>'club_adult'
BEGIN
 INSERT OR IGNORE INTO library_source_review_events(source,candidate,accepted,decided)
 SELECT id,NEW.id,CASE WHEN NEW.status='accepted' THEN 1 ELSE 0 END,NEW.changed
 FROM library_source_config WHERE id=COALESCE(json_extract(NEW.payload,'$.discoveryOrigin.provider'),NEW.provider);
END;
