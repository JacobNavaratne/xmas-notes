// The thank-you DM: it names the person who tapped "say thanks", once per
// note, and says nothing at all to an opted-out sender.

import { beforeEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { runThanks } from '../src/flow-thanks'
import { insertNote } from '../src/notes'
import { clearSettingsCache } from '../src/settings'
import { clearUserCache } from '../src/users'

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

let posted: { channel: string; text: string }[] = []

let usersFail = false

function stubFetch(): typeof fetch {
  let ts = 100
  return (async (input: any, init?: any) => {
    const url = new URL(String(input))
    const method = url.pathname.split('/api/')[1] ?? ''
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    let data: any = { ok: true }
    if (method === 'conversations.open') {
      data = { ok: true, channel: { id: `D-${(body.users ?? [body.user])[0]}` } }
    } else if (method === 'chat.postMessage') {
      ts += 1
      posted.push({ channel: body.channel, text: body.text })
      data = { ok: true, ts: String(ts) }
    } else if (method === 'users.info') {
      if (usersFail) data = { ok: false, error: 'user_not_found' }
      else
        data = {
          ok: true,
          user: { id: url.searchParams.get('user'), name: 'someone', profile: { display_name: 'alisha' }, tz: 'UTC' },
        }
    }
    return new Response(JSON.stringify(data), { status: 200 })
  }) as unknown as typeof fetch
}

function setup() {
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
  } as any
  return { sqlite, env }
}

async function sentNote(env: any): Promise<number> {
  return insertNote(env.DB, {
    sender_id: SANTA,
    recipient_id: RECIP,
    body: 'a christmas note',
    anonymous: false,
    demo: false,
  }).then(async (id: number) => {
    await env.DB
      .prepare("UPDATE notes SET sent_at = ?1, status = 'sent' WHERE id = ?2")
      .bind(new Date().toISOString(), id)
      .run()
    return id
  })
}

beforeEach(() => {
  posted = []
  usersFail = false
  globalThis.fetch = stubFetch()
  clearSettingsCache()
  clearUserCache()
})

describe('the thank-you DM', () => {
  test('it names the person who said thanks', async () => {
    const { env } = setup()
    const id = await sentNote(env)
    await runThanks(env, RECIP, String(id))
    expect(posted).toHaveLength(1)
    expect(posted[0]!.channel).toBe(`D-${SANTA}`)
    expect(posted[0]!.text).toBe('alisha said thank you for the christmas note you sent ❤️')
  })

  test('a failed name lookup degrades to a live mention, never a raw id', async () => {
    const { env } = setup()
    usersFail = true
    const id = await sentNote(env)
    await runThanks(env, RECIP, String(id))
    expect(posted[0]!.text).toContain('<@URECIP0001>')
  })

  test('one thank-you per note, ever', async () => {
    const { env } = setup()
    const id = await sentNote(env)
    await runThanks(env, RECIP, String(id))
    await runThanks(env, RECIP, String(id))
    expect(posted).toHaveLength(1)
  })

  test('an opted-out sender gets no DM (the thanks is consumed), and a bystander cannot claim it', async () => {
    const { env, sqlite } = setup()
    const id = await sentNote(env)
    // A bystander is not the recipient, so their tap claims nothing.
    await runThanks(env, 'UBYSTAND1', String(id))
    expect(posted).toHaveLength(0)
    // Opted out means no DMs from the bot; the claim still lands, so the
    // thank-you has been spent by the time the sender opts back in.
    sqlite.prepare('UPDATE people SET opted_out = 1 WHERE user_id = ?').run(SANTA)
    await runThanks(env, RECIP, String(id))
    expect(posted).toHaveLength(0)
    expect(
      (sqlite.prepare('SELECT thanked_at FROM notes WHERE id = ?').get(id) as any)?.thanked_at
    ).toBeTruthy()
    await runThanks(env, RECIP, String(id))
    expect(posted).toHaveLength(0)
  })
})
