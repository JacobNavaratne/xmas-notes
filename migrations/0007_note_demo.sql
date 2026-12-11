-- 0007: remember which notes were written in demo mode, so delivery can judge
-- each note against the right clock (demo clock vs real time).
ALTER TABLE notes ADD COLUMN demo INTEGER NOT NULL DEFAULT 0;
