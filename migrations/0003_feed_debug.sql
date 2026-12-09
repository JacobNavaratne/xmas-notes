-- 0003: the help-channel feed, plus a small diagnostic log.

-- Which message in the help channel stands for this note, so it can be
-- edited to reveal the pair on delivery, or deleted if it never arrives.
ALTER TABLE notes ADD COLUMN feed_ts TEXT;

-- Diagnostics written by the worker itself (Cloudflare's own telemetry has
-- been unreliable here). Capped to the newest 300 rows on every write.
CREATE TABLE IF NOT EXISTS debug_log (
  id     INTEGER PRIMARY KEY AUTOINCREMENT,
  at     TEXT NOT NULL,
  what   TEXT NOT NULL,
  detail TEXT
);
