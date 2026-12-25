// Backfill of stale "someone said thank you" DMs: match by timestamp, then
// chat.update the existing bubble with the thanker's name.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import {
  LEGACY_THANKS_TEXT,
  backfillThanksDms,
  matchThanksDms,
  type ThankedNote,
} from '../src/backfill'
import { M, fmt } from '../src/messages'
import { clearUserCache } from '../src/users'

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

const SENDER = 'USENDER0001'
const THANKER_A = 'UANKERA0001'
const THANKER_B = 'UANKERB0001'

let updates: { channel: string; ts: string; text: string }[] = []

function stubFetch(): typeof fetch {
  return (async (input: any, init?: any) => {
    const url = new URL(String(input))
    const method = url.pathname.split('/api/')[1] ?? ''
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    let data: any = { ok: true }
    if (method === 'conversations.open') data = { ok: true, channel: { id: 'DSENDER' } }
    else if (method === 'conversations.history') {
      data = {
        ok: true,
        messages: [
          {
            ts: '1798138977.307959',
            text: LEGACY_THANKS_TEXT,
          },
          {
            ts: '1798139056.383619',
            text: fmt(M.thanksReceived, { who: 'Already Named' }),
          },
          {
            ts: '1798117363.175759',
            text: LEGACY_THANKS_TEXT,
          },
          {
            ts: '1798000000.000000',
            text: LEGACY_THANKS_TEXT,
          },
        ],
      }
    } else if (method === 'users.info') {
      const userId = String(body.user ?? url.searchParams.get('user') ?? '')
      data = { ok: true, user: { id: userId, profile: { display_name: `Name of ${userId}` } } }
    } else if (method === 'chat.update') {
      updates.push({ channel: body.channel, ts: body.ts, text: body.text })
      data = { ok: true }
    }
    return new Response(JSON.stringify(data), { status: 200 })
  }) as typeof fetch
}

const realFetch = globalThis.fetch

beforeEach(() => {
  updates = []
  clearUserCache()
  globalThis.fetch = stubFetch()
})

afterEach(() => {
  globalThis.fetch = realFetch
})

describe('matchThanksDms', () => {
  const notes: ThankedNote[] = [
    { id: 1, sender_id: SENDER, recipient_id: THANKER_A, thanked_at: '2026-12-24T19:02:57.098Z' },
    { id: 2, sender_id: SENDER, recipient_id: THANKER_B, thanked_at: '2026-12-24T13:02:42.988Z' },
  ]

  test('pairs each legacy DM with the nearest thanked note', () => {
    const matches = matchThanksDms(
      [
        { ts: '1798138977.307959', text: LEGACY_THANKS_TEXT },
        { ts: '1798117363.175759', text: LEGACY_THANKS_TEXT },
      ],
      notes
    )
    expect(matches).toEqual([
      { ts: '1798138977.307959', noteId: 1, thankerId: THANKER_A },
      { ts: '1798117363.175759', noteId: 2, thankerId: THANKER_B },
    ])
  })

  test('ignores already-named or unrelated DMs and notes outside tolerance', () => {
    expect(
      matchThanksDms(
        [
          { ts: '1798138977.307959', text: fmt(M.thanksReceived, { who: 'Someone Else' }) },
          { ts: '1798000000.000000', text: LEGACY_THANKS_TEXT },
        ],
        notes
      )
    ).toEqual([])
  })

  test('refuses ambiguous clicks where two thankers share a timestamp', () => {
    const ambiguous = [
      ...notes,
      { id: 3, sender_id: SENDER, recipient_id: 'UOTHER000001', thanked_at: '2026-12-24T19:02:57.100Z' },
    ]
    expect(
      matchThanksDms([{ ts: '1798138977.307959', text: LEGACY_THANKS_TEXT }], ambiguous)
    ).toEqual([])
  })
})

describe('backfillThanksDms', () => {
  test('dry run matches without calling chat.update', async () => {
    const sqlite = new Database(':memory:')
    sqlite.exec(
      'CREATE TABLE notes (id INTEGER PRIMARY KEY, sender_id TEXT, recipient_id TEXT, thanked_at TEXT, status TEXT)'
    )
    sqlite.query(
      'INSERT INTO notes (id, sender_id, recipient_id, thanked_at, status) VALUES (?, ?, ?, ?, ?)'
    ).run(1, SENDER, THANKER_A, '2026-12-24T19:02:57.098Z', 'sent')
    sqlite.query(
      'INSERT INTO notes (id, sender_id, recipient_id, thanked_at, status) VALUES (?, ?, ?, ?, ?)'
    ).run(2, SENDER, THANKER_B, '2026-12-24T13:02:42.988Z', 'sent')
    const env = { DB: d1Shim(sqlite), SLACK_BOT_TOKEN: 'xoxb-test' } as any

    const stats = await backfillThanksDms(env, { delayMs: 0 })
    expect(stats.senders).toBe(1)
    expect(stats.legacyDms).toBe(3)
    expect(stats.matched).toBe(2)
    expect(stats.updated).toBe(0)
    expect(updates).toEqual([])
  })

  test('apply rewrites only stale DMs with the thanker name', async () => {
    const sqlite = new Database(':memory:')
    sqlite.exec(
      'CREATE TABLE notes (id INTEGER PRIMARY KEY, sender_id TEXT, recipient_id TEXT, thanked_at TEXT, status TEXT)'
    )
    sqlite.query(
      'INSERT INTO notes (id, sender_id, recipient_id, thanked_at, status) VALUES (?, ?, ?, ?, ?)'
    ).run(1, SENDER, THANKER_A, '2026-12-24T19:02:57.098Z', 'sent')
    sqlite.query(
      'INSERT INTO notes (id, sender_id, recipient_id, thanked_at, status) VALUES (?, ?, ?, ?, ?)'
    ).run(2, SENDER, THANKER_B, '2026-12-24T13:02:42.988Z', 'sent')
    const env = { DB: d1Shim(sqlite), SLACK_BOT_TOKEN: 'xoxb-test' } as any

    const stats = await backfillThanksDms(env, { apply: true, delayMs: 0 })
    expect(stats.matched).toBe(2)
    expect(stats.updated).toBe(2)
    expect(updates).toEqual([
      {
        channel: 'DSENDER',
        ts: '1798138977.307959',
        text: fmt(M.thanksReceived, { who: `Name of ${THANKER_A}` }),
      },
      {
        channel: 'DSENDER',
        ts: '1798117363.175759',
        text: fmt(M.thanksReceived, { who: `Name of ${THANKER_B}` }),
      },
    ])
  })
})
