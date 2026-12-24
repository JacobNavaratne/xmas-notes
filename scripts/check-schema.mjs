// The Orchard schema in orchard/schema.ts is a hand-maintained consolidation
// of the SQLite migrations. When a migration adds a column and schema.ts
// forgets it, the live Postgres database silently misses that column and
// inserts fail in production (that shipped once: reply_to, see 124040d).
// This check compares, table by table and column by column, what the
// migrations create against what schema.ts declares. Names are compared, not
// types: SQLite and Postgres spell their types differently on purpose.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (p) => fs.readFileSync(`${root}/${p}`, 'utf8')
const errors = []

// Strip -- comments so prose in migration headers cannot be parsed as SQL.
function sqlOf(text) {
  return text
    .split('\n')
    .map((line) => line.replace(/--.*$/, ''))
    .join('\n')
}

// Index of the paren that closes the one at `open`, scanning for balance.
function closeParen(text, open) {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '(') depth++
    else if (text[i] === ')') {
      depth--
      if (depth === 0) return i
    }
  }
  return text.length
}

const TABLE_CONSTRAINT = /^(primary|unique|check|foreign|constraint)\b/i

// table name -> Set of column names, from CREATE TABLE bodies and
// ALTER TABLE ... ADD COLUMN statements. Extra statements (INSERT, UPDATE,
// CREATE INDEX) contribute nothing, which is the point.
function tablesOf(sql) {
  const tables = new Map()
  const get = (name) => {
    let set = tables.get(name)
    if (!set) tables.set(name, (set = new Set()))
    return set
  }

  const createRe = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?["`]?(\w+)["`]?\s*\(/gi
  for (const m of sql.matchAll(createRe)) {
    const open = m.index + m[0].length - 1
    const body = sql.slice(open + 1, closeParen(sql, open))
    const cols = get(m[1])
    let depth = 0
    let start = 0
    for (let i = 0; i <= body.length; i++) {
      const c = body[i]
      if (c === '(') depth++
      else if (c === ')') depth--
      if ((c === ',' && depth === 0) || i === body.length) {
        const def = body.slice(start, i).trim()
        start = i + 1
        if (def && !TABLE_CONSTRAINT.test(def)) {
          cols.add(def.split(/\s+/)[0].replace(/["`]/g, ''))
        }
      }
    }
  }

  const alterRe =
    /ALTER\s+TABLE\s+["`]?(\w+)["`]?\s+ADD\s+(?:COLUMN\s+)?(?:IF\s+NOT\s+EXISTS\s+)?["`]?(\w+)["`]?/gi
  for (const m of sql.matchAll(alterRe)) get(m[1]).add(m[2])

  return tables
}

const migrations = fs
  .readdirSync(`${root}/migrations`)
  .filter((f) => f.endsWith('.sql'))
  .sort()
if (migrations.length === 0) errors.push('no migrations found')

const fromMigrations = tablesOf(
  sqlOf(migrations.map((f) => read(`migrations/${f}`)).join('\n\n')),
)
const fromSchema = tablesOf(sqlOf(read('orchard/schema.ts')))

for (const [table, cols] of fromMigrations) {
  const have = fromSchema.get(table)
  if (!have) {
    errors.push(`schema.ts has no ${table} table`)
    continue
  }
  for (const col of cols) {
    if (!have.has(col)) errors.push(`schema.ts ${table} is missing column ${col}`)
  }
}

if (errors.length > 0) {
  console.error(`schema check failed (${errors.length}):`)
  for (const e of errors) console.error(`  - ${e}`)
  process.exit(1)
}
console.log(
  `schema check ok: ${fromSchema.size} tables match ${migrations.length} migrations`,
)
