import { beforeEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { handleSiteRequest } from '../orchard/site'
import {
  clearWrappedCache,
  wrappedPersonalStats,
  wrappedPublicStats,
} from '../orchard/wrapped'
import { clearWrappedDeckCache } from '../orchard/wrapped-deck'
import { clearNameCache } from '../orchard/names'
import { clearSettingsCache } from '../src/settings'
import { clearReviewerCache } from '../src/roles'
import { clearUserCache } from '../src/users'

const S1 = 'UWRAPS001'
const S2 = 'UWRAPS002'
const R1 = 'UWRAPR001'
const R2 = 'UWRAPR002'
const R3 = 'UWRAPR003'
const R4 = 'UWRAPR004'
const SESSION = 'wrapped-session-token'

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

function setup() {
  const sqlite = new Database(':memory:')
  const dir = path.join(import.meta.dir, '..', 'migrations')
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(dir, file), 'utf8'))
  }
  for (const id of [S1, S2, R1, R2, R3, R4]) {
    sqlite.prepare("INSERT INTO people (user_id, first_seen) VALUES (?, '2026-12-01T00:00:00Z')").run(id)
  }
  sqlite
    .prepare("INSERT INTO user_names (user_id, name, display, real) VALUES (?, 's1', 'Sender One', '')")
    .run(S1)
  sqlite
    .prepare("INSERT INTO user_names (user_id, name, display, real) VALUES (?, 'r1', 'Recipient One', '')")
    .run(R1)

  const note = `INSERT INTO notes
    (sender_id, recipient_id, body, anonymous, status, created_at, sent_at, thanked_at, wish_back_at, reply_to, demo, bulk_group)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  const add = (values: unknown[]) => {
    const r = sqlite.prepare(note).run(...(values as any[])) as any
    return Number(r.lastInsertRowid)
  }
  const n1 = add([S1, R1, 'merry christmas :yay: 🎉', 0, 'sent', '2026-12-25T12:00:00Z', '2026-12-25T12:00:00Z', '2026-12-25T12:05:00Z', null, null, 0, null])
  add([S2, R1, 'secret :neocat_heart:', 1, 'sent', '2026-12-25T12:01:00Z', '2026-12-25T12:01:00Z', null, '2026-12-25T12:06:00Z', null, 0, null])
  add([S1, R2, 'a reply', 0, 'sent', '2026-12-25T12:02:00Z', '2026-12-25T12:02:00Z', null, null, n1, 0, null])
  add([S1, R3, 'still waiting', 0, 'pending', '2026-12-25T12:03:00Z', null, null, null, null, 0, null])
  add([S1, R4, 'approved note', 0, 'approved', '2026-12-25T12:04:00Z', null, null, null, null, 0, 3])
  add([S1, R4, 'rejected note', 0, 'rejected', '2026-12-25T12:05:00Z', null, null, null, null, 0, null])
  add([S1, R4, 'withdrawn note', 0, 'withdrawn', '2026-12-25T12:06:00Z', null, null, null, null, 0, null])
  add([S1, R1, 'demo note', 0, 'sent', '2026-12-25T12:07:00Z', '2026-12-25T12:07:00Z', null, null, null, 1, null])

  sqlite
    .prepare(
      "INSERT INTO note_images (id, note_id, mime, size, created_at, url) VALUES ('img-wrap', ?, 'image/png', 10, '2026-12-25T12:00:00Z', 'https://cdn.example/img.png')"
    )
    .run(n1)
  sqlite
    .prepare(
      "INSERT INTO card_generations (user_id, generation, to_name, options_json, notes_json, token, created_at) VALUES (?, '1234', 'Recipient One', '{\"style\":\"classic\"}', '[]', ?, '2026-12-25T12:00:00Z')"
    )
    .run(S1, 'a'.repeat(32))
  sqlite
    .prepare(
      "INSERT INTO card_generations (user_id, generation, to_name, options_json, notes_json, token, created_at) VALUES (?, '5678', 'Someone', '{\"style\":\"gold\"}', '[]', ?, '2026-12-25T12:01:00Z')"
    )
    .run(R1, 'b'.repeat(32))
  sqlite
    .prepare('INSERT INTO card_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(createHash('sha256').update(SESSION).digest('hex'), S1, '2026-12-25T00:00:00Z', '2099-01-01T00:00:00Z')
  // /wrapped stays hidden until an admin releases it: these tests are about
  // what it shows once it is out.
  sqlite.exec("INSERT INTO settings (key, value) VALUES ('wrapped_released', '1')")
  return { sqlite, env: { DB: d1Shim(sqlite), SLACK_BOT_TOKEN: '' } as any }
}

beforeEach(() => {
  clearWrappedCache()
  clearWrappedDeckCache()
  clearSettingsCache()
  clearReviewerCache()
  clearUserCache()
  clearNameCache()
})

describe('Christmas Notes Wrapped stats', () => {
  test('aggregates notes, emojis, thank-yous, cards and top people without note bodies', async () => {
    const { env } = setup()
    const s = await wrappedPublicStats(env)
    expect(s.totals.notesWritten).toBe(7)
    expect(s.totals.notesDelivered).toBe(3)
    expect(s.totals.anonymousDelivered).toBe(1)
    expect(s.totals.anonymousPercent).toBeCloseTo(33.333, 1)
    expect(s.totals.thankYous).toBe(1)
    expect(s.totals.wishBacks).toBe(1)
    expect(s.totals.repliesWritten).toBe(1)
    expect(s.totals.repliesDelivered).toBe(1)
    expect(s.totals.bulkWritten).toBe(1)
    expect(s.totals.notesRejected).toBe(1)
    expect(s.totals.notesWithdrawn).toBe(1)
    expect(s.totals.images).toBe(1)
    expect(s.totals.notesWithImages).toBe(1)
    expect(s.totals.cardsGenerated).toBe(2)
    expect(s.totals.cardMakers).toBe(2)
    expect(s.writing.totalEmojis).toBe(3)
    expect(s.writing.notesWithEmoji).toBe(2)
    expect(s.writing.averageCharacters).toBeGreaterThan(0)
    expect(s.writing.topEmojis.some((e) => e.kind === 'custom' && e.name === 'neocat_heart')).toBe(true)
    expect(s.cards.topStyles[0]?.style).toBe('classic')
    // Replies are excluded from the public recipient board.
    expect(s.topRecipients).toEqual([{ userId: R1, name: 'Recipient One', total: 2 }])
    // Anonymous notes and replies are excluded from the public sender board.
    expect(s.topSenders[0]).toEqual({ userId: S1, name: 'Sender One', total: 3 })
    // No note body leaked anywhere in the payload.
    const raw = JSON.stringify(s)
    expect(raw).not.toContain('merry christmas')
    expect(raw).not.toContain('secret')
    expect(raw).not.toContain('a reply')
  })

  test('personal stats stay scoped to the signed-in user', async () => {
    const { env } = setup()
    const sender = await wrappedPersonalStats(env, S1)
    expect(sender.name).toBe('Sender One')
    // The reply is counted as a reply, not as a fourth note.
    expect(sender.notesWritten).toBe(3)
    expect(sender.notesDelivered).toBe(1)
    expect(sender.peopleWrittenTo).toBe(3)
    expect(sender.notesReceived).toBe(0)
    expect(sender.thankYousReceived).toBe(1)
    expect(sender.repliesSent).toBe(1)
    expect(sender.repliesReceived).toBe(0)
    expect(sender.cardsGenerated).toBe(1)
    expect(sender.emojisUsed).toBe(2)
    expect(sender.topEmojis.some((e) => e.name === 'yay')).toBe(true)

    const recipient = await wrappedPersonalStats(env, R1)
    expect(recipient.name).toBe('Recipient One')
    expect(recipient.notesReceived).toBe(2)
    expect(recipient.anonymousReceived).toBe(1)
    expect(recipient.thankYousGiven).toBe(1)
    expect(recipient.wishBacksGiven).toBe(1)
    expect(recipient.cardsGenerated).toBe(1)
    expect(JSON.stringify(recipient)).not.toContain('merry christmas')
  })

  test('a reply never counts as a note, so personal stats match the leaderboards', async () => {
    const { env } = setup()
    // R2 only ever got a reply: no notes received, nobody on the board.
    const replied = await wrappedPersonalStats(env, R2)
    expect(replied.notesReceived).toBe(0)
    expect(replied.peopleReceivedFrom).toBe(0)
    expect(replied.repliesReceived).toBe(1)

    const s = await wrappedPublicStats(env)
    expect(s.topRecipients.some((r) => r.userId === R2)).toBe(false)
    for (const row of s.topRecipients) {
      expect((await wrappedPersonalStats(env, row.userId)).notesReceived).toBe(row.total)
    }
  })

  test('/wrapped renders the experience and the old stat tabs are gone from /', async () => {
    const { env } = setup()
    const wrapped = await handleSiteRequest(new Request('http://localhost/wrapped'), { env } as any)
    expect(wrapped!.status).toBe(200)
    const wrappedHtml = await wrapped!.text()
    expect(wrappedHtml).toContain('wrapped-page')
    expect(wrappedHtml).toContain('wrapped.js')
    expect(wrappedHtml).toContain('wrapped.css')
    // Signed out, the "your wrapped" slide offers the way in.
    expect(wrappedHtml).toContain('data-signin')

    const home = await handleSiteRequest(new Request('http://localhost/'), { env } as any)
    const homeHtml = await home!.text()
    expect(homeHtml).toContain('href="/wrapped"')
    for (const tab of ['people', 'leaderboard', 'daily', 'schedule', 'orchard']) {
      expect(homeHtml).toContain(`data-tab="${tab}"`)
    }
    expect(homeHtml).not.toContain('data-tab="notes"')
    expect(homeHtml).not.toContain('data-tab="approved"')
    expect(homeHtml).not.toContain('data-tab="delivered"')
    expect(homeHtml).toContain('view-stat')
  })

  test('/api/wrapped returns public stats and personal stats only when signed in', async () => {
    const { env } = setup()
    const anon = await handleSiteRequest(new Request('http://localhost/api/wrapped'), { env } as any)
    expect(anon!.status).toBe(200)
    const anonData = (await anon!.json()) as any
    expect(anonData.ok).toBe(true)
    expect(anonData.personal).toBeNull()
    expect(anonData.totals.notesDelivered).toBe(3)
    const anonRaw = JSON.stringify(anonData)
    expect(anonRaw).not.toContain('merry christmas')

    const authed = await handleSiteRequest(
      new Request('http://localhost/api/wrapped', { headers: { cookie: `xmas_card=${SESSION}` } }),
      { env } as any
    )
    const authedData = (await authed!.json()) as any
    expect(authedData.personal.name).toBe('Sender One')
    expect(authedData.personal.notesWritten).toBe(3)
  })
})
