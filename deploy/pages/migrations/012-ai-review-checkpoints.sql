-- Additive review checkpoints. No raw source text is stored in guard/audience checkpoints.
CREATE TABLE IF NOT EXISTS ai_v2_review_steps (
 candidate TEXT NOT NULL REFERENCES ai_v2_candidates(id) ON DELETE CASCADE,
 phase TEXT NOT NULL CHECK(phase IN ('source','translation')),
 step TEXT NOT NULL,
 input_hash TEXT NOT NULL CHECK(length(input_hash)=64),
 result TEXT NOT NULL CHECK(json_valid(result)),
 changed INTEGER NOT NULL,
 PRIMARY KEY(candidate,phase,step,input_hash)
);
CREATE INDEX IF NOT EXISTS ai_v2_review_steps_expiry ON ai_v2_review_steps(changed);
