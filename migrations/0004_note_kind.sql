-- 0004: demo-mode note kinds (merry / thanks / cheer).
-- Nullable: notes written outside demo leave it empty and render as before.
ALTER TABLE notes ADD COLUMN kind TEXT;
