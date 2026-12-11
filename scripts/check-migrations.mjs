// Migrations are applied by hand against the live database, so they get their
// own guard rails: sequential names, real statements, and nothing destructive
// that would quietly wipe the event.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const dir = `${root}/migrations`
const errors = []

const files = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith('.sql'))
  .sort()

if (files.length === 0) errors.push('no migrations found')

const numbers = files.map((f) => Number(f.slice(0, 4)))
numbers.forEach((n, i) => {
  if (Number.isNaN(n)) errors.push(`migration ${files[i]} is not named NNNN_description.sql`)
  if (i > 0 && n <= numbers[i - 1]) errors.push(`migration ${files[i]} is out of order`)
})

for (const file of files) {
  const text = fs.readFileSync(`${dir}/${file}`, 'utf8')
  const sql = text
    .split('\n')
    .filter((line) => !line.trim().startsWith('--'))
    .join('\n')
    .trim()

  if (sql.length === 0) errors.push(`${file} contains no statements`)

  if (/\bDROP\s+(TABLE|DATABASE|INDEX)\b/i.test(sql)) {
    errors.push(`${file} drops something; write a new migration instead`)
  }
  if (/\bDELETE\s+FROM\b(?![\s\S]*\bWHERE\b)/i.test(sql)) {
    errors.push(`${file} has a DELETE without a WHERE`)
  }
  if (/\bTRUNCATE\b/i.test(sql)) errors.push(`${file} truncates a table`)

  const statements = sql
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean)
  for (const statement of statements) {
    if (!/^(CREATE|ALTER|INSERT|UPDATE|DROP INDEX)\b/i.test(statement)) {
      errors.push(`${file} has an unexpected statement: ${statement.slice(0, 60)}`)
    }
  }
}

if (errors.length > 0) {
  console.error(`migration check failed (${errors.length}):`)
  for (const e of errors) console.error(`  - ${e}`)
  process.exit(1)
}
console.log(`migration check ok: ${files.length} migrations`)
