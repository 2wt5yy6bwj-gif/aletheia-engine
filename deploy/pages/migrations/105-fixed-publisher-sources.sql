-- Add fixed journal DOI catalogs. Metadata never confers republication rights.
-- Initially paused; enable after matching Worker and Pages builds are verified.
INSERT OR IGNORE INTO library_source_config(id,label,endpoint,adapter,license_mode,language,state) VALUES
 ('mdpi-philosophies','Philosophies · MDPI','https://api.crossref.org/journals/2409-9287/works','crossref','full_text','en','paused'),
 ('mdpi-humanities','Humanities · MDPI','https://api.crossref.org/journals/2076-0787/works','crossref','full_text','en','paused'),
 ('frontiers-psychology','Frontiers in Psychology','https://api.crossref.org/journals/1664-1078/works','crossref','full_text','en','paused'),
 ('mdpi-religions','Religions · MDPI','https://api.crossref.org/journals/2077-1444/works','crossref','full_text','en','paused'),
 ('mdpi-social-sciences','Social Sciences · MDPI','https://api.crossref.org/journals/2076-0760/works','crossref','full_text','en','paused'),
 ('mdpi-arts','Arts · MDPI','https://api.crossref.org/journals/2076-0752/works','crossref','full_text','en','paused'),
 ('mdpi-behavioral-sciences','Behavioral Sciences · MDPI','https://api.crossref.org/journals/2076-328X/works','crossref','full_text','en','paused'),
 ('mdpi-literature','Literature · MDPI','https://api.crossref.org/journals/2410-9789/works','crossref','full_text','en','paused'),
 ('mdpi-histories','Histories · MDPI','https://api.crossref.org/journals/2409-9252/works','crossref','full_text','en','paused'),
 ('mdpi-culture','Culture · MDPI','https://api.crossref.org/journals/3042-8165/works','crossref','full_text','en','paused'),
 ('mdpi-languages','Languages · MDPI','https://api.crossref.org/journals/2226-471X/works','crossref','full_text','en','paused'),
 ('frontiers-psychiatry','Frontiers in Psychiatry','https://api.crossref.org/journals/1664-0640/works','crossref','full_text','en','paused'),
 ('frontiers-sociology','Frontiers in Sociology','https://api.crossref.org/journals/2297-7775/works','crossref','full_text','en','paused'),
 ('plos-one','PLOS One','https://api.crossref.org/journals/1932-6203/works','crossref','full_text','en','paused'),
 ('plos-mental-health','PLOS Mental Health','https://api.crossref.org/journals/2837-8156/works','crossref','full_text','en','paused'),
 ('olh-political-philosophy','Political Philosophy','https://api.crossref.org/journals/3033-3830/works','crossref','full_text','en','paused'),
 ('olh-genealogy-critique','Genealogy+Critique','https://api.crossref.org/journals/2755-0923/works','crossref','full_text','en','paused'),
 ('olh-humanities','Open Library of Humanities','https://api.crossref.org/journals/2056-6700/works','crossref','full_text','en','paused'),
 ('olh-open-screens','Open Screens','https://api.crossref.org/journals/2516-2888/works','crossref','full_text','en','paused'),
 ('olh-free-equal','Free & Equal','https://api.crossref.org/journals/2977-5930/works','crossref','full_text','en','paused'),
 ('olh-zygon','Zygon','https://api.crossref.org/journals/1467-9744/works','crossref','full_text','en','paused'),
 ('olh-asianetwork','ASIANetwork Exchange','https://api.crossref.org/journals/1943-9946/works','crossref','full_text','en','paused');

-- Existing reserved sources become metadata-only acquisition routes until independently resolved.
UPDATE library_source_config SET state='paused' WHERE id='openedition' AND state='reserved' AND endpoint='https://metadata.openedition.org/oai';
UPDATE library_source_config SET endpoint='https://api.hal.science/search/',state='paused' WHERE id='hal-shs' AND state='reserved' AND endpoint IS NULL;

-- A catalog alias is a routing record, not a rejected editorial decision.
DROP TRIGGER IF EXISTS library_source_review_insert;
DROP TRIGGER IF EXISTS library_source_review_update;
CREATE TRIGGER IF NOT EXISTS library_source_review_insert AFTER INSERT ON ai_v2_candidates
WHEN NEW.status IN ('accepted','rejected') 
AND COALESCE(NEW.feedback_reason,'') NOT LIKE '模型拒绝%'
AND COALESCE(NEW.feedback_reason,'') NOT LIKE '重复别名：%'
AND json_extract(NEW.payload,'$.canonicalCandidate') IS NULL
AND COALESCE(json_extract(NEW.evidence,'$.audience_tier'),'public_academic')<>'club_adult'
BEGIN
 INSERT OR IGNORE INTO library_source_review_events(source,candidate,accepted,decided)
 SELECT id,NEW.id,CASE WHEN NEW.status='accepted' THEN 1 ELSE 0 END,NEW.changed
 FROM library_source_config WHERE id=COALESCE(json_extract(NEW.payload,'$.discoveryOrigin.provider'),NEW.provider);
END;
CREATE TRIGGER IF NOT EXISTS library_source_review_update AFTER UPDATE OF status ON ai_v2_candidates
WHEN NEW.status IN ('accepted','rejected') AND OLD.status NOT IN ('accepted','rejected')
AND COALESCE(NEW.feedback_reason,'') NOT LIKE '模型拒绝%'
AND COALESCE(NEW.feedback_reason,'') NOT LIKE '重复别名：%'
AND json_extract(NEW.payload,'$.canonicalCandidate') IS NULL
AND COALESCE(json_extract(NEW.evidence,'$.audience_tier'),'public_academic')<>'club_adult'
BEGIN
 INSERT OR IGNORE INTO library_source_review_events(source,candidate,accepted,decided)
 SELECT id,NEW.id,CASE WHEN NEW.status='accepted' THEN 1 ELSE 0 END,NEW.changed
 FROM library_source_config WHERE id=COALESCE(json_extract(NEW.payload,'$.discoveryOrigin.provider'),NEW.provider);
END;
