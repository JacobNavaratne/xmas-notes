// Anonymous feedback: the button, the composer, and the guarantees that make
// it worth having — no sender identity in any stored row, any log, or any
// Slack payload; the daily cap keyed by a rotating hash; AI-rejected copies
// reach no human.

import { beforeEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { openFeedback, submitFeedback } from '../src/flow-feedback'
import { homeBlocks } from '../src/home'
import { clearSettingsCache } from '../src/settings'
import { clearUserCache } from '../src/users'
import { clearReviewerCache } from '../src/roles'
import { M, fmt } from '../src/messages'
import { BODY_MAX } from '../src/flow-send'
import { FEEDBACK_PER_USER_PER_DAY } from '../src/rate'

const SENDER = 'UFEEDBACK1'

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

// Every chat.postMessage, chat.update and views.open, in order.
let posted: { method: string; channel: string; text: string; blocks: any[] | undefined }[] = []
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
        choices: [
          {
            message: {
              content: JSON.stringify({ badness: aiBadness, reason: 'the reason', review_note: 'look here' }),
            },
          },
        ],
        model: 'test-model',
      }
    } else if (method === 'conversations.open') {
      data = { ok: true, channel: { id: `D-${(body.users ?? [body.user])[0]}` } }
    } else if (method === 'chat.postMessage' || method === 'chat.update') {
      ts += 1
      posted.push({ method, channel: body.channel, text: body.text, blocks: body.blocks })
      data = { ok: true, ts: String(ts) }
    } else if (method === 'views.open') {
      views.push(body.view)
      data = { ok: true }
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
  sqlite
    .prepare(`INSERT INTO people (user_id, first_seen) VALUES (?, '2026-12-01T00:00:00Z')`)
    .run(SENDER)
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
  return {
    waitUntil: (p: Promise<unknown>) => waits.push(Promise.resolve(p)),
  }
}

function payload(userId: string, text: string): any {
  return {
    user: { id: userId },
    view: {
      state: {
        values: {
          block_feedback_body: {
            body: {
              type: 'rich_text',
              elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text }] }],
            },
          },
        },
      },
    },
  }
}

function rows(sqlite: Database, sql: string, ...params: unknown[]): any[] {
  return sqlite.query(sql).all(...(params as any[])) as any[]
}

function channelPosts() {
  return posted.filter((p) => p.channel === 'C_REV')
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
  clearReviewerCache()
})

describe('the feedback button and modal', () => {
  test('the home tab offers feedback next to the write button while submissions are open', async () => {
    const { env, sqlite } = setup()
    const now = Date.now()
    sqlite
      .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('submissions_open', ?1), ('submissions_close', ?2)")
      .run(new Date(now - 86_400_000).toISOString(), new Date(now + 86_400_000).toISOString())
    clearSettingsCache()
    const open = JSON.stringify(await homeBlocks(env, SENDER, 'notes'))
    expect(open).toContain('feedback_open')
    expect(open).toContain('write_note')
  })

  test('feedback stays on the home tab after submissions close', async () => {
    const { env, sqlite } = setup()
    sqlite
      .prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('submissions_open', ?1), ('submissions_close', ?2)")
      .run(new Date(Date.now() - 48 * 3600_000).toISOString(), new Date(Date.now() - 3600_000).toISOString())
    clearSettingsCache()
    const after = JSON.stringify(await homeBlocks(env, SENDER, 'notes'))
    expect(after).not.toContain('write_note')
    expect(after).toContain('feedback_open')
  })

  test('the modal is one rich text composer with the anonymity promise up front', async () => {
    const { env } = setup()
    await openFeedback(env, SENDER, 'trig1')
    expect(views).toHaveLength(1)
    const view = views[0]!
    expect(view.callback_id).toBe('feedback_submit')
    const block = view.blocks.find((b: any) => b.block_id === 'block_feedback_body')
    expect(block.element.type).toBe('rich_text_input')
    expect(JSON.stringify(view.blocks)).toContain(M.feedbackIntro)
  })
})

