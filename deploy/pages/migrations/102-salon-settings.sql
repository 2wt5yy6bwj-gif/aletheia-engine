-- Independent salon settings. Existing account, content and budget records remain unchanged.
CREATE TABLE IF NOT EXISTS salon_settings (
 id INTEGER PRIMARY KEY CHECK(id=1),
 enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 private_mode INTEGER NOT NULL DEFAULT 1 CHECK(private_mode IN (0,1)),
 compare_mode INTEGER NOT NULL DEFAULT 1 CHECK(compare_mode IN (0,1)),
 roundtable_mode INTEGER NOT NULL DEFAULT 1 CHECK(roundtable_mode IN (0,1)),
 monthly_micro INTEGER NOT NULL DEFAULT 8000000 CHECK(monthly_micro BETWEEN 0 AND 8000000),
 daily INTEGER NOT NULL DEFAULT 10 CHECK(daily BETWEEN 1 AND 20)
);
INSERT OR IGNORE INTO salon_settings(id) VALUES(1);
