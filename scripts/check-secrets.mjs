// Refuses to let a credential reach the repository. Scans every tracked file
// for the shapes Slack (and Cloudflare) issue.
import { execSync } from 'node:child_process'
import fs from 'node:fs'

const files = execSync('git ls-files', { encoding: 'utf8' })
  .split('\n')
  .filter(Boolean)

const patterns = [
  { name: 'Slack bot token', re: /\bxox[baprs]-[A-Za-z0-9-]{10,}/ },
  { name: 'Slack app token', re: /\bxapp-\d+-[A-Za-z0-9-]{10,}/ },
  { name: 'private key block', re: /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/ },
  { name: 'Cloudflare API token', re: /\b[A-Za-z0-9_-]{40}\b(?=.*cloudflare)/i },
]

const hits = []
for (const file of files) {
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch {
    continue // binary
  }
  for (const { name, re } of patterns) {
    if (re.test(text)) hits.push(`${file}: looks like a ${name}`)
  }
}

// The README lists the secret names on purpose; that is fine. Values are not.
if (hits.length > 0) {
  console.error(`secret scan failed (${hits.length}):`)
  for (const h of hits) console.error(`  - ${h}`)
  process.exit(1)
}
console.log(`secret scan ok: ${files.length} tracked files`)
