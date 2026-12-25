// The /notes page: sign-in gating, the unlock clock, and the guarantee that
// undelivered notes never reach the client before the person's local
// christmas morning.

import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { handleSiteRequest, safeNextPath } from '../orchard/site'
import { clearNameCache } from '../orchard/names'
import { clearSettingsCache } from '../src/settings'
import { clearReviewerCache } from '../src/roles'
import { clearUserCache } from '../src/users'

const RECIP = 'UNOTESRC01'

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

beforeEach(() => {
  globalThis.fetch = (async (input: any) => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/users.info')) {
      const id = url.searchParams.get('user')
      return new Response(
        JSON.stringify({
          ok: true,
          user: { id, name: 'someone', profile: { display_name: `person-${id}` }, tz: 'UTC' },
        }),
        { status: 200 }
      )
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200 })
  }) as unknown as typeof fetch
  clearSettingsCache()
  clearReviewerCache()
  clearUserCache()
  clearNameCache()
})

afterEach(() => {
  clearSettingsCache()
  clearReviewerCache()
  clearUserCache()
  clearNameCache()
})

function setup() {
  const sqlite = new Database(':memory:')
  const dir = path.join(import.meta.dir, '..', 'migrations')
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(dir, file), 'utf8'))
  }
  sqlite
    .prepare("INSERT INTO people (user_id, first_seen) VALUES (?, '2026-12-01T00:00:00.000Z')")
    .run(RECIP)
  return { sqlite, env: { DB: d1Shim(sqlite), SLACK_BOT_TOKEN: 'x' } as any }
}

const sessionHash = (token: string) => createHash('sha256').update(token).digest('hex')

function loginSession(sqlite: Database) {
  sqlite
    .prepare('INSERT OR REPLACE INTO card_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(sessionHash('notestok'), RECIP, new Date().toISOString(), '2099-01-01T00:00:00Z')
}

function addSentNote(sqlite: Database, body: string, anonymous = false) {
  sqlite
    .prepare(
      "INSERT INTO notes (sender_id, recipient_id, body, status, anonymous, sent_at, created_at) VALUES (?, ?, ?, 'sent', ?, ?, ?)"
    )
    .run('USENDER99', RECIP, body, anonymous ? 1 : 0, '2026-12-24T10:00:00.000Z', '2026-12-20T00:00:00.000Z')
}

const get = async (env: any, path = '/api/notes/mine') =>
  handleSiteRequest(new Request(`http://localhost${path}`, { headers: { cookie: 'xmas_card=notestok' } }), {
    env,
  } as any)

describe('the /notes page', () => {
  test('a signed-out visitor gets the sign-in page', async () => {
    const { env } = setup()
    const res = await handleSiteRequest(new Request('http://localhost/notes'), { env } as any)
    expect(res?.status).toBe(200)
    const page = await res!.text()
    expect(page).toContain('notes-code-toggle')
    expect(page).toContain('/oauth/start?flow=card')
    expect(page).not.toContain('notes-logout')
  })

  test('the notes feed needs a session', async () => {
    const { env } = setup()
    const res = await handleSiteRequest(new Request('http://localhost/api/notes/mine'), { env } as any)
    expect(res?.status).toBe(401)
  })

  test('before local midnight the feed counts notes but never sends their bodies', async () => {
    setSystemTime(new Date('2026-12-24T23:00:00Z'))
    const { sqlite, env } = setup()
    loginSession(sqlite)
    addSentNote(sqlite, 'a christmas note', false)
    addSentNote(sqlite, 'a secret note', true)

    const res = await get(env)
    expect(res?.status).toBe(200)
    const raw = await res!.text()
    const data = JSON.parse(raw)
    expect(data.unlocked).toBe(false)
    expect(data.waiting).toBe(0)
    expect(data.notes).toEqual([])
    // No body, sender, or hint of either anywhere in the payload.
    expect(raw).not.toContain('christmas note')
    expect(raw).not.toContain('secret')
    expect(raw).not.toContain('USENDER99')
  })

  test('counts approved notes waiting even before their send time is stamped', async () => {
    setSystemTime(new Date('2026-12-24T23:00:00Z'))
    const { sqlite, env } = setup()
    loginSession(sqlite)
    sqlite
      .prepare(
        "INSERT INTO notes (sender_id, recipient_id, body, status, anonymous, created_at) VALUES ('USENDER99', ?, 'not yet', 'approved', 0, ?)"
      )
      .run(RECIP, '2026-12-24T00:00:00.000Z')
    const data = (await (await get(env))!.json()) as any
    expect(data.unlocked).toBe(false)
    expect(data.waiting).toBe(1)
    expect(data.notes).toEqual([])
  })

  test('after local midnight the feed shows sent notes, senders and mention names', async () => {
    setSystemTime(new Date('2026-12-25T00:30:00Z'))
    const { sqlite, env } = setup()
    loginSession(sqlite)
    addSentNote(sqlite, 'hey <@USENDER99> merry christmas :santa:', false)
    addSentNote(sqlite, 'psst it is me', true)
    // Still on the review queue: a count only, forever.
    sqlite
      .prepare(
        "INSERT INTO notes (sender_id, recipient_id, body, status, anonymous, send_at, created_at) VALUES ('USENDER99', ?, 'not yet', 'approved', 0, ?, ?)"
      )
      .run(RECIP, '2026-12-25T05:00:00.000Z', '2026-12-24T00:00:00.000Z')

    const res = await get(env)
    expect(res?.status).toBe(200)
    const data = (await res!.json()) as any
    expect(data.unlocked).toBe(true)
    expect(data.waiting).toBe(1)
    expect(data.notes).toHaveLength(2)
    expect(data.notes[0].body).toBe('psst it is me')
    expect(data.notes[0].anonymous).toBe(true)
    expect(data.notes[1].body).toContain('<@USENDER99>')
    expect(data.notes[1].sender).toBe('person-USENDER99')
    expect(data.names.USENDER99).toBe('person-USENDER99')
  })

  test('resolves a named sender even when the note body has no mention', async () => {
    setSystemTime(new Date('2026-12-25T00:30:00Z'))
    const { sqlite, env } = setup()
    loginSession(sqlite)
    addSentNote(sqlite, 'hello with no mention', false)
    const data = (await (await get(env))!.json()) as any
    expect(data.notes).toHaveLength(1)
    expect(data.notes[0].sender).toBe('person-USENDER99')
  })

  test('OAuth next paths reject protocol-relative and backslash redirects', () => {
    expect(safeNextPath('/notes')).toBe('/notes')
    expect(safeNextPath('//evil.example')).toBe('')
    expect(safeNextPath('/\\evil.example')).toBe('')
    expect(safeNextPath('https://evil.example')).toBe('')
  })
})
