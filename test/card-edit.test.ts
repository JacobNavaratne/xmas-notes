import { beforeEach, afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { handleSiteRequest, loadSentNotesForPdf } from '../orchard/site'
import { clearSettingsCache } from '../src/settings'
import { clearReviewerCache } from '../src/roles'

const MAKER = 'UCARDEDIT1'

function d1Shim(sqlite: Database): any {
  const make = (sql: string, params: unknown[] = []): any => ({
    bind(...p: unknown[]) {
      return make(sql, p)
    },
    async all() {
      return { results: sqlite.query(sql).all(...(params as any[])) }
    },
    async first() {
      return sqlite.query(sql).get(...(params as any[])) ?? null
    },
    async run() {
      const r = sqlite.query(sql).run(...(params as any[])) as any
      return { meta: { changes: r?.changes ?? 0, last_row_id: Number(r?.lastInsertRowid ?? 0) } }
    },
  })
  return {
    prepare: (sql: string) => make(sql),
    async batch(stmts: any[]) {
      const out = []
      for (const s of stmts) out.push(await s.run())
      return out
    },
  }
}

let posted: { channel: string; text: string }[] = []

beforeEach(() => {
  posted = []
  globalThis.fetch = (async () => new Response(JSON.stringify({ ok: true }), { status: 200 })) as unknown as typeof fetch
  clearSettingsCache()
  clearReviewerCache()
})

afterEach(() => {
  clearSettingsCache()
  clearReviewerCache()
})

function setup() {
  const sqlite = new Database(':memory:')
  const dir = path.join(import.meta.dir, '..', 'migrations')
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(dir, file), 'utf8'))
  }
  sqlite
    .prepare("INSERT INTO people (user_id, first_seen, is_admin) VALUES (?, '2026-12-01T00:00:00.000Z', 0)")
    .run(MAKER)
  const addNote = sqlite.prepare(
    "INSERT INTO notes (sender_id, recipient_id, body, status, created_at) VALUES (?, ?, ?, 'sent', ?)"
  )
  addNote.run('USENDER01', MAKER, 'hey buddy *wink* it is me, your secret santa', '2026-12-20T01:00:00.000Z')
  addNote.run('USENDER02', MAKER, 'seasons greetings and happy holidays from your not so secret santa', '2026-12-20T02:00:00.000Z')
  const env = { DB: d1Shim(sqlite), OWNER_ID: 'UADMINSEC1', HELP_CHANNEL_ID: 'C_PUBLIC01' } as any
  return { sqlite, env }
}

const generate = async (env: any, body: Record<string, unknown>) => {
  const cookie = 'xmas_card=editortok'
  const res = await handleSiteRequest(
    new Request('http://localhost/api/card/generate', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', origin: 'http://localhost' },
      body: JSON.stringify(body),
    }),
    { env } as any
  )
  if (!res) throw new Error('no route')
  return res
}

const sessionHash = (token: string) => createHash('sha256').update(token).digest('hex')

