// The card page shows what the maker wrote back under each note they
// received. The response still lives in the original sender's DM; this only
// mirrors it on the card surface, and nothing here may change what the
// printed card carries.

import { beforeEach, afterEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { handleSiteRequest } from '../orchard/site'
import { clearSettingsCache } from '../src/settings'
import { clearReviewerCache } from '../src/roles'

const MAKER = 'UCARDRESP1'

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
  const env = { DB: d1Shim(sqlite), OWNER_ID: 'UADMINSEC1', HELP_CHANNEL_ID: 'C_PUBLIC01' } as any
  return { sqlite, env }
}

const sessionHash = (token: string) => createHash('sha256').update(token).digest('hex')

function loginSession(sqlite: Database) {
  sqlite
    .prepare('INSERT OR REPLACE INTO card_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(sessionHash('resptok'), MAKER, new Date().toISOString(), '2099-01-01T00:00:00Z')
}

const addNote = (
  sqlite: Database,
  sender: string,
  recipient: string,
  body: string,
  extra: { replyTo?: number; anonymous?: number; status?: string; demo?: number; sentAt?: string } = {}
) => {
  sqlite
    .prepare(
      `INSERT INTO notes (sender_id, recipient_id, body, anonymous, status, demo, reply_to, sent_at, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, '2026-12-20T00:00:00.000Z')`
    )
    .run(
      sender,
      recipient,
      body,
      extra.anonymous ?? 1,
      extra.status ?? 'sent',
      extra.demo ?? 0,
      extra.replyTo ?? null,
      extra.sentAt ?? '2026-12-25T12:00:00.000Z'
    )
}

const getNotes = async (env: any): Promise<any> => {
  const res = await handleSiteRequest(
    new Request('http://localhost/api/card/notes', { headers: { cookie: 'xmas_card=resptok' } }),
    { env } as any
  )
  if (!res) throw new Error('no route')
  expect(res.status).toBe(200)
  const data: any = await res.json()
  expect(data.ok).toBe(true)
  return data
}

describe('card page responses', () => {
  test('shows the maker response under the note it answers, and nothing else', async () => {
    const { sqlite, env } = setup()
    loginSession(sqlite)
    addNote(sqlite, 'USENDER01', MAKER, 'merry christmas, hope the cats are well')
    addNote(sqlite, 'USENDER02', MAKER, 'a note nobody answered')
    // The maker's own response to the first note.
    addNote(sqlite, MAKER, 'USENDER01', 'thank you so much!', { replyTo: 1, anonymous: 1 })
    // Not the maker's response, not yet sent, and a demo reply: none show.
    addNote(sqlite, 'USENDER02', 'USENDER01', 'someone else replied', { replyTo: 1 })
    addNote(sqlite, MAKER, 'USENDER01', 'still being reviewed', { replyTo: 2, status: 'pending' })
    addNote(sqlite, MAKER, 'USENDER02', 'a demo reply', { replyTo: 2, demo: 1 })

    const data = await getNotes(env)
    expect(data.responses['1']).toEqual([{ body: 'thank you so much!', anonymous: true, sentAt: '2026-12-25T12:00:00.000Z' }])
    expect(data.responses['2']).toBeUndefined()
    // The response itself stays an ordinary received note nowhere: it went to
    // the original sender, so it is not in the maker's received list at all.
    expect(data.notes.map((n: any) => n.id).sort()).toEqual([1, 2])
  })

  test('an empty received list carries no responses', async () => {
    const { sqlite, env } = setup()
    loginSession(sqlite)
    const data = await getNotes(env)
    expect(data.notes).toEqual([])
    expect(data.responses).toEqual({})
  })

  test('generating a card still snapshots only the received notes', async () => {
    const { sqlite, env } = setup()
    loginSession(sqlite)
    addNote(sqlite, 'USENDER01', MAKER, 'merry christmas, hope the cats are well')
    addNote(sqlite, MAKER, 'USENDER01', 'thank you so much!', { replyTo: 1, anonymous: 1 })

    const res = await handleSiteRequest(
      new Request('http://localhost/api/card/generate', {
        method: 'POST',
        headers: { cookie: 'xmas_card=resptok', 'content-type': 'application/json', origin: 'http://localhost' },
        body: JSON.stringify({ noteIds: [1] }),
      }),
      { env } as any
    )
    expect(res?.status).toBe(200)
    const data: any = await res!.json()
    expect(data.ok).toBe(true)
    // The printed card stays the received notes alone: the response rides
    // along on the page, never in the snapshot.
    const row = sqlite
      .prepare('SELECT notes_json FROM card_generations WHERE user_id = ?1')
      .get(MAKER) as any
    expect(JSON.parse(row.notes_json)).toEqual([
      { sender: 'anon', body: 'merry christmas, hope the cats are well', anonymous: true },
    ])
  })
})
