// Checks copy.js against the catalog in src/messages.ts.
// Fails on: keys the bot would ignore, duplicate keys, modal titles Slack
// would reject, and placeholders that do not match the catalog.
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const read = (p) => fs.readFileSync(`${root}/${p}`, 'utf8')

const errors = []

// Every key written in an object body, in order, duplicates included.
function keysOf(text, marker) {
  const start = text.indexOf(marker)
  if (start < 0) {
    errors.push(`marker ${marker} not found`)
    return []
  }
  const body = text.slice(start)
  return [...body.matchAll(/^ {2}([A-Za-z0-9_]+):/gm)].map((m) => m[1])
}

const catalog = keysOf(read('src/messages.ts'), 'const DRAFTS = {')
const owner = keysOf(read('copy.js'), 'export default {')

if (catalog.length === 0) errors.push('no catalog keys found in src/messages.ts')
if (owner.length === 0) errors.push('no keys found in copy.js')

const dupes = owner.filter((k, i) => owner.indexOf(k) !== i)
for (const d of new Set(dupes)) errors.push(`copy.js defines ${d} twice`)

const unknown = owner.filter((k) => !catalog.includes(k))
for (const u of unknown) errors.push(`copy.js key ${u} is not in the catalog (the bot ignores it)`)

const missing = catalog.filter((k) => !owner.includes(k))
for (const m of missing) errors.push(`copy.js is missing ${m} (falls back to the built-in line)`)

// Slack rejects a modal whose title is over 24 characters.
const copyText = read('copy.js')
for (const m of copyText.matchAll(/^ {2}([A-Za-z0-9_]*ModalTitle):\s*"((?:[^"\\]|\\.)*)"/gm)) {
  const [, key, value] = m
  if (value.length > 24) errors.push(`${key} is ${value.length} chars (Slack's limit is 24)`)
}

// A copy line may only use placeholders the code actually fills. Rather than
// re-parsing every fmt() call, a placeholder is accepted when its name appears
// somewhere in the worker source (as a fmt field or a replace token).
const catalogText = read('src/messages.ts')
const srcText = fs
  .readdirSync(`${root}/src`, { recursive: true })
  .filter((f) => String(f).endsWith('.ts'))
  .map((f) => fs.readFileSync(`${root}/src/${f}`, 'utf8'))
  .join('\n') + catalogText

for (const m of copyText.matchAll(/^ {2}([A-Za-z0-9_]+):\s*"((?:[^"\\]|\\.)*)"/gm)) {
  const [, key, value] = m
  for (const ph of value.matchAll(/\{([a-z_]+)\}/g)) {
    if (!new RegExp(`\\b${ph[1]}\\b`).test(srcText)) {
      errors.push(`${key} uses {${ph[1]}} but nothing in src/ fills it`)
    }
  }
}

if (errors.length > 0) {
  console.error(`copy check failed (${errors.length}):`)
  for (const e of errors) console.error(`  - ${e}`)
  process.exit(1)
}
console.log(`copy check ok: ${owner.length} keys, ${catalog.length} in catalog`)
