import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { bulkApplyModal, submitBulkApply, BULK_APPLIES_PER_USER_PER_DAY } from '../src/bulk'
import { homeBlocks } from '../src/home'
import { clearSettingsCache } from '../src/settings'
import { clearReviewerCache } from '../src/roles'
import { clearUserCache } from '../src/users'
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
const APPLICANT = 'UAPPLICANT'
const ADMIN = 'UADMIN001'

let posted: { channel: string; text: string; blocks?: any[] }[] = []
let dmsFail = false
let failChannel: string | null = null

function stubFetch(): typeof fetch {
  return (async (input: any, init?: any) => {
    const url = new URL(String(input))
    const method = url.pathname.split('/api/')[1] ?? ''
    let data: any = { ok: true }
    if (method === 'conversations.open') {
      const body = JSON.parse(init?.body ?? '{}')
      const id = (body.users ?? [body.user])[0]
      data = { ok: true, channel: { id: `D-${id}` } }
    } else if (method === 'chat.postMessage') {
      const body = JSON.parse(init?.body ?? '{}')
      if (dmsFail || body.channel === failChannel) data = { ok: false, error: 'channel_not_found' }
      else posted.push({ channel: body.channel, text: body.text, blocks: body.blocks })
    }
    return new Response(JSON.stringify(data), { status: 200 })
  }) as unknown as typeof fetch
}

function setup(overrides: Record<string, string> = {}) {
  const sqlite = new Database(':memory:')
  const dir = path.join(import.meta.dir, '..', 'migrations')
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(dir, file), 'utf8'))
  }
  sqlite
    .prepare(
      "INSERT INTO people (user_id, first_seen, is_admin) VALUES (?, '2026-12-01T00:00:00.000Z', 1)"
    )
    .run(ADMIN)
  for (const [key, value] of Object.entries(overrides)) {
    sqlite.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value)
  }
  const env = {
    DB: d1Shim(sqlite),
    OWNER_ID: OWNER,
    HELP_CHANNEL_ID: 'C_HELP',
    REVIEW_CHANNEL_ID: 'C_REV',
  } as any
  return { sqlite, env }
}

const applyPayload = (over: Record<string, any> = {}) => ({
  user: { id: APPLICANT },
  view: {
    state: {
      values: {
        block_bulk_apply_reason: { reason: { value: 'I want to thank the whole <@URECXX> team at once' } },
      },
    },
  },
  ...over,
})

beforeEach(() => {
  posted = []
  dmsFail = false
  failChannel = null
  globalThis.fetch = stubFetch()
  clearSettingsCache()
  clearReviewerCache()
  clearUserCache()
})

afterEach(() => {
  clearSettingsCache()
  clearReviewerCache()
  clearUserCache()
})

describe('the bulk tab for people without access', () => {
  test('the tab is visible with an apply button, not the composer', async () => {
    const { env } = setup()
    const blocks = await homeBlocks(env, APPLICANT, 'bulk')
    const actionIds = blocks
      .flatMap((b: any) => (b.type === 'actions' ? b.elements : []))
      .map((e: any) => e.action_id)
    expect(actionIds).toContain('home_tab_bulk')
    expect(actionIds).toContain('bulk_apply')
    expect(actionIds).not.toContain('bulk_new')
  })

  test('a person on the bulk access list still gets the composer', async () => {
    const { env } = setup({ bulk_access: APPLICANT })
    const blocks = await homeBlocks(env, APPLICANT, 'bulk')
    const actionIds = blocks
      .flatMap((b: any) => (b.type === 'actions' ? b.elements : []))
      .map((e: any) => e.action_id)
    expect(actionIds).toContain('bulk_new')
    expect(actionIds).not.toContain('bulk_apply')
  })
})

describe('bulkApplyModal', () => {
  test('one optional reason input, sane title', () => {
    const view: any = bulkApplyModal()
    expect(view.callback_id).toBe('bulk_apply')
    expect(view.title.text.length).toBeLessThanOrEqual(24)
    const block = view.blocks[0]
    expect(block.block_id).toBe('block_bulk_apply_reason')
    expect(block.optional).toBe(true)
    expect(block.element.max_length).toBe(500)
  })
})

describe('submitBulkApply', () => {
  test('DMs every admin with the applicant and the quoted reason, and audits', async () => {
    const { sqlite, env } = setup()
    const r = await submitBulkApply(env, applyPayload())
    expect(r).toEqual({})
    // The owner and the is_admin people row, but not the applicant themself.
    const channels = posted.map((p) => p.channel).sort()
    expect(channels).toEqual([`D-${ADMIN}`, `D-${OWNER}`])
    for (const p of posted) {
      expect(p.text).toBe(M.bulkApplyDm.replace('{user}', APPLICANT))
      // The reason is quoted and the mention inside it is defanged
      // (escapeBody only escapes the mention-form "<", leaving links alone).
      expect(p.blocks?.[0]?.text?.text).toContain('&lt;@URECXX>')
    }
    const audit = sqlite.query("SELECT action, target FROM audit WHERE action = 'bulk_apply'").all() as any[]
    expect(audit).toHaveLength(1)
    expect(audit[0].target).toBe('2 admins')
  })

  test('an empty reason still applies, with no quoted block', async () => {
    const { env } = setup()
    const payload = applyPayload()
    payload.view.state.values.block_bulk_apply_reason.reason.value = '  '
    const r = await submitBulkApply(env, payload)
    expect(r).toEqual({})
    expect(posted.every((p) => !p.blocks)).toBe(true)
  })

  test('a failed DM to one admin does not sink the rest', async () => {
    const { sqlite, env } = setup()
    failChannel = `D-${OWNER}`
    const r = await submitBulkApply(env, applyPayload())
    expect(r).toEqual({})
    expect(posted.map((p) => p.channel)).toEqual([`D-${ADMIN}`])
    const audit = sqlite.query("SELECT target FROM audit WHERE action = 'bulk_apply'").all() as any[]
    expect(audit[0].target).toBe('1 admins')
  })

  test('when no admin can be reached, the submission errors inline', async () => {
    const { env } = setup()
    dmsFail = true
    const r: any = await submitBulkApply(env, applyPayload())
    expect(r.response_action).toBe('errors')
    expect(r.errors.block_bulk_apply_reason).toBe(M.errActionFailed)
  })

  test('a per-user daily cap stops a DM flood', async () => {
    const { env } = setup()
    for (let i = 0; i < BULK_APPLIES_PER_USER_PER_DAY; i++) {
      const r = await submitBulkApply(env, applyPayload())
      expect(r).toEqual({})
    }
    const before = posted.length
    const r: any = await submitBulkApply(env, applyPayload())
    expect(r.response_action).toBe('errors')
    expect(r.errors.block_bulk_apply_reason).toBe(M.bulkApplyRate)
    expect(posted.length).toBe(before)
  })
})
