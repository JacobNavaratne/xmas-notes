-- 0028: anonymous feedback. Free text that is not a note to a person: it goes
-- to the admins in the review channel and is never delivered to anyone. No
-- sender identity is stored anywhere -- not in this table, not in the audit
-- log, not in the debug log. The per-person daily cap keys a hash that
-- rotates at midnight (see feedbackRateKey), so the rate table stays
-- anonymous too.
CREATE TABLE IF NOT EXISTS feedback (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  body        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'pending',
  ai_score    INTEGER,
  ai_note     TEXT,
  ai_decision TEXT,
  ai_model    TEXT,
  created_at  TEXT NOT NULL,
  review_ts   TEXT
);
CREATE INDEX IF NOT EXISTS feedback_created ON feedback (created_at);
