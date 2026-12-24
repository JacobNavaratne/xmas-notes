-- 0026: bulk access applications become rows, not just DMs. Each applicant
-- has one live application admins can approve or reject from buttons in the
-- application DM or the dashboard; a re-application supersedes the stale
-- copies so nobody approves a duplicate.
CREATE TABLE IF NOT EXISTS bulk_applications (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id     TEXT NOT NULL,
  reason      TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'pending',
  decided_by  TEXT,
  decided_at  TEXT,
  created_at  TEXT NOT NULL,
  dm_refs     TEXT NOT NULL DEFAULT '[]'
);
CREATE INDEX IF NOT EXISTS bulk_applications_open ON bulk_applications (status, created_at);
CREATE INDEX IF NOT EXISTS bulk_applications_user ON bulk_applications (user_id, status);
