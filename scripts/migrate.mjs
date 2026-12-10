// Applies migrations/*.sql to the live D1 database, once each, tracked in a
// schema_migrations table. Runs in CI before every deploy so schema and code
// can never drift apart. A fresh database gets every file; a database that
// predates tracking is assumed to be at the baseline below.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'

const DB = 'xmas-notes'
const DIR = 'migrations'
// The state of the live database when tracking started.
const BASELINE = ['0001', '0002', '0003', '0004']

function wrangler(args) {
  return execFileSync('npx', ['wrangler', 'd1', 'execute', DB, '--remote', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function query(sql) {
  const out = wrangler(['--json', '--command', sql])
  // wrangler prints a result array; tolerate any preamble.
  const start = out.indexOf('[')
  const parsed = JSON.parse(out.slice(start))
  return parsed[0]?.results ?? []
}

const files = fs
  .readdirSync(DIR)
  .filter((f) => f.endsWith('.sql'))
  .sort()

wrangler([
  '--command',
  'CREATE TABLE IF NOT EXISTS schema_migrations (id TEXT PRIMARY KEY, applied_at TEXT NOT NULL)',
])

const applied = new Set(query('SELECT id FROM schema_migrations').map((r) => r.id))
const hasNotes = query("SELECT name FROM sqlite_master WHERE type='table' AND name='notes'").length > 0

if (applied.size === 0 && hasNotes) {
  for (const id of BASELINE) {
    wrangler([
      '--command',
      `INSERT INTO schema_migrations (id, applied_at) VALUES ('${id}', datetime('now'))`,
    ])
    applied.add(id)
  }
  console.log(`tracking started; baseline recorded: ${BASELINE.join(', ')}`)
}

let ran = 0
for (const file of files) {
  const id = file.slice(0, 4)
  if (applied.has(id)) continue
  console.log(`applying ${file}`)
  wrangler(['--file', `${DIR}/${file}`])
  wrangler([
    '--command',
    `INSERT INTO schema_migrations (id, applied_at) VALUES ('${id}', datetime('now'))`,
  ])
  ran += 1
}

console.log(ran === 0 ? 'schema up to date' : `applied ${ran} migration(s)`)
