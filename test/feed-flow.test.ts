import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { handleEvent } from '../src/events'
import { postFeedNote, queueFeedNote, revealFeedNote } from '../src/feed'
import { clearSettingsCache } from '../src/settings'
import { clearReviewerCache } from '../src/roles'
import { M } from '../src/messages'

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

const OWNER = 'UOWNER01'
const BOT = 'UBOTID0001'
const HELP = 'C_HELP01'

let posted: { channel: string; text: string; thread_ts?: string }[] = []
let updated: { channel: string; ts: string; text?: string }[] = []
let historySaysBot = true

function stubFetch(): typeof fetch {
  return (async (input: any, init?: any) => {
    const url = new URL(String(input))
    const method = url.pathname.split('/api/')[1] ?? ''
    let data: any = { ok: true }
    if (method === 'chat.postMessage') {
      const body = JSON.parse(init?.body ?? '{}')
      posted.push({ channel: body.channel, text: body.text, thread_ts: body.thread_ts })
    } else if (method === 'chat.update') {
      const body = JSON.parse(init?.body ?? '{}')
      updated.push({ channel: body.channel, ts: body.ts, text: body.text })
    } else if (method === 'auth.test') {
      data = { ok: true, user_id: BOT }
    } else if (method === 'conversations.open') {
      data = { ok: true, channel: { id: 'D_OWNER_DM' } }
    } else if (method === 'conversations.history') {
      data = { ok: true, messages: historySaysBot ? [{ bot_id: 'B1', user: BOT }] : [{ user: 'UHUMAN1' }] }
    }
    return new Response(JSON.stringify(data), { status: 200 })
  }) as unknown as typeof fetch
}

function setup(envOverrides: Record<string, string> = {}) {
  const sqlite = new Database(':memory:')
  const dir = path.join(import.meta.dir, '..', 'migrations')
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(dir, file), 'utf8'))
  }
  const env = {
    DB: d1Shim(sqlite),
    OWNER_ID: OWNER,
    HELP_CHANNEL_ID: HELP,
    REVIEW_CHANNEL_ID: 'C_REV',
    SLACK_BOT_TOKEN: 'xoxb-test',
    ...envOverrides,
  } as any
  return { sqlite, env }
}

function makeNote(
  sqlite: Database,
  over: Partial<{ sender: string; anon: boolean; bulk: number }> = {}
): any {
  const sender = over.sender ?? 'UFAN01'
  const anon = over.anon ? 1 : 0
  const bulk = over.bulk ?? null
  const r = sqlite
    .prepare(
      "INSERT INTO notes (sender_id, recipient_id, body, anonymous, status, created_at, bulk_group) VALUES (?, 'UREC01', 'hello', ?, 'approved', '2026-12-01T00:00:00.000Z', ?)"
    )
    .run(sender, anon, bulk) as any
  return {
    id: Number(r.lastInsertRowid),
    sender_id: sender,
    recipient_id: 'UREC01',
    anonymous: anon,
    status: 'approved',
    feed_ts: null,
    bulk_group: bulk,
  }
}

function reply(over: Record<string, unknown> = {}): any {
  return {
    type: 'message',
    user: 'UFAN01',
    channel: HELP,
    thread_ts: '1700000000.000100',
    ts: '1700000100.000200',
    text: 'who is this from?',
    parent_user_id: BOT,
    ...over,
  }
}

function dmsToOwner(): { channel: string; text: string }[] {
  return posted.filter((p) => p.channel === 'D_OWNER_DM')
}

beforeEach(() => {
  posted = []
  updated = []
  historySaysBot = true
  globalThis.fetch = stubFetch()
  clearSettingsCache()
  clearReviewerCache()
})

afterEach(() => {
  clearSettingsCache()
  clearReviewerCache()
})

describe('feed wording variants', () => {
  test('non-anonymous posts vary and always name the sender', async () => {
    const { sqlite, env } = setup({ FEED_GAP_MS: '10' })
    for (let i = 0; i < 8; i++) await queueFeedNote(env, makeNote(sqlite, { sender: 'UFAN0' + (i % 2) }))
    const lines = posted.filter((p) => p.channel === HELP)
    expect(lines.length).toBe(8)
    expect(new Set(lines.map((l) => l.text)).size).toBeGreaterThanOrEqual(2)
    for (const line of lines) expect(line.text).toContain('<@UFAN0')
    // No variant leaks the recipient.
    for (const line of lines) expect(line.text).not.toContain('UREC01')
  })

  test('anonymous posts stay on the single anonymous line', async () => {
    const { sqlite, env } = setup({ FEED_GAP_MS: '10' })
    for (let i = 0; i < 4; i++) await queueFeedNote(env, makeNote(sqlite, { anon: true }))
    const lines = posted.filter((p) => p.channel === HELP)
    expect(lines.length).toBe(4)
    for (const line of lines) expect(line.text).toBe(M.feedAnonSent)
  })

  test('bulk sends post a sender-less line, pinging nobody', async () => {
    const { sqlite, env } = setup({ FEED_GAP_MS: '10' })
    for (let i = 0; i < 3; i++) await queueFeedNote(env, makeNote(sqlite, { bulk: 7 }))
    const lines = posted.filter((p) => p.channel === HELP)
    expect(lines.length).toBe(3)
    for (const line of lines) {
      expect(line.text).toBe(M.feedBulkSent)
      expect(line.text).not.toContain('<@')
    }
  })

  test('a bulk note still reveals both ends on delivery day', async () => {
    const { sqlite, env } = setup()
    const note = makeNote(sqlite, { bulk: 7 })
    await postFeedNote(env, note)
    note.feed_ts = '1700000000.000500'
    await revealFeedNote(env, note)
    expect(updated.length).toBe(1)
    expect(updated[0]?.text).toContain('<@UFAN01>')
    expect(updated[0]?.text).toContain('<@UREC01>')
  })

  test('the delivery-day reveal replaces the whole line, variant or not', async () => {
    const { sqlite, env } = setup()
    const note = makeNote(sqlite)
    await postFeedNote(env, note)
    note.feed_ts = '1700000000.000500'
    await revealFeedNote(env, note)
    expect(updated.length).toBe(1)
    expect(updated[0]?.text).toContain('<@UFAN01>')
    expect(updated[0]?.text).toContain('<@UREC01>')
  })
})

