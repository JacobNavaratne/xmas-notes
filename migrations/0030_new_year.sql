-- 0030: New Year notes. Once Christmas notes are over an admin can switch
-- notes back on until 1 January. new_year is empty for a Christmas note,
-- 'now' for a New Year note that goes out as soon as it is approved, and
-- 'midnight' for one that waits for the recipient's local 1 January.
ALTER TABLE notes ADD COLUMN new_year TEXT;
