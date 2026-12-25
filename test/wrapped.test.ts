import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { clearNameCache } from '../orchard/names'
import { clearStatsCache, handleSiteRequest } from '../orchard/site'
import { clearWrappedCache, renderWrappedPage, wrappedAvatar, wrappedData } from '../orchard/wrapped'
import { clearSettingsCache } from '../src/settings'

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
  return { prepare: (sql: string) => make(sql) }
}

const OWNER = 'U0AEYDUCLKF'
const REVIEWER = 'U0REVIEWER1'
const SENDER = 'U0SENDER001'
const SHY = 'U0SHYSENDR1'

function seeded(): { env: any; sqlite: Database } {
  const sqlite = new Database(':memory:')
  const dir = path.join(import.meta.dir, '..', 'migrations')
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(dir, file), 'utf8'))
  }
  const note = sqlite.prepare(
    'INSERT INTO notes (sender_id, recipient_id, body, anonymous, status, reviewed_by, reviewed_at, created_at, thanked_at, demo, reply_to) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
  )
  const at = (day: number) => `2026-12-${String(day).padStart(2, '0')}T10:00:00.000Z`
  const later = (day: number) => `2026-12-${String(day).padStart(2, '0')}T11:00:00.000Z`
  // Two named notes from SENDER, one of them thanked, one a reply.
  note.run(SENDER, 'U0RECIP0001', 'merry christmas to you', 0, 'sent', REVIEWER, later(10), at(10), later(25), 0, null)
  note.run(SENDER, 'U0RECIP0002', 'happy holidays', 0, 'sent', REVIEWER, later(12), at(12), null, 0, 1)
  // An anonymous note: counts everywhere except towards a name.
  note.run(SHY, 'U0RECIP0001', 'from a secret santa', 1, 'approved', OWNER, later(12), at(12), null, 0, null)
  // Rejected: written, but never went out.
  note.run(SHY, 'U0RECIP0003', 'nope', 0, 'rejected', REVIEWER, later(14), at(14), null, 0, null)
  sqlite.exec("UPDATE notes SET reject_reason = 'unkind' WHERE status = 'rejected'")
  // Demo notes are not part of the event at all.
  note.run(SENDER, 'U0RECIP0009', 'demo demo demo demo', 0, 'sent', 'demo', later(12), at(12), later(25), 1, null)
  const name = sqlite.prepare("INSERT INTO user_names (user_id, name, display, real, bot, deleted) VALUES (?, ?, ?, ?, 0, 0)")
  name.run(SENDER, 'sender', '<b>Sam</b> & co', 'Sam Sender')
  name.run(REVIEWER, 'rev', 'Riley', 'Riley Reviewer')
  name.run(OWNER, 'jacob', 'Jacob', 'Jacob Navaratne')
  return { env: { DB: d1Shim(sqlite), OWNER_ID: OWNER, SLACK_BOT_TOKEN: '' }, sqlite }
}

let realFetch: typeof fetch
beforeEach(() => {
  realFetch = globalThis.fetch
  clearSettingsCache()
  clearWrappedCache()
  clearStatsCache()
  clearNameCache()
})
afterEach(() => {
  globalThis.fetch = realFetch
  clearSettingsCache()
  clearWrappedCache()
  clearStatsCache()
  clearNameCache()
})

describe('the goodbye slideshow numbers', () => {
  test('count the real event and leave demo notes out', async () => {
    const { env } = seeded()
    const d = await wrappedData(env)
    expect(d.total).toBe(4)
    expect(d.delivered).toBe(2)
    expect(d.live).toBe(3)
    expect(d.senders).toBe(2)
    expect(d.recipients).toBe(2)
    expect(d.fullestInbox).toBe(2)
    expect(d.anonymous).toBe(1)
    expect(d.thanks).toBe(1)
    expect(d.replies).toBe(1)
    // "merry christmas to you" + "happy holidays" + "from a secret santa"
    expect(d.words).toBe(4 + 2 + 4)
    expect(d.humanReviews).toBe(4)
  })

  test('fill the gaps between days and find the busiest', async () => {
    const { env } = seeded()
    const d = await wrappedData(env)
    expect(d.daily.map((x) => x.day)).toEqual(['2026-12-10', '2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14'])
    expect(d.daily.map((x) => x.n)).toEqual([1, 0, 2, 0, 1])
    expect(d.busiest).toEqual({ day: '2026-12-12', n: 2 })
  })

  test('never put a name to an anonymous note', async () => {
    const { env } = seeded()
    const d = await wrappedData(env)
    expect(d.topSenders.map((p) => p.userId)).toEqual([SENDER])
    expect(d.topSenders[0]?.total).toBe(2)
    expect(d.reviewers.map((p) => p.userId)).toEqual([REVIEWER, OWNER])
    expect(JSON.stringify(d)).not.toContain(SHY)
  })

  test('rank inboxes by notes that went out, skipping anyone who opted out', async () => {
    const { env, sqlite } = seeded()
    let d = await wrappedData(env)
    // The anonymous note counts towards its recipient; the rejected one does not.
    expect(d.topRecipients.map((p) => [p.userId, p.total])).toEqual([
      ['U0RECIP0001', 2],
      ['U0RECIP0002', 1],
    ])
    sqlite.exec("INSERT INTO people (user_id, first_seen, opted_out) VALUES ('U0RECIP0001', '2026-12-01T00:00:00.000Z', 1)")
    clearWrappedCache()
    d = await wrappedData(env)
    expect(d.topRecipients.map((p) => p.userId)).toEqual(['U0RECIP0002'])
  })

  test('survive an empty database', async () => {
    const { env, sqlite } = seeded()
    sqlite.exec('DELETE FROM notes')
    const d = await wrappedData(env)
    expect(d.total).toBe(0)
    expect(d.daily).toEqual([])
    expect(d.busiest).toBeNull()
    expect(d.avgReviewSeconds).toBeNull()
    expect(renderWrappedPage(env, d, (rel) => `/site/${rel}`)).toContain('nobody yet.')
  })
})