describe('feed spacing', () => {
  test('a burst is spaced out and stays in order', async () => {
    const { sqlite, env } = setup({ FEED_GAP_MS: '150' })
    // The suite's clock is frozen by other files' setSystemTime, so spacing
    // is measured by the delay the queue actually asks the event loop for.
    const delays: number[] = []
    const realSetTimeout = globalThis.setTimeout
    globalThis.setTimeout = ((fn: any, ms?: number, ...rest: any[]) => {
      delays.push(Number(ms))
      return (realSetTimeout as any)(fn, ms, ...rest)
    }) as any
    try {
      for (let i = 0; i < 3; i++) await queueFeedNote(env, makeNote(sqlite, { sender: 'UFAN0' + i }))
    } finally {
      globalThis.setTimeout = realSetTimeout
    }
    expect(posted.length).toBe(3)
    // The queue is a chain, so the order matches the queue order.
    expect(posted[0]?.text).toContain('UFAN00')
    expect(posted[1]?.text).toContain('UFAN01')
    expect(posted[2]?.text).toContain('UFAN02')
    // The second and third posts each wait at least most of the gap.
    expect(delays.filter((d) => d >= 140).length).toBeGreaterThanOrEqual(2)
  })
})

describe('thread reply pings', () => {
  test('a reply in a bot-started thread DMs the owner once', async () => {
    const { env } = setup()
    await handleEvent(env, { event_id: 'E1', event: reply() })
    const dms = dmsToOwner()
    expect(dms.length).toBe(1)
    expect(dms[0]?.text).toContain('<@UFAN01>')
    expect(dms[0]?.text).toContain('who is this from?')
    expect(dms[0]?.text).toContain(`https://slack.com/archives/${HELP}/p1700000100000200?thread_ts=1700000000.000100`)
  })

  test('the same person answering again in the same thread does not ping again', async () => {
    const { env } = setup()
    await handleEvent(env, { event_id: 'E1', event: reply() })
    await handleEvent(env, { event_id: 'E2', event: reply({ ts: '1700000200.000300', text: 'and again' }) })
    expect(dmsToOwner().length).toBe(1)
  })

  test("the owner's own replies never ping", async () => {
    const { env } = setup()
    await handleEvent(env, { event_id: 'E1', event: reply({ user: OWNER }) })
    expect(dmsToOwner().length).toBe(0)
  })

  test('a thread a human started does not ping', async () => {
    const { env } = setup()
    await handleEvent(env, { event_id: 'E1', event: reply({ parent_user_id: 'UHUMAN1' }) })
    expect(dmsToOwner().length).toBe(0)
  })

  test('without parent_user_id the thread root decides', async () => {
    const { env } = setup()
    await handleEvent(env, { event_id: 'E1', event: reply({ parent_user_id: undefined }) })
    expect(dmsToOwner().length).toBe(1)
    historySaysBot = false
    await handleEvent(env, { event_id: 'E2', event: reply({ parent_user_id: undefined, thread_ts: '1700000000.999999' }) })
    expect(dmsToOwner().length).toBe(1)
  })

  test('a different person in the same thread still gets their own ping', async () => {
    const { env } = setup()
    await handleEvent(env, { event_id: 'E1', event: reply() })
    await handleEvent(env, { event_id: 'E2', event: reply({ user: 'UFAN02' }) })
    expect(dmsToOwner().length).toBe(2)
  })

  test('the thread root itself is not a reply and does not ping', async () => {
    const { env } = setup()
    await handleEvent(env, { event_id: 'E1', event: reply({ ts: '1700000000.000100' }) })
    expect(dmsToOwner().length).toBe(0)
  })

  test('replies outside the help channel are ignored', async () => {
    const { env } = setup()
    await handleEvent(env, { event_id: 'E1', event: reply({ channel: 'C_OTHER' }) })
    expect(dmsToOwner().length).toBe(0)
  })
})