describe('submitting feedback', () => {
  test('the happy path: one anonymous card in the review channel and a thank-you DM', async () => {
    const { env, sqlite } = setup()
    const res = await submitFeedback(env, payload(SENDER, 'the countdown page is off by one'), ctx())
    expect(res).toEqual({})
    await Promise.all(waits)

    const row = rows(sqlite, 'SELECT * FROM feedback')[0]!
    expect(row.body).toBe('the countdown page is off by one')
    expect(row.status).toBe('posted')
    expect(row.ai_decision).toBe('approved')
    expect(row.review_ts).toBeTruthy()

    const cards = channelPosts()
    expect(cards).toHaveLength(1)
    const flat = JSON.stringify(cards[0]!.blocks)
    expect(flat).toContain(M.feedbackCardHeader)
    expect(flat).toContain('the countdown page is off by one')
    expect(flat).toContain('approved')

    expect(dms()).toHaveLength(1)
    expect(dms()[0]!.text).toBe(M.feedbackThanks)

    const audit = rows(sqlite, 'SELECT * FROM audit')
    expect(audit).toHaveLength(1)
    expect(audit[0]!.actor_id).toBe('')
    expect(audit[0]!.action).toBe('feedback_received')
  })

  test('no identity anywhere: not in the card, the audit, the logs, or the cap key', async () => {
    const { env, sqlite } = setup()
    await submitFeedback(env, payload(SENDER, 'something honest'), ctx())
    await Promise.all(waits)

    // The only message addressed to the sender is their own DM; its channel
    // id is theirs by construction. Everything else must be identity-free.
    const card = JSON.stringify(channelPosts()[0]!)
    expect(card).not.toContain(SENDER)
    expect(dms().every((p) => p.channel === `D-${SENDER}`)).toBe(true)

    const audit = rows(sqlite, 'SELECT * FROM audit')
    expect(JSON.stringify(audit)).not.toContain(SENDER)
    const logs = rows(sqlite, 'SELECT * FROM debug_log')
    expect(JSON.stringify(logs)).not.toContain(SENDER)
    // The cap key is a hash, never the id, and it is salted per day.
    const keys = rows(sqlite, "SELECT key FROM rate_events WHERE kind = 'feedback_user'")
    expect(keys).toHaveLength(1)
    expect(keys[0]!.key).toMatch(/^[0-9a-f]{64}$/)
    expect(keys[0]!.key).not.toContain(SENDER)
    // The stored row has nothing to identify anyone with.
    const row = rows(sqlite, 'SELECT * FROM feedback')[0]!
    expect(JSON.stringify(row)).not.toContain(SENDER)
  })

  test('AI-rejected feedback reaches no human, and the sender alone is told', async () => {
    const { env, sqlite } = setup()
    aiBadness = 9
    const res = await submitFeedback(env, payload(SENDER, 'something awful'), ctx())
    expect(res).toEqual({})
    await Promise.all(waits)

    expect(channelPosts()).toHaveLength(0)
    const row = rows(sqlite, 'SELECT * FROM feedback')[0]!
    expect(row.status).toBe('rejected')
    expect(row.ai_decision).toBe('rejected')
    expect(dms()).toHaveLength(1)
    expect(dms()[0]!.text).toBe(M.feedbackRejected)
    const audit = rows(sqlite, 'SELECT * FROM audit')
    expect(audit[0]!.action).toBe('feedback_rejected')
  })

  test('without AI the card still lands, marked for human judgement', async () => {
    const { env, sqlite } = setup({ ai: false })
    const res = await submitFeedback(env, payload(SENDER, 'plain feedback'), ctx())
    expect(res).toEqual({})
    await Promise.all(waits)

    const row = rows(sqlite, 'SELECT * FROM feedback')[0]!
    expect(row.status).toBe('posted')
    expect(row.ai_decision).toBeNull()
    expect(JSON.stringify(channelPosts()[0]!.blocks)).toContain(M.feedbackCardNoAi)
    expect(dms()[0]!.text).toBe(M.feedbackThanks)
  })

  test('the fourth submission of the day is refused', async () => {
    const { env } = setup()
    for (let i = 0; i < FEEDBACK_PER_USER_PER_DAY; i++) {
      const res: any = await submitFeedback(env, payload(SENDER, `note ${i}`), ctx())
      expect(res).toEqual({})
      await Promise.all(waits)
    }
    const fourth: any = await submitFeedback(env, payload(SENDER, 'one too many'), ctx())
    expect(fourth.response_action).toBe('errors')
    expect(fourth.errors.block_feedback_body).toBe(fmt(M.feedbackErrRate, { cap: FEEDBACK_PER_USER_PER_DAY }))
    expect(channelPosts()).toHaveLength(FEEDBACK_PER_USER_PER_DAY)
  })

  test('a banned person is refused before anything is stored', async () => {
    const { env, sqlite } = setup()
    sqlite.prepare('UPDATE people SET banned = 1, banned_reason = ? WHERE user_id = ?').run('nope', SENDER)
    const res: any = await submitFeedback(env, payload(SENDER, 'hello'), ctx())
    expect(res.response_action).toBe('errors')
    expect(res.errors.block_feedback_body).toBe(M.errSenderBanned)
    await Promise.all(waits)
    expect(rows(sqlite, 'SELECT * FROM feedback')).toHaveLength(0)
    expect(posted).toHaveLength(0)
  })

  test('an empty or oversized body is refused in the modal', async () => {
    const { env } = setup()
    const empty: any = await submitFeedback(env, payload(SENDER, '   '), ctx())
    expect(empty.errors.block_feedback_body).toBe(M.feedbackErrEmpty)
    const long: any = await submitFeedback(env, payload(SENDER, 'x'.repeat(BODY_MAX + 1)), ctx())
    expect(long.errors.block_feedback_body).toBe(fmt(M.feedbackErrTooLong, { max: BODY_MAX }))
    await Promise.all(waits)
  })
})
