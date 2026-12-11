-- 0006: notes addressed to a reviewer are reviewed by DM instead of in the
-- channel, so the recipient's own review channel does not spoil the note.

-- 1 when the review channel only holds a redacted status line.
ALTER TABLE notes ADD COLUMN review_redacted INTEGER NOT NULL DEFAULT 0;

-- One row per reviewer DM holding a copy of the card.
CREATE TABLE IF NOT EXISTS review_dms (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  note_id INTEGER NOT NULL,
  channel TEXT NOT NULL,
  ts      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS review_dms_note ON review_dms(note_id);