describe('the goodbye slideshow page', () => {
  test('is public, escapes names and credits everyone', async () => {
    const { env } = seeded()
    const res = await handleSiteRequest(new Request('https://xmas.dino.icu/wrapped'), { env } as any)
    expect(res?.status).toBe(200)
    expect(res?.headers.get('content-type')).toContain('text/html')
    const page = await res!.text()
    expect(page).toContain('&lt;b&gt;Sam&lt;/b&gt; &amp; co')
    expect(page).not.toContain('<b>Sam</b>')
    for (const credit of ['Jacob Navaratne', 'Freddie Yershon', 'Will Kitch', 'Trulle123', 'CC BY-SA 4.0', 'Riley', 'hugs bot']) {
      expect(page).toContain(credit)
    }
    // Every slide carries the card credit, so every saved PNG does too.
    expect(page.match(/class="slide-foot"/g)?.length).toBe(4)
    expect(page.match(/card design by <a href="https:\/\/www\.trulle123\.se/g)?.length).toBe(4)
  })

  test('serves the numbers as json', async () => {
    const { env } = seeded()
    const res = await handleSiteRequest(new Request('https://xmas.dino.icu/api/public/wrapped'), { env } as any)
    expect(res?.status).toBe(200)
    expect(((await res!.json()) as { total: number }).total).toBe(4)
  })
})

describe('the avatar proxy', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])

  test('only fetches faces that are on the page, once', async () => {
    const { env } = seeded()
    const asked: string[] = []
    globalThis.fetch = (async (input: any) => {
      asked.push(String(input))
      return new Response(png, { headers: { 'content-type': 'image/png' } })
    }) as any
    expect(await wrappedAvatar(env, 'U0STRANGER1')).toBeNull()
    expect(await wrappedAvatar(env, SHY)).toBeNull()
    expect(await wrappedAvatar(env, '../../etc/passwd')).toBeNull()
    expect(asked).toEqual([])

    const first = await wrappedAvatar(env, REVIEWER)
    expect(first?.type).toBe('image/png')
    expect(await wrappedAvatar(env, REVIEWER)).toBe(first)
    expect(asked).toEqual([`https://cachet.hackclub.com/users/${REVIEWER}/r`])

    // The makers and the fullest inboxes are on the page too.
    expect(await wrappedAvatar(env, 'U078VN0UU2K')).not.toBeNull()
    expect(await wrappedAvatar(env, 'U0RECIP0001')).not.toBeNull()

    const res = await handleSiteRequest(new Request(`https://xmas.dino.icu/api/public/avatar/${REVIEWER}`), { env } as any)
    expect(res?.status).toBe(200)
    expect(res?.headers.get('content-type')).toBe('image/png')
    const refused = await handleSiteRequest(new Request('https://xmas.dino.icu/api/public/avatar/U0STRANGER1'), { env } as any)
    expect(refused?.status).toBe(404)
  })

  test('refuses anything that is not a plain picture', async () => {
    const { env } = seeded()
    globalThis.fetch = (async () =>
      new Response('<svg onload="alert(1)"/>', { headers: { 'content-type': 'image/svg+xml' } })) as any
    expect(await wrappedAvatar(env, REVIEWER)).toBeNull()
    globalThis.fetch = (async () => {
      throw new Error('cachet is down')
    }) as any
    expect(await wrappedAvatar(env, OWNER)).toBeNull()
  })
})
