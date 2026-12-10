-- 0005: one thank-you per note, and Slack event idempotency.

-- Set once when a recipient taps "say thanks" for this note.
ALTER TABLE notes ADD COLUMN thanked_at TEXT;

-- Slack retries events it could not acknowledge; the event_id guard stops a
-- retry from sending the intro DM twice.
CREATE TABLE IF NOT EXISTS events_seen (
  event_id TEXT PRIMARY KEY,
  at       TEXT NOT NULL
);
