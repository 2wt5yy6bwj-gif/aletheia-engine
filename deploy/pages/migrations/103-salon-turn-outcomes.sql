-- Only technical outcome metadata. No member identity, prompts or response text.
CREATE TABLE IF NOT EXISTS salon_turn_outcomes (
 request TEXT PRIMARY KEY REFERENCES ai_v2_spend(request),
 code TEXT NOT NULL,
 http_status INTEGER CHECK(http_status IS NULL OR http_status BETWEEN 100 AND 599),
 elapsed_ms INTEGER NOT NULL CHECK(elapsed_ms>=0),
 created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS salon_turn_outcomes_created ON salon_turn_outcomes(created);