const loginSession = (sqlite: Database) => {
  sqlite
    .prepare('INSERT OR REPLACE INTO card_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(sessionHash('editortok'), MAKER, new Date().toISOString(), '2099-01-01T00:00:00Z')
}

describe('export sent notes', () => {
  test('shows the banner and downloads only the signed-in sender PDF', async () => {
    const { sqlite, env } = setup()
    loginSession(sqlite)
    sqlite
      .prepare('INSERT INTO user_names (user_id, name, display, real, bot, deleted) VALUES (?, ?, ?, ?, 0, 0)')
      .run('URECIP001', 'alex', 'Alex', 'Alex Smith')
    sqlite
      .prepare(
        "INSERT INTO notes (sender_id, recipient_id, body, anonymous, status, sent_at, created_at) VALUES (?, ?, ?, ?, 'sent', ?, ?)"
      )
      .run(MAKER, 'URECIP001', 'hi <@URECIP001>, :yay:', 1, '2026-12-25T12:00:00.000Z', '2026-12-20T01:00:00.000Z')

    const page = await handleSiteRequest(
      new Request(`http://localhost/card/${MAKER}`, { headers: { cookie: 'xmas_card=editortok' } }),
      { env } as any
    )
    expect(page?.status).toBe(200)
    const pageHtml = await page!.text()
    expect(pageHtml).toContain('want to export your notes that YOU sent?')
    expect(pageHtml).toContain(`/card/${MAKER}/sent-notes.pdf`)

    const res = await handleSiteRequest(
      new Request(`http://localhost/card/${MAKER}/sent-notes.pdf`, {
        headers: { cookie: 'xmas_card=editortok' },
      }),
      { env } as any
    )
    expect(res?.status).toBe(200)
    expect(res?.headers.get('content-type')).toBe('application/pdf')
    expect(res?.headers.get('cache-control')).toContain('no-store')
    const bytes = new Uint8Array(await res!.arrayBuffer())
    expect(String.fromCharCode(...bytes.slice(0, 5))).toBe('%PDF-')
    expect(bytes.length).toBeGreaterThan(1000)

    const noAuth = await handleSiteRequest(
      new Request(`http://localhost/card/${MAKER}/sent-notes.pdf`),
      { env } as any
    )
    expect(noAuth?.status).toBe(302)

    const wrong = await handleSiteRequest(
      new Request('http://localhost/card/UOTHER0001/sent-notes.pdf', {
        headers: { cookie: 'xmas_card=editortok' },
      }),
      { env } as any
    )
    expect(wrong?.status).toBe(403)
  })

  test('leaves replies out: they are answers, not notes the person sent', async () => {
    const { sqlite, env } = setup()
    const add = sqlite.prepare(
      "INSERT INTO notes (sender_id, recipient_id, body, status, sent_at, created_at, reply_to, demo) VALUES (?, ?, ?, ?, ?, ?, ?, ?)"
    )
    const at = '2026-12-25T12:00:00.000Z'
    add.run(MAKER, 'URECIP001', 'a real note', 'sent', at, at, null, 0)
    // MAKER answering the first note they were sent (id 1 in setup).
    add.run(MAKER, 'USENDER01', 'thank you so much!!', 'sent', at, at, 1, 0)
    add.run(MAKER, 'URECIP002', 'not out yet', 'approved', null, at, null, 0)
    add.run(MAKER, 'URECIP003', 'a rehearsal', 'sent', at, at, null, 1)

    const { notes } = await loadSentNotesForPdf(env, MAKER)
    expect(notes.map((n) => n.body)).toEqual(['a real note'])
  })
})

describe('parent-friendly card edits', () => {
  beforeEach(() => {
    // seeded per test
  })

  test('an edited note rides only in the card snapshot', async () => {
    const { sqlite, env } = setup()
    loginSession(sqlite)
    const res = await generate(env, {
      noteIds: [1, 2],
      noteTexts: { 1: 'dear mum and dad, merry christmas from your favourite child' },
    })
    const data: any = await res.json()
    expect(data.ok).toBe(true)
    const row = sqlite
      .query('SELECT notes_json FROM card_generations WHERE user_id = ?')
      .get(MAKER) as any
    const snapshot = JSON.parse(row.notes_json)
    // Note 1 shows the edited text.
    expect(snapshot[0].body).toBe('dear mum and dad, merry christmas from your favourite child')
    // Note 2 keeps the original, mrkdwn already cleaned for the card.
    expect(snapshot[1].body).not.toContain('*wink*')
    // The stored note is untouched.
    const stored = sqlite.query('SELECT body FROM notes WHERE id = 1').get() as any
    expect(stored.body).toBe('hey buddy *wink* it is me, your secret santa')
    expect((sqlite.query("SELECT COUNT(*) AS n FROM notes WHERE body LIKE '%favourite child%'").get() as any).n).toBe(0)
  })

  test('a whitespace-only or empty edit falls back to the original', async () => {
    const { sqlite, env } = setup()
    loginSession(sqlite)
    const res = await generate(env, { noteIds: [1], noteTexts: { 1: '   ' } })
    const data: any = await res.json()
    expect(data.ok).toBe(true)
    const row = sqlite.query('SELECT notes_json FROM card_generations').get() as any
    const snapshot = JSON.parse(row.notes_json)
    expect(snapshot[0].body).toContain('secret santa')
  })

  test('an edit longer than 2000 characters is refused', async () => {
    const { sqlite, env } = setup()
    loginSession(sqlite)
    const res = await generate(env, { noteIds: [1], noteTexts: { 1: 'x'.repeat(2001) } })
    expect(res.status).toBe(400)
    const data: any = await res.json()
    expect(data.ok).toBe(false)
    expect(data.error).toContain('2000')
    // Nothing was saved.
    expect((sqlite.query('SELECT COUNT(*) AS n FROM card_generations').get() as any).n).toBe(0)
  })

  test('edits for notes that are not selected are ignored', async () => {
    const { sqlite, env } = setup()
    loginSession(sqlite)
    const res = await generate(env, { noteIds: [1], noteTexts: { 2: 'sneaky edit for an unselected note' } })
    const data: any = await res.json()
    expect(data.ok).toBe(true)
    const row = sqlite.query('SELECT notes_json FROM card_generations').get() as any
    const snapshot = JSON.parse(row.notes_json)
    expect(snapshot).toHaveLength(1)
    expect(snapshot[0].body).not.toContain('sneaky')
  })

  test('the maker can only edit their own received notes', async () => {
    const { sqlite, env } = setup()
    loginSession(sqlite)
    // Note id 99 belongs to nobody here; only selected received notes render.
    const res = await generate(env, { noteIds: [1], noteTexts: { 99: 'hijack attempt' } })
    const data: any = await res.json()
    expect(data.ok).toBe(true)
    const row = sqlite.query('SELECT notes_json FROM card_generations').get() as any
    expect(JSON.parse(row.notes_json)[0].body).not.toContain('hijack')
  })
})
