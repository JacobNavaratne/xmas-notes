// Bulk access applications: the admin DM buttons, the dashboard endpoint,
// and every way a decision must not happen twice or by the wrong person.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import {
  BULK_DECISIONS_PER_ADMIN_PER_DAY,
  decideBulkApplication,
  getBulkApplication,
  listPendingBulkApplications,
  submitBulkApply,
} from '../src/bulk'
import { handleSiteRequest } from '../orchard/site'
import { clearReviewerCache } from '../src/roles'
import { clearSettingsCache } from '../src/settings'
import { clearUserCache } from '../src/users'
import { M } from '../src/messages'

const ADMIN = 'UADMIN0001'
const APPLICANT = 'UAPPLY001'
const OWNER = 'UOWNER0001'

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

// Every chat.postMessage and chat.update, in order.
let posted: { method: string; channel: string; text: string; blocks: any[] | undefined }[] = []
let dmsFail = false

function stubFetch(): typeof fetch {
  let ts = 100
  return (async (input: any, init?: any) => {
    const url = new URL(String(input))
    const method = url.pathname.split('/api/')[1] ?? ''
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    let data: any = { ok: true }
    if (method === 'conversations.open') {
      if (dmsFail) data = { ok: false, error: 'user_not_found' }
      else data = { ok: true, channel: { id: `D-${(body.users ?? [body.user])[0]}` } }
    } else if (method === 'chat.postMessage' || method === 'chat.update') {
      if (dmsFail) data = { ok: false, error: 'channel_not_found' }
      else {
        ts += 1
        posted.push({ method, channel: body.channel, text: body.text, blocks: body.blocks })
        data = { ok: true, ts: String(ts) }
      }
    } else if (method === 'users.info') {
      data = { ok: true, user: { id: url.searchParams.get('user'), name: 'someone', profile: {}, tz: 'UTC' } }
    } else if (method === 'views.publish') {
      data = { ok: true }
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
  for (const [id, adminFlag] of [
    [ADMIN, 1],
    [OWNER, 1],
    [APPLICANT, 0],
  ] as const) {
    sqlite
      .prepare(`INSERT INTO people (user_id, first_seen, is_admin) VALUES (?, '2026-12-01T00:00:00Z', ?)`)
      .run(id, adminFlag)
  }
  const env = {
    DB: d1Shim(sqlite),
    OWNER_ID: OWNER,
    SLACK_BOT_TOKEN: 'x',
    REVIEW_CHANNEL_ID: 'C_REV',
    HELP_CHANNEL_ID: 'C_HELP',
  } as any
  return { sqlite, env }
}

// A real application, applied by the applicant and announced to both admins.
async function apply(env: any, reason = 'i run a secret santa') {
  return submitBulkApply(env, {
    user: { id: APPLICANT },
    view: {
      state: { values: { block_bulk_apply_reason: { reason: { value: reason } } } },
    },
  })
}

const row = (sqlite: Database, id: number) =>
  sqlite.query('SELECT * FROM bulk_applications WHERE id = ?').get(id) as any
const setting = (sqlite: Database, k: string) =>
  (sqlite.query('SELECT value FROM settings WHERE key = ?').get(k) as any)?.value ?? ''

beforeEach(() => {
  posted = []
  dmsFail = false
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

describe('submitBulkApply', () => {
  test('stores the application and DMs admins a copy with approve/reject buttons', async () => {
    const { sqlite, env } = setup()
    const r = await apply(env)
    expect(r).toEqual({})
    const apps = listPendingBulkApplicationsCache(sqlite)
    expect(apps).toHaveLength(1)
    expect(apps[0].user_id).toBe(APPLICANT)
    expect(apps[0].status).toBe('pending')
    // Two admins are in the setup, so two copies: the applicant line, their
    // reason quoted, a hint, then the buttons with the application id.
    expect(posted).toHaveLength(2)
    for (const p of posted) {
      expect(p.channel.startsWith('D-')).toBe(true)
      expect(p.text).toBe(M.bulkApplyDm.replace('{user}', APPLICANT))
      expect((p.blocks?.[0]?.text?.text ?? '').includes('<@' + APPLICANT + '>')).toBe(true)
      expect(p.blocks?.[1]?.text?.text).toContain('>i run a secret santa')
      const buttons = p.blocks?.[3]?.elements ?? []
      expect(buttons.map((b: any) => b.action_id)).toEqual(['bulk_app_approve', 'bulk_app_reject'])
      expect(buttons[0].value).toBe(String(apps[0].id))
    }
    const refs = JSON.parse(apps[0].dm_refs)
    expect(refs.map((r: any) => r.channel)).toEqual(posted.map((p) => p.channel))
    const audit = sqlite.query('SELECT action, target FROM audit').all() as any[]
    expect(audit.some((a) => a.action === 'bulk_apply' && a.target === `application #${apps[0].id}`)).toBe(true)
  })

  test('a re-application supersedes the old one: its DMs lose their buttons', async () => {
    const { sqlite, env } = setup()
    await apply(env, 'first reason')
    const first = listPendingBulkApplicationsCache(sqlite)[0]
    posted = []
    await apply(env, 'second reason')
    const apps = listPendingBulkApplicationsCache(sqlite)
    expect(apps).toHaveLength(1)
    expect(apps[0].reason).toBe('second reason')
    expect(row(sqlite, first.id).status).toBe('superseded')
    // The two old copies were rewritten without buttons; the two new copies
    // carry buttons.
    const updates = posted.filter((p) => p.method === 'chat.update')
    expect(updates).toHaveLength(2)
    for (const u of updates) {
      expect(u.text).toBe(M.bulkAppSuperseded)
      expect(u.blocks).toEqual([])
    }
    expect(posted.filter((p) => p.method === 'chat.postMessage')).toHaveLength(2)
  })

  test('a DM failure that reaches nobody keeps the row but asks to retry', async () => {
    const { sqlite, env } = setup()
    dmsFail = true
    const r = await apply(env)
    expect(r).toEqual({ response_action: 'errors', errors: { block_bulk_apply_reason: M.errActionFailed } })
    expect(listPendingBulkApplicationsCache(sqlite)).toHaveLength(1)
  })
})

// listPendingBulkApplications returns a promise; grab the rows straight from
// the database where a test just needs them.
function listPendingBulkApplicationsCache(sqlite: Database): any[] {
  return sqlite.query("SELECT * FROM bulk_applications WHERE status = 'pending' ORDER BY id DESC").all() as any[]
}

describe('decideBulkApplication', () => {
  test('approve adds the applicant to bulk_access, DMs them, and rewrites the admin copies', async () => {
    const { sqlite, env } = setup()
    await apply(env)
    const app = listPendingBulkApplicationsCache(sqlite)[0]
    posted = []
    const r = await decideBulkApplication(env, ADMIN, app.id, 'approve')
    expect(r.ok).toBe(true)
    expect(setting(sqlite, 'bulk_access')).toContain(APPLICANT)
    // One DM to the applicant with the good news, two rewrites of the admin
    // copies without buttons.
    const dms = posted.filter((p) => p.method === 'chat.postMessage')
    expect(dms.map((p) => p.text)).toEqual([expect.stringContaining('bulk access')])
    const updates = posted.filter((p) => p.method === 'chat.update')
    expect(updates).toHaveLength(2)
    expect(updates[0]?.text).toContain(`<@${APPLICANT}>`)
    expect(updates[0]?.blocks).toEqual([])
    const audit = sqlite.query('SELECT action, actor_id, target FROM audit').all() as any[]
    expect(audit.some((a) => a.action === 'bulk_access_grant' && a.target === APPLICANT)).toBe(true)
    expect(row(sqlite, app.id).status).toBe('approved')
    expect(row(sqlite, app.id).decided_by).toBe(ADMIN)
  })

  test('reject tells the applicant politely and touches no settings', async () => {
    const { sqlite, env } = setup()
    await apply(env)
    const app = listPendingBulkApplicationsCache(sqlite)[0]
    posted = []
    const r = await decideBulkApplication(env, ADMIN, app.id, 'reject')
    expect(r.ok).toBe(true)
    expect(setting(sqlite, 'bulk_access')).toBe('')
    const dms = posted.filter((p) => p.method === 'chat.postMessage')
    expect(dms).toHaveLength(1)
    expect(dms[0]?.text).toBe(M.bulkAccessDeclined)
    const audit = sqlite.query('SELECT action FROM audit').all() as any[]
    expect(audit.some((a) => a.action === 'bulk_access_deny')).toBe(true)
    expect(row(sqlite, app.id).status).toBe('rejected')
  })

  test('a second click on the same buttons is a quiet no-op', async () => {
    const { sqlite, env } = setup()
    await apply(env)
    const app = listPendingBulkApplicationsCache(sqlite)[0]
    await decideBulkApplication(env, ADMIN, app.id, 'approve')
    posted = []
    const again = await decideBulkApplication(env, ADMIN, app.id, 'approve')
    expect(again).toEqual({ ok: false, why: 'not_pending' })
    expect(posted).toHaveLength(0)
    const audit = sqlite.query('SELECT action FROM audit').all() as any[]
    expect(audit.filter((a) => a.action === 'bulk_access_grant')).toHaveLength(1)
  })

  test('a superseded copy can no longer be decided', async () => {
    const { sqlite, env } = setup()
    await apply(env, 'first')
    const first = listPendingBulkApplicationsCache(sqlite)[0]
    await apply(env, 'second')
    posted = []
    const r = await decideBulkApplication(env, ADMIN, first.id, 'approve')
    expect(r).toEqual({ ok: false, why: 'not_pending' })
    expect(posted).toHaveLength(0)
    expect(setting(sqlite, 'bulk_access')).toBe('')
  })

  test('an unknown application id does nothing', async () => {
    const { env } = setup()
    expect(await decideBulkApplication(env, ADMIN, 9999, 'approve')).toEqual({
      ok: false,
      why: 'not_found',
    })
  })

  test('a non-admin clicking the buttons gets nothing', async () => {
    const { sqlite, env } = setup()
    await apply(env)
    const app = listPendingBulkApplicationsCache(sqlite)[0]
    posted = []
    const r = await decideBulkApplication(env, APPLICANT, app.id, 'approve')
    expect(r).toEqual({ ok: false, why: 'forbidden' })
    expect(posted).toHaveLength(0)
    expect(setting(sqlite, 'bulk_access')).toBe('')
    expect(row(sqlite, app.id).status).toBe('pending')
    const audit = sqlite.query('SELECT action FROM audit').all() as any[]
    expect(audit.some((a) => a.action.startsWith('bulk_access_'))).toBe(false)
  })

  test('the applicant can never decide their own application, even as an admin', async () => {
    const { sqlite, env } = setup()
    // An admin who applies anyway (their own id is skipped as a DM target).
    const r0 = await submitBulkApply(env, {
      user: { id: ADMIN },
      view: { state: { values: { block_bulk_apply_reason: { reason: { value: '' } } } } },
    })
    expect(r0).toEqual({})
    const app = listPendingBulkApplicationsCache(sqlite)[0]
    expect(app.user_id).toBe(ADMIN)
    const r = await decideBulkApplication(env, ADMIN, app.id, 'approve')
    expect(r).toEqual({ ok: false, why: 'forbidden' })
    expect(row(sqlite, app.id).status).toBe('pending')
  })

  test('deciding is rate limited per admin per day', async () => {
    const { sqlite, env } = setup()
    for (let i = 0; i < BULK_DECISIONS_PER_ADMIN_PER_DAY; i++) {
      sqlite
        .prepare("INSERT INTO rate_events (kind, key, created_at) VALUES ('bulk_app_decide', ?, ?)")
        .run(ADMIN, new Date().toISOString())
    }
    sqlite
      .prepare("INSERT INTO bulk_applications (user_id, reason, status, created_at, dm_refs) VALUES (?, '', 'pending', ?, '[]')")
      .run(APPLICANT, new Date().toISOString())
    const app = listPendingBulkApplicationsCache(sqlite)[0]
    const r = await decideBulkApplication(env, ADMIN, app.id, 'approve')
    expect(r).toEqual({ ok: false, why: 'rate_limited' })
    expect(row(sqlite, app.id).status).toBe('pending')
  })
})

describe('the dashboard bulk-applications API', () => {
  let runtime: any
  let sqlite: Database

  const cookieFor = (userId: string) => {
    const token = 'testtoken123'
    sqlite
      .prepare('INSERT OR REPLACE INTO site_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(createHash('sha256').update(token).digest('hex'), userId, new Date().toISOString(), '2099-01-01T00:00:00Z')
    return `xmas_admin=${token}`
  }

  const post = async (path: string, userId = ADMIN): Promise<Response> => {
    const res = await handleSiteRequest(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { cookie: cookieFor(userId), 'content-type': 'application/json' },
        body: '{}',
      }),
      runtime
    )
    if (!res) throw new Error('no route matched')
    return res
  }

  beforeEach(() => {
    const s = setup()
    sqlite = s.sqlite
    runtime = { env: s.env, db: s.env.DB, pool: {}, close: async () => {} }
  })

  test('an admin approves from the dashboard, one canonical path with the buttons', async () => {
    await apply(runtime.env)
    const app = listPendingBulkApplicationsCache(sqlite)[0]
    posted = []
    const res = await post(`/admin/api/bulk-applications/${app.id}/approve`)
    expect(res.status).toBe(200)
    expect(setting(sqlite, 'bulk_access')).toContain(APPLICANT)
    expect(row(sqlite, app.id).status).toBe('approved')
  })

  test('a second decision comes back as 409 and decides nothing', async () => {
    await apply(runtime.env)
    const app = listPendingBulkApplicationsCache(sqlite)[0]
    await post(`/admin/api/bulk-applications/${app.id}/approve`)
    const res = await post(`/admin/api/bulk-applications/${app.id}/reject`)
    expect(res.status).toBe(409)
    expect(row(sqlite, app.id).status).toBe('approved')
  })

  test('the applicant has no admin session, so the gate refuses them before anything', async () => {
    await apply(runtime.env)
    const app = listPendingBulkApplicationsCache(sqlite)[0]
    const res = await post(`/admin/api/bulk-applications/${app.id}/approve`, APPLICANT)
    expect(res.status).toBe(401)
    // The handler-level self-decision guard is covered above (admin applying
    // for themselves); nothing moved here either way.
    expect(row(sqlite, app.id).status).toBe('pending')
    expect(setting(sqlite, 'bulk_access')).toBe('')
  })

  test('an unknown application is a 404', async () => {
    const res = await post('/admin/api/bulk-applications/9999/approve')
    expect(res.status).toBe(404)
  })

  test('the pending list rides in the admin data payload', async () => {
    await apply(runtime.env)
    const res = await handleSiteRequest(
      new Request('http://localhost/admin/api/data', { headers: { cookie: cookieFor(ADMIN) } }),
      runtime
    )
    expect(res?.status).toBe(200)
    const data: any = await res?.json()
    expect(data.bulkApplications).toHaveLength(1)
    expect(data.bulkApplications[0].user_id).toBe(APPLICANT)
    expect(data.bulkApplications[0].status).toBe('pending')
  })
})
