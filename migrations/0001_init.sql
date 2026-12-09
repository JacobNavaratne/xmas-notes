-- xmas notes: the whole schema. Timestamps are ISO 8601 UTC strings.

CREATE TABLE people (
  user_id       TEXT PRIMARY KEY,
  first_seen    TEXT NOT NULL,
  opted_out     INTEGER NOT NULL DEFAULT 0,
  opted_out_at  TEXT,
  banned        INTEGER NOT NULL DEFAULT 0,
  banned_at     TEXT,
  banned_by     TEXT,
  banned_reason TEXT,
  is_admin      INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE notes (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  sender_id      TEXT NOT NULL,
  recipient_id   TEXT NOT NULL,
  body           TEXT NOT NULL,
  anonymous      INTEGER NOT NULL DEFAULT 0,
  -- pending, approved, rejected, held, sent, withdrawn, cancelled
  status         TEXT NOT NULL DEFAULT 'pending',
  -- unkind, spam, other, banned, cancelled, opted out. other carries reject_detail.
  reject_reason  TEXT,
  reject_detail  TEXT,
  reviewed_by    TEXT,
  reviewed_at    TEXT,
  review_channel TEXT,
  review_ts      TEXT,
  sender_ts      TEXT,
  send_at        TEXT,
  sent_at        TEXT,
  created_at     TEXT NOT NULL
);

CREATE INDEX notes_recipient_status ON notes (recipient_id, status);
CREATE INDEX notes_status_send_at ON notes (status, send_at);
CREATE INDEX notes_sender_created ON notes (sender_id, created_at);
CREATE INDEX notes_recipient_reviewed ON notes (recipient_id, reviewed_at);

-- One row per recipient per day: the guard against double announcements.
CREATE TABLE announcements (
  recipient_id TEXT NOT NULL,
  day          TEXT NOT NULL,
  send_at      TEXT NOT NULL,
  note_count   INTEGER NOT NULL,
  sent_at      TEXT,
  PRIMARY KEY (recipient_id, day)
);

-- The guard against double heads-up DMs.
CREATE TABLE heads_up (
  recipient_id TEXT PRIMARY KEY,
  send_at      TEXT NOT NULL,
  sent_at      TEXT
);

CREATE TABLE settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE audit (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id   TEXT NOT NULL,
  action     TEXT NOT NULL,
  target     TEXT,
  detail     TEXT,
  created_at TEXT NOT NULL
);

-- Settings defaults. The worker keeps its own copy of these as fallbacks;
-- this seed makes the admin settings modal show real values immediately.
INSERT INTO settings (key, value) VALUES
  ('submissions_close', '2026-12-23T12:00:00Z'),
  ('review_close',      '2026-12-23T12:00:00Z'),
  ('heads_up_at',       '2026-12-23T18:00:00Z'),
  ('cap_pair',          '3'),
  ('cap_sender',        '10'),
  ('cap_recipient',     '25'),
  ('digest_ts',         ''),
  ('digest_channel',    '');
