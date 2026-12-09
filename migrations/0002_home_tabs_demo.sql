-- 0002: in-page home tabs and demo mode.

-- Which App Home page each person has open (notes | admin). Only admins ever
-- see a second page; everyone else stays on notes.
ALTER TABLE people ADD COLUMN home_tab TEXT NOT NULL DEFAULT 'notes';

-- Demo mode membership. Set when an admin invites someone, cleared for
-- everyone the moment demo mode is switched off. Admins are always in.
ALTER TABLE people ADD COLUMN demo INTEGER NOT NULL DEFAULT 0;
ALTER TABLE people ADD COLUMN demo_by TEXT;
ALTER TABLE people ADD COLUMN demo_at TEXT;

-- New settings. ON CONFLICT keeps a live database's existing values.
INSERT INTO settings (key, value) VALUES
  ('submissions_open',  '2026-12-01T00:00:00Z'),
  ('submissions_paused', '0'),
  ('allow_anonymous',   '1'),
  ('allow_withdraw',    '1'),
  ('sender_allowlist',  ''),
  ('demo_on',           '0'),
  ('demo_now',          ''),
  ('demo_set_at',       ''),
  ('last_deploy',       '')
ON CONFLICT(key) DO NOTHING;
