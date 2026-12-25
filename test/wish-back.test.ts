// Wish them back: the button under a delivered note opens a short named
// message to the note's sender. One wish per note, AI-reviewed, refunded
// when rejected, and refused for anyone who is not the recipient.

import { beforeEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { WISH_MAX, openWishBack, submitWishBack } from '../src/flow-thanks'
import { buildDeliveryMessages } from '../src/delivery'
import { insertNote } from '../src/notes'
import { clearSettingsCache } from '../src/settings'
import { clearUserCache } from '../src/users'
import { M, fmt } from '../src/messages'

const SANTA = 'USANTA0001'
const RECIP = 'URECIP0001'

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
      const out: unknown[] = []
      for (const s of stmts) await s.run()
      return out
    },
  }
}

// Every chat.postMessage and views.open, in order.
let posted: { channel: string; text: string }[] = []
let views: Record<string, any>[] = []
let waits: Promise<unknown>[] = []
let aiBadness: number | null = null

function stubFetch(): typeof fetch {
  let ts = 100
  return (async (input: any, init?: any) => {
    const url = new URL(String(input))
    const method = url.pathname.split('/api/')[1] ?? ''
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    let data: any = { ok: true }
    if (String(input).includes('/chat/completions')) {
      if (aiBadness === null) return new Response('{}', { status: 500 })
      data = {
        choices: [{ message: { content: JSON.stringify({ badness: aiBadness, reason: 'the reason' }) } }],
        model: 'test-model',
      }
    } else if (method === 'conversations.open') {
      data = { ok: true, channel: { id: `D-${(body.users ?? [body.user])[0]}` } }
    } else if (method === 'chat.postMessage') {
      ts += 1
      posted.push({ channel: body.channel, text: body.text })
      data = { ok: true, ts: String(ts) }
    } else if (method === 'views.open') {
      views.push(body.view)
      data = { ok: true }
    } else if (method === 'users.info') {
      data = {
        ok: true,
        user: { id: url.searchParams.get('user'), name: 'someone', profile: { display_name: 'alisha' }, tz: 'UTC' },
      }
    }
    return new Response(JSON.stringify(data), { status: 200 })
  }) as unknown as typeof fetch
}

function setup(opts: { ai?: boolean } = {}) {
  const sqlite = new Database(':memory:')
  const dir = path.join(import.meta.dir, '..', 'migrations')
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(dir, file), 'utf8'))
  }
  for (const id of [SANTA, RECIP]) {
    sqlite
      .prepare(`INSERT INTO people (user_id, first_seen) VALUES (?, '2026-12-01T00:00:00Z')`)
      .run(id)
  }
  const env = {
    DB: d1Shim(sqlite),
    OWNER_ID: 'UOWNER0001',
    SLACK_BOT_TOKEN: 'x',
    SLACK_SIGNING_SECRET: 'test-signing-secret',
    REVIEW_CHANNEL_ID: 'C_REV',
    HELP_CHANNEL_ID: 'C_HELP',
    ...(opts.ai === false ? {} : { HACKCLUB_AI_API_KEY: 'test-ai-key' }),
  } as any
  return { sqlite, env }
}

function ctx(): any {
  return { waitUntil: (p: Promise<unknown>) => waits.push(Promise.resolve(p)) }
}

function payload(userId: string, text: string, ids: number[]): any {
  return {
    user: { id: userId },
    view: {
      private_metadata: ids.join(','),
      state: {
        values: { block_wish_body: { wish: { type: 'plain_text_input', value: text } } },
      },
    },
  }
}

async function sentNote(env: any, opts: { anonymous?: boolean } = {}): Promise<number> {
  const id = await insertNote(env.DB, {
    sender_id: SANTA,
    recipient_id: RECIP,
    body: 'a christmas note',
    anonymous: opts.anonymous ?? false,
    demo: false,
  })
  await env.DB
    .prepare("UPDATE notes SET sent_at = ?1, status = 'sent' WHERE id = ?2")
    .bind(new Date().toISOString(), id)
    .run()
  return id
}

function dms() {
  return posted.filter((p) => p.channel.startsWith('D-'))
}

beforeEach(() => {
  posted = []
  views = []
  waits = []
  aiBadness = 2
  globalThis.fetch = stubFetch()
  clearSettingsCache()
  clearUserCache()
})

describe('the wish-back button and modal', () => {
  test('the delivery message carries the single response button instead', () => {
    const note = {
      id: 7,
      sender_id: SANTA,
      recipient_id: RECIP,
      body: 'hello',
      anonymous: false,
      status: 'sent',
      created_at: '2026-12-24T00:00:00Z',
    } as any
    const message = buildDeliveryMessages([note])[0]!
    const ids = JSON.stringify(message.blocks)
    expect(ids).toContain('note_response')
    expect(ids).not.toContain('note_thanks')
    expect(ids).not.toContain('note_wish_back')
  })

  test('the modal is one short input with the not-anonymous warning', async () => {
    const { env } = setup()
    const id = await sentNote(env)
    await openWishBack(env, RECIP, String(id), 'trig1')
    expect(views).toHaveLength(1)
    const view = views[0]!
    expect(view.callback_id).toBe('wish_back_submit')
    expect(view.private_metadata).toBe(String(id))
    const block = view.blocks.find((b: any) => b.block_id === 'block_wish_body')
    expect(block.element.type).toBe('plain_text_input')
    expect(block.element.max_length).toBe(WISH_MAX)
    expect(JSON.stringify(view.blocks)).toContain(M.wishBackHint)
  })

  test('a bystander and a withdrawn note open nothing', async () => {
    const { env } = setup()
    await openWishBack(env, 'UBYSTAND1', '1', 'trig1')
    expect(views).toHaveLength(0)
    const { env: env2 } = setup()
    const id = await sentNote(env2)
    await env2.DB.prepare('UPDATE notes SET status = ?1 WHERE id = ?2').bind('retracted', id).run()
    await openWishBack(env2, RECIP, String(id), 'trig1')
    expect(views).toHaveLength(0)
  })
})

