import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { clearNameCache } from '../orchard/names'
import { clearStatsCache, handleSiteRequest } from '../orchard/site'
import { clearWrappedCache } from '../orchard/wrapped'
import {
  clearWrappedDeckCache,
  renderWrappedPage,
  wrappedAvatar,
  wrappedDeckInput,
  wrappedEmoji,
} from '../orchard/wrapped-deck'
import { defaultWrappedCopy, loadWrappedCopy, parseWrappedCopy } from '../orchard/wrapped-copy'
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
  return {
    prepare: (sql: string) => make(sql),
    async batch(statements: any[]) {
      const out = []
      for (const s of statements) out.push(await s.run())
      return out
    },
  }
}

const OWNER = 'U0AEYDUCLKF'
const REVIEWER = 'U0REVIEWER1'
const SENDER = 'U0SENDER001'
const SHY = 'U0SHYSENDR1'

const site = 'https://xmas.dino.icu'
const get = (env: any, path: string, cookie = '') =>
  handleSiteRequest(new Request(site + path, { headers: cookie ? { cookie } : {} }), { env } as any)
const post = (env: any, path: string, body: unknown, cookie: string) =>
  handleSiteRequest(
    new Request(site + path, {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', origin: site },
      body: JSON.stringify(body),
    }),
    { env } as any
  )

// A signed-in admin: the owner, with a dashboard session.
function adminCookie(sqlite: Database): string {
  sqlite.exec(`INSERT OR IGNORE INTO people (user_id, first_seen, is_admin) VALUES ('${OWNER}', '2026-12-01T00:00:00.000Z', 1)`)
  sqlite
    .prepare('INSERT OR REPLACE INTO site_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
    .run(createHash('sha256').update('admintok').digest('hex'), OWNER, new Date().toISOString(), '2099-01-01T00:00:00Z')
  return 'xmas_admin=admintok'
}

function release(sqlite: Database): void {
  sqlite.exec("INSERT OR REPLACE INTO settings (key, value) VALUES ('wrapped_released', '1')")
  clearSettingsCache()
}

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
  clearWrappedDeckCache()
  clearStatsCache()
  clearNameCache()
})
afterEach(() => {
  globalThis.fetch = realFetch
  clearSettingsCache()
  clearWrappedCache()
  clearWrappedDeckCache()
  clearStatsCache()
  clearNameCache()
})

describe('the goodbye slideshow numbers', () => {
  test('come from the wrapped stats, plus the few the deck counts itself', async () => {
    const { env } = seeded()
    const { stats, extras, you } = await wrappedDeckInput(env, null)
    expect(you).toBeNull()
    // Rejected notes were written but never went out; demo notes are not part of the event.
    expect(stats.totals.notesWritten).toBe(4)
    expect(stats.totals.notesDelivered).toBe(2)
    expect(stats.totals.thankYous).toBe(1)
    // Two human decisions by REVIEWER on sent notes, one rejection, one by OWNER.
    expect(extras.humanReviews).toBe(4)
    expect(extras.reviewers.map((p) => p.userId)).toEqual([REVIEWER, OWNER])
    expect(extras.namedSenders).toBe(1)
  })

  test('fill the gaps between days and mark the busiest', async () => {
    const { env } = seeded()
    const page = renderWrappedPage(await wrappedDeckInput(env, null), defaultWrappedCopy(env), (rel) => `/site/${rel}`)
    // 10 to 14 December: five bars, the quiet days included, one of them the peak.
    expect(page.match(/class="bar[ "]/g)?.length).toBe(5)
    expect(page.match(/class="bar peak"/g)?.length).toBe(1)
    expect(page).toContain('busiest day: <b>12 Dec</b>')
  })

  test('never put a name to an anonymous note', async () => {
    const { env } = seeded()
    const input = await wrappedDeckInput(env, null)
    expect(input.stats.topSenders.map((p) => p.userId)).toEqual([SENDER])
    const page = renderWrappedPage(input, defaultWrappedCopy(env), (rel) => `/site/${rel}`)
    expect(page).not.toContain(SHY)
  })

  test('survive an empty database', async () => {
    const { env, sqlite } = seeded()
    sqlite.exec('DELETE FROM notes')
    const input = await wrappedDeckInput(env, null)
    expect(input.stats.totals.notesWritten).toBe(0)
    expect(input.extras.avgReviewSeconds).toBeNull()
    const page = renderWrappedPage(input, defaultWrappedCopy(env), (rel) => `/site/${rel}`)
    expect(page).toContain('nobody yet.')
    expect(page).not.toContain('NaN')
  })
})

