import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { composePing, parsePing, sendAdminPing, adminPingModal, submitAdminPing, pingDefaults, type PingOptions } from '../src/ping'
import { homeBlocks } from '../src/home'
import { handleSiteRequest } from '../orchard/site'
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

const ADMIN = 'UPINGADMIN'
const PUBLIC_CHANNEL = 'C_PUBLIC01'

// Captures every chat.postMessage the code sends, in order.
let posted: { channel: string; text?: string; attachments?: { text: string; fallback: string }[] }[] = []
let slackFails = false
let usersFail = false
// How many roster lookups happened. The spec is none, ever.
let memberCalls = 0

function stubFetch(): typeof fetch {
  return (async (input: any, init?: any) => {
    const url = new URL(String(input))
    const method = url.pathname.split('/api/')[1] ?? ''
    let data: any = { ok: true }
    if (method === 'chat.postMessage') {
      if (slackFails) data = { ok: false, error: 'channel_not_found' }
      else {
        const body = JSON.parse(init?.body ?? '{}')
        posted.push({ channel: body.channel, text: body.text, attachments: body.attachments })
      }
    } else if (method === 'conversations.members') {
      memberCalls += 1
      data = { ok: true, members: [], response_metadata: { next_cursor: '' } }
    } else if (method === 'users.info') {
      if (usersFail) data = { ok: false, error: 'rate_limited' }
      else {
        data = {
          ok: true,
          user: { id: url.searchParams.get('user'), name: 'someone', profile: {}, tz: 'UTC' },
        }
      }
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
    .prepare("INSERT INTO people (user_id, first_seen, is_admin) VALUES (?, '2026-12-01T00:00:00.000Z', 1)")
    .run(ADMIN)
  for (const [key, value] of Object.entries(overrides)) {
    sqlite.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value)
  }
  const env = {
    DB: d1Shim(sqlite),
    OWNER_ID: ADMIN,
    HELP_CHANNEL_ID: PUBLIC_CHANNEL,
    REVIEW_CHANNEL_ID: 'C_REV',
  } as any
  return { sqlite, env }
}

const opts = (over: Partial<PingOptions> = {}): PingOptions => ({
  message: 'notes close soon!',
  mention: 'channel',
  style: 'inline',
  threadEmoji: false,
  ...over,
})

beforeEach(() => {
  posted = []
  slackFails = false
  usersFail = false
  memberCalls = 0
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

// The mention is a single broadcast token, never a roster of users.
const TOKEN = '<!channel>'

// The message body rides in the attachment's text field: the only place a
// broadcast token survives as a live mention in this workspace (top-level
// text strips <!channel>/<!here> down to literal "@channel" and notifies
// nobody — verified against the live workspace).
const pingText = (p?: (typeof posted)[number]) => p?.attachments?.[0]?.text ?? p?.text ?? ''

describe('composePing', () => {
  test('inline puts the single broadcast token at the end of the message', () => {
    expect(composePing(opts(), undefined, 'channel')).toEqual([`notes close soon!\n\n${TOKEN}`])
    expect(composePing(opts(), undefined, 'here')).toEqual(['notes close soon!\n\n<!here>'])
  })

  test('separate posts the token as its own one-line message right after', () => {
    expect(composePing(opts({ style: 'separate' }), undefined, 'channel')).toEqual([
      'notes close soon!',
      TOKEN,
    ])
  })

  test('no @ping means the message goes out alone', () => {
    expect(composePing(opts({ mention: '' }))).toEqual(['notes close soon!'])
  })

  test('the :thread: emoji always comes after everything else', () => {
    expect(composePing(opts({ style: 'separate', threadEmoji: true }), undefined, 'channel')).toEqual([
      'notes close soon!',
      TOKEN,
      ':thread:',
    ])
    expect(composePing(opts({ mention: '', threadEmoji: true }))).toEqual([
      'notes close soon!',
      ':thread:',
    ])
  })

  test('mrkdwn formatting passes through untouched', () => {
    const text = composePing(
      opts({ message: '*bold* _ital_ ~strike~ `code`', mention: '', style: 'inline' })
    )[0]
    expect(text).toBe('*bold* _ital_ ~strike~ `code`')
  })

  test('an optional link renders as its own line under the message', () => {
    const link = 'https://slack.com/archives/C1/p2'
    expect(composePing(opts({ mention: '', link }))).toEqual([
      `notes close soon!\n\n<${link}|open the message>`,
    ])
  })

  test('a dashboard credit rides directly under the message body', () => {
    const credit = 'sent from the admin dashboard by @jacob'
    expect(composePing(opts(), credit, 'channel')).toEqual([
      `notes close soon!\n\n_sent from the admin dashboard by @jacob_\n\n${TOKEN}`,
    ])
    expect(composePing(opts({ style: 'separate', threadEmoji: true }), 'credit', 'channel')).toEqual([
      'notes close soon!\n\n_credit_',
      TOKEN,
      ':thread:',
    ])
    expect(composePing(opts({ mention: '' }), 'credit')).toEqual(['notes close soon!\n\n_credit_'])
  })
})

describe('parsePing', () => {
  test('an empty message is refused', () => {
    expect(parsePing({ message: '   ', mention: 'channel', style: 'inline', threadEmoji: false })).toEqual({
      error: M.pingErrEmpty,
    })
  })

  test('an over-long message is refused', () => {
    const r = parsePing({ message: 'x'.repeat(2001), mention: 'channel', style: 'inline', threadEmoji: false })
    expect('error' in r && r.error).toContain('2000')
  })

  test('unknown mention and style values are refused', () => {
    expect('error' in parsePing({ message: 'hi', mention: 'everyone', style: 'inline', threadEmoji: false })).toBe(true)
    expect('error' in parsePing({ message: 'hi', mention: 'channel', style: 'thread', threadEmoji: false })).toBe(true)
  })

  test("'none' is the App Home's no-@ping choice and means no mention", () => {
    const r = parsePing({ message: 'hi', mention: 'none', style: 'inline', threadEmoji: false })
    expect('options' in r && r.options.mention).toBe('')
  })

  test('a web link is kept and a non-link is refused', () => {
    const good = parsePing({
      message: 'hi',
      mention: '',
      style: 'inline',
      threadEmoji: false,
      link: 'https://slack.com/archives/C1/p2',
    })
    expect('options' in good && good.options.link).toBe('https://slack.com/archives/C1/p2')
    const bad = parsePing({ message: 'hi', mention: '', style: 'inline', threadEmoji: false, link: 'not a url' })
    expect('error' in bad && bad.error).toBe(M.pingErrLink)
    expect('error' in parsePing({ message: 'hi', mention: '', style: 'inline', threadEmoji: false, link: 'javascript:alert(1)' })).toBe(true)
  })

  test('defaults fill in and the message is trimmed', () => {
    const r = parsePing({ message: '  hi there  ', mention: undefined, style: undefined, threadEmoji: false })
    expect('options' in r && r.options).toEqual({
      message: 'hi there',
      mention: 'channel',
      style: 'inline',
      threadEmoji: false,
    })
  })
})

describe('sendAdminPing', () => {
  test('posts every message to the public channel, in order, and saves the format', async () => {
    const { sqlite, env } = setup()
    const r = await sendAdminPing(env, ADMIN, opts({ style: 'separate', threadEmoji: true }))
    expect(r.channel).toBe(PUBLIC_CHANNEL)
    expect(posted.map((p) => pingText(p))).toEqual(['notes close soon!', TOKEN, ':thread:'])
    expect(posted.every((p) => p.channel === PUBLIC_CHANNEL && p.text === undefined)).toBe(true)
    const saved = (k: string) =>
      (sqlite.query('SELECT value FROM settings WHERE key = ?').get(k) as any)?.value
    expect(saved('ping_mention')).toBe('channel')
    expect(saved('ping_style')).toBe('separate')
    expect(saved('ping_thread_emoji')).toBe('1')
    const audit = sqlite.query('SELECT action, target FROM audit').all() as any[]
    expect(audit.some((a) => a.action === 'ping' && a.target === PUBLIC_CHANNEL)).toBe(true)
  })

  test('a channel ping is exactly one broadcast token, never individual mentions', async () => {
    const { env } = setup()
    await sendAdminPing(env, ADMIN, opts())
    // One token, one notification. The token only notifies from inside an
    // attachment: top-level text strips it to literal text.
    expect(posted.map((p) => pingText(p))).toEqual(['notes close soon!\n\n<!channel>'])
    expect(pingText(posted[0])).toContain('<!channel>')
    expect(pingText(posted[0])).not.toContain('<@')
  })

  test('pings ride in an attachment, which is where the token stays a live mention', async () => {
    // Regression for the payload shape: Slack stores an app-sent <!channel>
    // in top-level text as literal "@channel" (probe A vs C in the live
    // workspace), but keeps the token markup inside attachment text (probe
    // B vs D). Each message therefore posts with no top-level text and one
    // attachment whose text and fallback both carry the body.
    const { env } = setup()
    await sendAdminPing(env, ADMIN, opts())
    const body = 'notes close soon!\n\n<!channel>'
    expect(posted[0]).toEqual({
      channel: PUBLIC_CHANNEL,
      attachments: [{ text: body, fallback: body }],
    })
  })

  test('an @here ping posts exactly one <!here> token', async () => {
    const { env } = setup()
    await sendAdminPing(env, ADMIN, opts({ mention: 'here' }))
    expect(posted.map((p) => pingText(p))).toEqual(['notes close soon!\n\n<!here>'])
  })

  test('a no-@ping choice is remembered as no @ping, not reset to @channel', async () => {
    // The stored default is 'channel', so an empty ping_mention can only be
    // an explicit "no @ping" — the next modal must preselect it again.
    const { env } = setup()
    await sendAdminPing(env, ADMIN, opts({ mention: '' }))
    const d = await pingDefaults(env)
    expect(d.mention).toBe('')
    const view: any = await adminPingModal(env)
    const mention = view.blocks.find((b: any) => b.block_id === 'block_ping_mention').element
    // With no initial_option Slack shows the first option, which is "no @ping".
    expect(mention.initial_option?.value ?? 'none').toBe('none')
  })

  test('no roster lookup ever happens', async () => {
    const { env } = setup()
    await sendAdminPing(env, ADMIN, opts())
    await sendAdminPing(env, ADMIN, opts({ mention: 'here', style: 'separate' }))
    expect(memberCalls).toBe(0)
  })

  test('a Slack failure propagates and posts nothing partial quietly', async () => {
    const { env } = setup()
    slackFails = true
    await expect(sendAdminPing(env, ADMIN, opts({ style: 'separate' }))).rejects.toThrow(
      'slack chat.postMessage: channel_not_found'
    )
    expect(posted).toHaveLength(0)
  })
})

describe('adminPingModal', () => {
  test('prefills the format from the saved settings', async () => {
    const { env } = setup({ ping_mention: 'here', ping_style: 'separate', ping_thread_emoji: '1' })
    const view: any = await adminPingModal(env)
    expect(view.callback_id).toBe('admin_ping')
    expect(view.title.text).toBe(M.pingModalTitle)
    expect(view.title.text.length).toBeLessThanOrEqual(24)
    const byBlock = (id: string) => view.blocks.find((b: any) => b.block_id === id)
    expect(byBlock('block_ping_mention').element.initial_option.value).toBe('here')
    expect(byBlock('block_ping_style').element.initial_option.value).toBe('separate')
    expect(byBlock('block_ping_emoji').element.initial_option.value).toBe('1')
    // The message is the rich composer (Slack's own writing UI), not a plain box.
    expect(byBlock('block_ping_message').element.type).toBe('rich_text_input')
    expect(byBlock('block_ping_link').optional).toBe(true)
  })

  test('defaults when nothing was saved yet', async () => {
    const { env } = setup()
    const d = await pingDefaults(env)
    expect(d.mention).toBe('channel')
    expect(d.style).toBe('inline')
    expect(d.threadEmoji).toBe(false)
  })

  test('every select option carries a non-empty value, as Slack requires', async () => {
    // views.open rejects the whole modal with invalid_arguments when any
    // static_select option has an empty value — this is the bug that made
    // the App Home ping button appear dead.
    const { env } = setup()
    const view: any = await adminPingModal(env)
    for (const block of view.blocks) {
      if (block.element?.type !== 'static_select') continue
      for (const option of block.element.options) {
        expect(typeof option.value).toBe('string')
        expect(option.value.length).toBeGreaterThan(0)
        expect(option.value.length).toBeLessThanOrEqual(150)
      }
    }
  })
})

describe('submitAdminPing', () => {
  // The rich composer's submitted value is a rich text object, not a string.
  const richText = (text: string) => ({
    type: 'rich_text',
    elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text }] }],
  })
  const viewPayload = (over: Record<string, any> = {}) => ({
    user: { id: ADMIN },
    view: {
      state: {
        values: {
          block_ping_message: { message: richText('hi everyone') },
          block_ping_link: { link: { value: '' } },
          block_ping_mention: { mention: { selected_option: { value: 'channel' } } },
          block_ping_style: { style: { selected_option: { value: 'inline' } } },
          block_ping_emoji: { emoji: { selected_option: { value: '0' } } },
        },
      },
    },
    ...over,
  })

  test('an admin submission posts the ping with one broadcast token and closes cleanly', async () => {
    const { env } = setup()
    const r = await submitAdminPing(env, viewPayload())
    expect(r).toEqual({})
    // Signed, because app home pings sign themselves now.
    expect(posted.map((p) => pingText(p))).toEqual([
      `hi everyone\n\n_sent from the slack app by @someone_\n\n${TOKEN}`,
    ])
  })

  test('app home pings sign themselves too', async () => {
    const { env } = setup()
    await submitAdminPing(env, viewPayload())
    // The stubbed users.info name resolves to "someone".
    expect(pingText(posted[0])).toContain('_sent from the slack app by @someone_')
    expect(pingText(posted[0])).toContain(TOKEN)
    expect(memberCalls).toBe(0)
  })

  test('an optional link rides under the message', async () => {
    const { env } = setup()
    const payload = viewPayload()
    payload.view.state.values.block_ping_link.link.value = 'https://slack.com/archives/C1/p2'
    await submitAdminPing(env, payload)
    expect(pingText(posted[0])).toContain('<https://slack.com/archives/C1/p2|open the message>')
  })

  test('an empty message comes back as an inline error, posting nothing', async () => {
    const { env } = setup()
    const payload = viewPayload()
    payload.view.state.values.block_ping_message = { message: richText('   ') }
    const r: any = await submitAdminPing(env, payload)
    expect(r.response_action).toBe('errors')
    expect(r.errors.block_ping_message).toBe(M.pingErrEmpty)
    expect(posted).toHaveLength(0)
  })

  test('a non-admin submission is ignored', async () => {
    const { sqlite, env } = setup()
    const other = 'UNOTALLOW1'
    sqlite
      .prepare("INSERT INTO people (user_id, first_seen, is_admin) VALUES (?, '2026-12-01T00:00:00.000Z', 0)")
      .run(other)
    const payload: any = {
      user: { id: other },
      view: {
        state: {
          values: {
            block_ping_message: { message: richText('hi everyone') },
            block_ping_link: { link: { value: '' } },
            block_ping_mention: { mention: { selected_option: { value: 'channel' } } },
            block_ping_style: { style: { selected_option: { value: 'inline' } } },
            block_ping_emoji: { emoji: { selected_option: { value: '0' } } },
          },
        },
      },
    }
    const r = await submitAdminPing(env, payload)
    expect(r).toEqual({})
    expect(posted).toHaveLength(0)
  })
})