describe('submitting a wish back', () => {
  test('the wish lands with the wisher named and the note marked', async () => {
    const { env, sqlite } = setup()
    const id = await sentNote(env)
    const res = await submitWishBack(env, payload(RECIP, 'merry christmas to you too!', [id]), ctx())
    expect(res).toEqual({})
    await Promise.all(waits)

    expect(dms()).toHaveLength(1)
    expect(dms()[0]!.channel).toBe(`D-${SANTA}`)
    expect(dms()[0]!.text).toContain('alisha')
    expect(dms()[0]!.text).toContain('merry christmas to you too!')

    const row = (sqlite.prepare('SELECT wish_back_at, thanked_at FROM notes WHERE id = ?').get(id) as any)
    expect(row.wish_back_at).toBeTruthy()
    // A wish is not a thank-you: the thanks button stays spendable.
    expect(row.thanked_at).toBeNull()
  })

  test('markup in the wish is escaped, mentions included', async () => {
    const { env } = setup()
    const id = await sentNote(env)
    await submitWishBack(env, payload(RECIP, 'nice try <@U00000000>', [id]), ctx())
    await Promise.all(waits)
    expect(dms()[0]!.text).toContain('&lt;@U00000000&gt;')
  })

  test('one wish per note, ever', async () => {
    const { env } = setup()
    const id = await sentNote(env)
    await submitWishBack(env, payload(RECIP, 'first wish', [id]), ctx())
    await Promise.all(waits)
    const second: any = await submitWishBack(env, payload(RECIP, 'second wish', [id]), ctx())
    expect(second.response_action).toBe('errors')
    expect(second.errors.block_wish_body).toBe(M.wishBackErrAlready)
    await Promise.all(waits)
    expect(dms()).toHaveLength(1)
  })

  test('an AI-rejected wish reaches nobody and is refunded for a retry', async () => {
    const { env, sqlite } = setup()
    const id = await sentNote(env)
    aiBadness = 9
    await submitWishBack(env, payload(RECIP, 'something cruel', [id]), ctx())
    await Promise.all(waits)

    expect(dms().filter((p) => p.channel === `D-${SANTA}`)).toHaveLength(0)
    expect(
      dms().filter((p) => p.channel === `D-${RECIP}`)[0]!.text
    ).toBe(M.wishBackModerated)
    expect((sqlite.prepare('SELECT wish_back_at FROM notes WHERE id = ?').get(id) as any)!.wish_back_at).toBeFalsy()

    // The refund means the wisher can try again with a kinder wish.
    aiBadness = 2
    const retry = await submitWishBack(env, payload(RECIP, 'a nicer wish', [id]), ctx())
    expect(retry).toEqual({})
    await Promise.all(waits)
    expect(dms().filter((p) => p.channel === `D-${SANTA}`)).toHaveLength(1)
  })

  test('without AI the wish still lands, like a note that misses its first pass', async () => {
    const { env, sqlite } = setup({ ai: false })
    const id = await sentNote(env)
    const res = await submitWishBack(env, payload(RECIP, 'plain warm wish', [id]), ctx())
    expect(res).toEqual({})
    await Promise.all(waits)
    expect(dms().filter((p) => p.channel === `D-${SANTA}`)).toHaveLength(1)
    expect((sqlite.prepare('SELECT wish_back_at FROM notes WHERE id = ?').get(id) as any)!.wish_back_at).toBeTruthy()
  })

  test('a banned wisher and a bad body are refused before anything is claimed', async () => {
    const { env, sqlite } = setup()
    const id = await sentNote(env)
    sqlite.prepare('UPDATE people SET banned = 1, banned_reason = ? WHERE user_id = ?').run('nope', RECIP)
    const banned: any = await submitWishBack(env, payload(RECIP, 'hello', [id]), ctx())
    expect(banned.errors.block_wish_body).toBe(M.errSenderBanned)
    const empty: any = await submitWishBack(env, payload(RECIP, '   ', [id]), ctx())
    expect(empty.errors.block_wish_body).toBe(M.wishBackErrEmpty)
    const long: any = await submitWishBack(env, payload(RECIP, 'x'.repeat(WISH_MAX + 1), [id]), ctx())
    expect(long.errors.block_wish_body).toBe(fmt(M.wishBackErrTooLong, { max: WISH_MAX }))
    await Promise.all(waits)
    expect(posted).toHaveLength(0)
    expect((sqlite.prepare('SELECT wish_back_at FROM notes WHERE id = ?').get(id) as any)!.wish_back_at).toBeFalsy()
  })
})