describe('the goodbye slideshow page', () => {
  test('once released is public, escapes names and credits everyone', async () => {
    const { env, sqlite } = seeded()
    release(sqlite)
    const res = await get(env, '/wrapped')
    expect(res?.status).toBe(200)
    expect(res?.headers.get('content-type')).toContain('text/html')
    const page = await res!.text()
    expect(page).toContain('&lt;b&gt;Sam&lt;/b&gt; &amp; co')
    expect(page).not.toContain('<b>Sam</b>')
    for (const credit of ['Jacob Navaratne', 'Freddie Yershon', 'Will Kitch', 'Trulle123', 'CC BY-SA 4.0', 'Riley', 'hugs bot']) {
      expect(page).toContain(credit)
    }
    // Every slide carries the card credit, so every saved PNG does too.
    expect(page.match(/class="slide-foot"/g)?.length).toBe(9)
    expect(page.match(/card design by <a href="https:\/\/www\.trulle123\.se/g)?.length).toBe(9)
    // The thank-you four, then the rest of the stats, the credits last.
    expect([...page.matchAll(/data-slide="([a-z]+)"/g)].map((m) => m[1])).toEqual([
      'wrap', 'numbers', 'boards', 'season', 'words', 'kindness', 'topten', 'you', 'credits',
    ])
    expect(page).toContain('id="w-music"')
    expect(page).toContain('gr0za-christmas-christmas-music-639246.mp3')
    expect(page).toContain('id="w-music-volume"')
    expect(page).toContain(' loop ')
  })

  test('keeps your own numbers for you alone', async () => {
    const { env, sqlite } = seeded()
    release(sqlite)
    const anon = await (await get(env, '/wrapped'))!.text()
    expect(anon).toContain('Want to see your own numbers?')
    expect(anon).toContain('/oauth/start?flow=card&next=%2Fwrapped')
    expect(anon).not.toContain('Nice one,')

    sqlite
      .prepare('INSERT INTO card_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(createHash('sha256').update('cardtok').digest('hex'), SENDER, new Date().toISOString(), '2099-01-01T00:00:00Z')
    const mine = await (await get(env, '/wrapped', 'xmas_card=cardtok'))!.text()
    expect(mine).toContain('Nice one, &lt;b&gt;Sam&lt;/b&gt; &amp; co.')
    expect(mine).toContain('notes you wrote')
    expect(mine).toContain('data-copy="my christmas notes wrapped')
    expect(mine).not.toContain('Want to see your own numbers?')
    // The deck an open page polls is the viewer's own too.
    const deck = (await (await get(env, '/api/public/wrapped/deck', 'xmas_card=cardtok'))!.json()) as any
    expect(deck.html).toContain('Nice one,')
    expect(((await (await get(env, '/api/public/wrapped/deck'))!.json()) as any).html).not.toContain('Nice one,')
  })

  test('serves the numbers as json', async () => {
    const { env, sqlite } = seeded()
    release(sqlite)
    const res = await get(env, '/api/wrapped')
    expect(res?.status).toBe(200)
    expect(((await res!.json()) as any).totals.notesWritten).toBe(4)
  })

  test('hands an open page a new deck only when something on it changed', async () => {
    const { env, sqlite } = seeded()
    release(sqlite)
    const page = await (await get(env, '/wrapped'))!.text()
    const version = /data-version="([a-f0-9]{16})"/.exec(page)?.[1]
    expect(version).toBeTruthy()
    const same = (await (await get(env, `/api/public/wrapped/deck?v=${version}`))!.json()) as any
    expect(same).toEqual({ ok: true, version, changed: false })

    sqlite.exec("UPDATE notes SET thanked_at = '2026-12-25T12:00:00.000Z' WHERE thanked_at IS NULL AND demo = 0")
    clearWrappedCache()
    clearWrappedDeckCache()
  clearWrappedDeckCache()
    const fresh = (await (await get(env, `/api/public/wrapped/deck?v=${version}`))!.json()) as any
    expect(fresh.changed).toBe(true)
    expect(fresh.version).not.toBe(version)
    expect(fresh.html.match(/class="slide"/g)?.length).toBe(9)
  })
})

describe('releasing the goodbye slideshow', () => {
  test('is off by default: nobody but a signed-in admin can tell it exists', async () => {
    const { env, sqlite } = seeded()
    globalThis.fetch = (async () => new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/png' } })) as any
    // Null is what any path that was never there gives: the plain 404.
    for (const path of ['/wrapped', '/api/wrapped', '/api/public/wrapped/deck', `/api/public/avatar/${REVIEWER}`, '/api/public/emoji/yay']) {
      expect(await get(env, path)).toBeNull()
    }
    const home = await (await get(env, '/'))!.text()
    expect(home).not.toContain('/wrapped')
    expect(await (await get(env, '/intro'))!.text()).not.toContain('/wrapped')

    const cookie = adminCookie(sqlite)
    const preview = await get(env, '/wrapped', cookie)
    expect(preview?.status).toBe(200)
    expect(await preview!.text()).toContain('only admins see this')
    const face = await get(env, `/api/public/avatar/${REVIEWER}`, cookie)
    expect(face?.status).toBe(200)
    expect(face?.headers.get('cache-control')).toContain('private')
  })

  test('an admin releases it from the dashboard, and can take it back down', async () => {
    const { env, sqlite } = seeded()
    const cookie = adminCookie(sqlite)
    expect((await post(env, '/admin/api/wrapped/release', { released: true }, ''))?.status).toBe(401)
    expect(await get(env, '/wrapped')).toBeNull()

    const on = await post(env, '/admin/api/wrapped/release', { released: true }, cookie)
    expect(((await on!.json()) as any).wrapped.released).toBe(true)
    const page = await get(env, '/wrapped')
    expect(page?.status).toBe(200)
    expect(await page!.text()).not.toContain('only admins see this')
    expect(await (await get(env, '/'))!.text()).toContain('href="/wrapped"')
    expect(sqlite.query("SELECT action FROM audit WHERE action LIKE 'wrapped_%'").all()).toEqual([
      { action: 'wrapped_release' },
    ])

    await post(env, '/admin/api/wrapped/release', { released: false }, cookie)
    expect(await get(env, '/wrapped')).toBeNull()
  })
})

describe('editing the goodbye slideshow', () => {
  test('an admin changes the words and the credits', async () => {
    const { env, sqlite } = seeded()
    release(sqlite)
    const cookie = adminCookie(sqlite)
    const res = await post(
      env,
      '/admin/api/wrapped/copy',
      {
        text: { wrapTitle: 'So long <3', byeLine: '', creditsTitle: '  Thanks,\n everyone  ' },
        makers: [
          { name: 'Jacob Navaratne', role: 'made it', url: 'https://jacob.navaratne.uk/', slackId: OWNER },
          { name: 'Robin <i>Helper</i>', role: 'stickers', url: '', slackId: 'U0NEWMAKER1' },
        ],
        host: { name: 'Will Kitch', role: '@wkc', url: 'https://github.com/glimmercharger', slackId: 'U09A2B4JQ0G' },
      },
      cookie
    )
    expect(res?.status).toBe(200)
    const page = await (await get(env, '/wrapped'))!.text()
    expect(page).toContain('<h1>So long &lt;3</h1>')
    expect(page).toContain('<h2>Thanks, everyone</h2>')
    // Left empty, a line falls back to its default.
    expect(page).toContain('Merry Christmas and Hacky Holidays!')
    expect(page).toContain('Robin &lt;i&gt;Helper&lt;/i&gt;')
    expect(page).not.toContain('Freddie Yershon')
    // The card credit is not something the form can remove.
    expect(page.match(/card design by <a href="https:\/\/www\.trulle123\.se/g)?.length).toBe(9)

    // Only what differs from the defaults is stored, and a new maker's face is let through.
    const stored = JSON.parse((sqlite.query("SELECT value FROM settings WHERE key = 'wrapped_copy'").get() as any).value)
    expect(Object.keys(stored.text)).toEqual(['wrapTitle', 'creditsTitle'])
    expect(stored.host).toBeUndefined()
    globalThis.fetch = (async () => new Response(new Uint8Array([1]), { headers: { 'content-type': 'image/png' } })) as any
    expect(await wrappedAvatar(env, 'U0NEWMAKER1')).not.toBeNull()
    expect(await wrappedAvatar(env, 'U078VN0UU2K')).toBeNull()

    await post(env, '/admin/api/wrapped/copy', { reset: true }, cookie)
    expect(await loadWrappedCopy(env)).toEqual(defaultWrappedCopy(env))
    expect(await (await get(env, '/wrapped'))!.text()).toContain('Freddie Yershon')
  })

  test('refuses text that will not fit and credits that are not real', async () => {
    const { env, sqlite } = seeded()
    const cookie = adminCookie(sqlite)
    const base = defaultWrappedCopy(env)
    const bad: unknown[] = [
      { text: { wrapTitle: 'x'.repeat(200) } },
      { makers: [] },
      { makers: Array.from({ length: 5 }, () => base.makers[0]) },
      { makers: [{ name: '', role: 'made it', url: '', slackId: '' }] },
      { makers: [{ ...base.makers[0], url: 'javascript:alert(1)' }] },
      { makers: [{ ...base.makers[0], url: 'http://plain.example/' }] },
      { host: { ...base.host, slackId: '../../etc/passwd' } },
    ]
    for (const body of bad) {
      expect('error' in parseWrappedCopy(env, body)).toBe(true)
      expect((await post(env, '/admin/api/wrapped/copy', body, cookie))?.status).toBe(400)
    }
    expect(sqlite.query("SELECT value FROM settings WHERE key = 'wrapped_copy'").get()).toBeNull()
    // Signed out, nothing is saved either.
    expect((await post(env, '/admin/api/wrapped/copy', { text: { wrapTitle: 'hi' } }, ''))?.status).toBe(401)
  })
})

describe('the avatar proxy', () => {
  const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47])

  test('only fetches faces that are on the page, once', async () => {
    const { env, sqlite } = seeded()
    release(sqlite)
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

    // Custom emoji: only the ones on the emoji wall.
    sqlite.exec("UPDATE notes SET body = body || ' :yay: :yay:' WHERE status = 'sent' AND demo = 0")
    clearWrappedCache()
    clearWrappedDeckCache()
    asked.length = 0
    expect(await wrappedEmoji(env, 'never-used')).toBeNull()
    expect(await wrappedEmoji(env, '../users/x')).toBeNull()
    expect(asked).toEqual([])
    expect((await wrappedEmoji(env, 'yay'))?.type).toBe('image/png')
    expect(asked).toEqual(['https://cachet.hackclub.com/emojis/yay/r'])
    expect((await get(env, '/api/public/emoji/yay'))?.status).toBe(200)
    expect((await get(env, '/api/public/emoji/never-used'))?.status).toBe(404)

    // An emoji only you used is on your slide alone: its picture is yours alone too.
    const crowd = Array.from({ length: 12 }, (_, i) => `:crowd${i}: :crowd${i}:`).join(' ')
    sqlite
      .prepare("INSERT INTO notes (sender_id, recipient_id, body, anonymous, status, created_at, sent_at, demo) VALUES (?, 'U0RECIP0002', ?, 0, 'sent', '2026-12-13T10:00:00.000Z', '2026-12-25T00:00:00.000Z', 0)")
      .run(SHY, crowd)
    sqlite.exec("UPDATE notes SET body = body || ' :mine:' WHERE id = 1")
    sqlite
      .prepare('INSERT INTO card_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(createHash('sha256').update('cardtok').digest('hex'), SENDER, new Date().toISOString(), '2099-01-01T00:00:00Z')
    clearWrappedCache()
    clearWrappedDeckCache()
    expect((await get(env, '/api/public/emoji/mine'))?.status).toBe(404)
    const mine = await get(env, '/api/public/emoji/mine', 'xmas_card=cardtok')
    expect(mine?.status).toBe(200)
    expect(mine?.headers.get('cache-control')).toContain('private')
    expect((await get(env, '/api/public/emoji/crowd3'))?.headers.get('cache-control')).toContain('public')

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