describe('the admin home page carries the ping button', () => {
  test('the admin actions row includes admin_ping', async () => {
    const { env } = setup()
    const blocks = await homeBlocks(env, ADMIN, 'admin')
    const actionIds = blocks
      .flatMap((b: any) => (b.type === 'actions' ? b.elements : []))
      .map((e: any) => e.action_id)
    expect(actionIds).toContain('admin_ping')
  })
})

describe('the dashboard ping API, end to end', () => {
  let runtime: any
  let sqlite: Database

  const cookieFor = (userId: string) => {
    const token = 'testtoken123'
    sqlite
      .prepare('INSERT OR REPLACE INTO site_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(createHash('sha256').update(token).digest('hex'), userId, new Date().toISOString(), '2099-01-01T00:00:00Z')
    return `xmas_admin=${token}`
  }

  const post = async (
    body: Record<string, unknown>,
    userId = ADMIN,
    path = '/admin/api/ping'
  ): Promise<Response> => {
    const res = await handleSiteRequest(
      new Request(`http://localhost${path}`, {
        method: 'POST',
        headers: { cookie: cookieFor(userId), 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
      runtime
    )
    if (!res) throw new Error('no route matched')
    return res
  }

  const saved = (k: string) =>
    (sqlite.query('SELECT value FROM settings WHERE key = ?').get(k) as any)?.value

  beforeEach(() => {
    const s = setup()
    sqlite = s.sqlite
    runtime = { env: s.env, db: s.env.DB, pool: {}, close: async () => {} }
  })

  test('a signed-in admin posts through the real site handler to Slack', async () => {
    const res = await post({
      message: 'the event is live!',
      mention: 'channel',
      style: 'separate',
      threadEmoji: true,
    })
    expect(res.status).toBe(200)
    const data: any = await res.json()
    expect(data.ok).toBe(true)
    expect(data.messages).toBe(3)
    // The dashboard signs its pings: the stubbed users.info name resolves to
    // "someone", so the credit rides under the message body, and the mention
    // is one broadcast token, not a roster of users.
    expect(posted.map((p) => pingText(p))).toEqual([
      'the event is live!\n\n_sent from the admin dashboard by @someone_',
      TOKEN,
      ':thread:',
    ])
    expect(posted.every((p) => p.channel === PUBLIC_CHANNEL && p.text === undefined)).toBe(true)
    expect(posted.every((p) => !pingText(p).includes('<@U'))).toBe(true)
    const audit = sqlite.query('SELECT action FROM audit').all() as any[]
    expect(audit.some((a) => a.action === 'ping')).toBe(true)
  })

  test('a link to the relevant message rides under the text', async () => {
    const res = await post({
      message: 'check this one',
      mention: '',
      style: 'inline',
      threadEmoji: false,
      link: 'https://slack.com/archives/C1/p2',
    })
    expect(res.status).toBe(200)
    expect(pingText(posted[0])).toBe(
      'check this one\n\n<https://slack.com/archives/C1/p2|open the message>\n\n_sent from the admin dashboard by @someone_'
    )
  })

  test('a non-web link is a 400, sending nothing', async () => {
    const res = await post({ message: 'hi', mention: '', style: 'inline', threadEmoji: false, link: 'javascript:alert(1)' })
    expect(res.status).toBe(400)
    expect(posted).toHaveLength(0)
  })

  test('an empty message is a 400, sending nothing', async () => {
    const res = await post({ message: '  ' })
    expect(res.status).toBe(400)
    expect(posted).toHaveLength(0)
  })

  test('a failed name lookup still sends, just without the credit', async () => {
    usersFail = true
    const res = await post({ message: 'hi', mention: '', style: 'inline', threadEmoji: false })
    expect(res.status).toBe(200)
    expect(posted.map((p) => pingText(p))).toEqual(['hi'])
  })

  test('a Slack failure comes back as a 502 with the Slack error named', async () => {
    slackFails = true
    const res = await post({ message: 'hi' })
    expect(res.status).toBe(502)
    const data: any = await res.json()
    expect(data.error).toContain('channel_not_found')
  })

  test('settings saves and validates the ping format keys', async () => {
    const good = await post(
      { ping_mention: 'here', ping_style: 'separate', ping_thread_emoji: true },
      ADMIN,
      '/admin/api/settings'
    )
    expect(good.status).toBe(200)
    expect(saved('ping_mention')).toBe('here')
    expect(saved('ping_style')).toBe('separate')
    expect(saved('ping_thread_emoji')).toBe('1')
    const bad = await post({ ping_mention: 'everyone' }, ADMIN, '/admin/api/settings')
    expect(bad.status).toBe(400)
    const badStyle = await post({ ping_style: 'shout' }, ADMIN, '/admin/api/settings')
    expect(badStyle.status).toBe(400)
  })

  test('a cross-origin POST is refused before it touches anything', async () => {
    const res = await handleSiteRequest(
      new Request('http://localhost/admin/api/ping', {
        method: 'POST',
        headers: {
          cookie: cookieFor(ADMIN),
          'content-type': 'application/json',
          origin: 'https://evil.dino.icu',
        },
        body: JSON.stringify({ message: 'hello' }),
      }),
      runtime
    )
    expect(res?.status).toBe(403)
    expect(posted).toHaveLength(0)
  })
})
