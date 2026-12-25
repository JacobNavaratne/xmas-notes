// Anonymous reply-back: the button under an anonymous delivery, the composer,
// the submitted reply entering the same review pipeline, and every way it
// must refuse to send.

import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { handleSlashCommand } from '../src/slash-command'
import { BODY_MAX, afterNoteInserted } from '../src/flow-send'
import { openReply, replyComposeModal, submitReply } from '../src/flow-reply'
import { buildDeliveryMessages } from '../src/delivery'
import { countCaps, countPair, getNote, insertNote } from '../src/notes'
import { pendingCard } from '../src/cards'
import { runApprove } from '../src/flow-review'
import { homeBlocks, statusLineFor } from '../src/home'
import { openWithdrawModal } from '../src/flow-withdraw'
import { editModal } from '../src/flow-edit'
import { clearSettingsCache } from '../src/settings'
import { clearUserCache } from '../src/users'
import { clearReviewerCache } from '../src/roles'
import { M, fmt } from '../src/messages'

const SANTA = 'USANTA0001'
const RECIP = 'URECIP0001'
const BYSTANDER = 'UBYSTND01'

// One test pins the clock before the withdraw deadline; nothing may leak it
// into another file's tests.
afterEach(() => setSystemTime())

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

// Every chat.postMessage, chat.update and views.open, in order.
let posted: { method: string; channel: string; text: string; blocks: any[] | undefined }[] = []
let views: Record<string, any>[] = []
let usersInfo: (id: string) => { ok: boolean; error?: string }
let usersNames: Record<string, string>

function stubFetch(): typeof fetch {
  let ts = 100
  return (async (input: any, init?: any) => {
    const url = new URL(String(input))
    if (url.hostname === 'ai.hackclub.com') {
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: '{"badness": 1, "reason": "kind"}' } }],
          model: 'test-model',
        }),
        { status: 200 }
      )
    }
    const method = url.pathname.split('/api/')[1] ?? ''
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    let data: any = { ok: true }
    if (method === 'conversations.open') {
      data = { ok: true, channel: { id: `D-${(body.users ?? [body.user])[0]}` } }
    } else if (method === 'chat.postMessage' || method === 'chat.update') {
      ts += 1
      posted.push({ method, channel: body.channel, text: body.text, blocks: body.blocks })
      data = { ok: true, ts: String(ts) }
    } else if (method === 'views.open') {
      views.push(body.view)
      data = { ok: true }
    } else if (method === 'users.info') {
      const user = url.searchParams.get('user')
      const info = usersInfo(user ?? '')
      data = info.ok
        ? {
            ok: true,
            user: {
              id: user,
              name: usersNames[user ?? ''] ?? 'someone',
              profile: {},
              tz: 'UTC',
            },
          }
        : info
    }
    return new Response(JSON.stringify(data), { status: 200 })
  }) as unknown as typeof fetch
}

function setup(opts: { usersInfo?: (id: string) => { ok: boolean; error?: string } } = {}) {
  const sqlite = new Database(':memory:')
  const dir = path.join(import.meta.dir, '..', 'migrations')
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(dir, file), 'utf8'))
  }
  for (const id of [SANTA, RECIP, BYSTANDER]) {
    sqlite
      .prepare(`INSERT INTO people (user_id, first_seen) VALUES (?, '2026-12-01T00:00:00Z')`)
      .run(id)
  }
  const env = {
    DB: d1Shim(sqlite),
    OWNER_ID: 'UOWNER0001',
    SLACK_BOT_TOKEN: 'x',
    REVIEW_CHANNEL_ID: 'C_REV',
    HELP_CHANNEL_ID: 'C_HELP',
  } as any
  if (opts.usersInfo) usersInfo = opts.usersInfo
  return { sqlite, env }
}

// One anonymous note, delivered: SANTA sent it to RECIP.
async function sentAnonymousNote(env: any, opts: { anonymous?: number; status?: string } = {}) {
  const id = await insertNote(env.DB, {
    sender_id: SANTA,
    recipient_id: RECIP,
    body: 'a secret santa note',
    anonymous: opts.anonymous !== 0,
  })
  await env.DB.prepare('UPDATE notes SET status = ?2 WHERE id = ?1').bind(id, opts.status ?? 'sent').run()
  return id
}

let waits: Promise<unknown>[] = []
function ctx(): ExecutionContext {
  return {
    waitUntil(p: unknown) {
      waits.push(Promise.resolve(p as Promise<unknown>))
    },
  } as unknown as ExecutionContext
}
async function flush() {
  const pending = waits
  waits = []
  await Promise.allSettled(pending)
}

function replyPayload(noteId: number, body: unknown, userId = RECIP): any {
  return {
    user: { id: userId },
    view: {
      private_metadata: String(noteId),
      state: { values: { block_reply_body: { body } } },
    },
  }
}

async function replyRow(env: any, toId: number) {
  return env.DB
    .prepare('SELECT * FROM notes WHERE reply_to = ?1 ORDER BY id DESC LIMIT 1')
    .bind(toId)
    .first()
}

beforeEach(() => {
  posted = []
  views = []
  waits = []
  usersInfo = () => ({ ok: true })
  usersNames = {}
  globalThis.fetch = stubFetch()
  clearSettingsCache()
  clearUserCache()
  clearReviewerCache()
})

describe('the reply button', () => {
  test('opens the composer for the recipient of a sent anonymous note', async () => {
    const { env } = setup()
    const id = await sentAnonymousNote(env)
    await openReply(env, RECIP, String(id), 'trig-1')
    expect(views).toHaveLength(1)
    expect(views[0]!.callback_id).toBe('note_reply_submit')
    expect(views[0]!.private_metadata).toBe(String(id))
    expect(JSON.stringify(views[0]!.blocks)).toContain(M.replyIntro)
  })

  test('nobody else and no unsent note gets a composer; a named note does now', async () => {
    const { env } = setup()
    const id = await sentAnonymousNote(env)
    const named = await sentAnonymousNote(env, { anonymous: 0 })
    const pending = await sentAnonymousNote(env, { status: 'pending' })

    await openReply(env, BYSTANDER, String(id), 'trig') // not the recipient
    await openReply(env, RECIP, String(pending), 'trig') // not sent yet
    await openReply(env, RECIP, 'junk', 'trig') // not an id
    expect(views).toHaveLength(0)

    // A named note can be answered anonymously too, since the response button
    // sits under every delivered note now.
    await openReply(env, RECIP, String(named), 'trig')
    expect(views).toHaveLength(1)
  })

  test('the composer carries no recipient picker and no anon checkbox', async () => {
    const { env } = setup()
    const id = await sentAnonymousNote(env)
    const modal = replyComposeModal((await getNote(env.DB, id))!)
    const json = JSON.stringify(modal)
    expect(json).not.toContain('users_select')
    expect(json).not.toContain('checkboxes')
  })
})

describe('submitting a reply', () => {
  test('it becomes an anonymous pending note to the original sender and goes to review', async () => {
    const { env } = setup()
    const id = await sentAnonymousNote(env)
    const res = await submitReply(env, replyPayload(id, 'thank you, santa!'), ctx())
    await flush()

    // A first-time replier gets the same AI opt-in menu a first-time sender does.
    expect((res as any).response_action).toBe('update')
    expect((res as any).view.callback_id).toBe('ai_opt_in')

    const row = await replyRow(env, id)
    expect(row.sender_id).toBe(RECIP)
    expect(row.recipient_id).toBe(SANTA)
    expect(row.anonymous).toBe(1)
    expect(row.reply_to).toBe(id)
    expect(row.status).toBe('pending')
    expect(row.body).toBe('thank you, santa!')

    // Same pipeline: a review card went up in the review channel.
    expect(posted.some((p) => p.channel === 'C_REV')).toBe(true)
  })

  test('choosing "open" on a named note signs the reply with the replier', async () => {
    const { env } = setup()
    const id = await sentAnonymousNote(env, { anonymous: 0 })
    const payload = replyPayload(id, 'thanks, it was you all along!')
    payload.view.state.values.block_response_mode = { mode: { selected_option: { value: 'open' } } }
    await submitReply(env, payload, ctx())
    await flush()

    const row = await replyRow(env, id)
    expect(row.anonymous).toBe(0)

    // Delivered to the original sender, the open reply names its writer.
    const [message] = buildDeliveryMessages([row] as any)
    const fromLine = (message as any).blocks
      .flatMap((b: any) => b.elements ?? [])
      .map((e: any) => e.text)
      .find((t: string) => t?.includes('wrote back about your note'))
    expect(fromLine).toContain('<@' + RECIP + '>')
  })

  test('a crafted "open" mode cannot unmask a reply to an anonymous note', async () => {
    const { env } = setup()
    const id = await sentAnonymousNote(env)
    const payload = replyPayload(id, 'sneaky reply')
    payload.view.state.values.block_response_mode = { mode: { selected_option: { value: 'open' } } }
    await submitReply(env, payload, ctx())
    await flush()
    const row = await replyRow(env, id)
    expect(row.anonymous).toBe(1)
  })

  test('the replier is asked about AI review only once', async () => {
    const { env } = setup()
    const id = await sentAnonymousNote(env)
    await submitReply(env, replyPayload(id, 'first reply'), ctx())
    await flush()
    const second = await submitReply(env, replyPayload(id, 'second reply'), ctx())
    expect(second).toEqual({})
  })

  test('an empty or over-long reply is a field error on the composer', async () => {
    const { env } = setup()
    const id = await sentAnonymousNote(env)
    const empty = await submitReply(env, replyPayload(id, ''), ctx())
    expect((empty as any).errors.block_reply_body).toBe(M.replyErrEmpty)

    const long = await submitReply(env, replyPayload(id, 'x'.repeat(BODY_MAX + 1)), ctx())
    expect((long as any).errors.block_reply_body).toBe(fmt(M.replyErrTooLong, { max: BODY_MAX }))

    // Nothing was stored for either.
    expect(await replyRow(env, id)).toBeNull()
  })

  test('a note that is gone or not yours cannot be replied to; a named one can', async () => {
    const { env } = setup()
    const id = await sentAnonymousNote(env)
    const named = await sentAnonymousNote(env, { anonymous: 0 })
    const withdrawn = await sentAnonymousNote(env, { status: 'withdrawn' })

    const stranger = await submitReply(env, replyPayload(id, 'hi', BYSTANDER), ctx())
    expect((stranger as any).errors.block_reply_body).toBe(M.replyErrGone)

    // A named note can be answered anonymously too: the response button sits
    // under every delivered note now.
    const notAnon = await submitReply(env, replyPayload(named, 'hi'), ctx())
    expect((notAnon as any).errors).toBeUndefined()

    const gone = await submitReply(env, replyPayload(withdrawn, 'hi'), ctx())
    expect((gone as any).errors.block_reply_body).toBe(M.replyErrGone)

    const missing = await submitReply(env, replyPayload(99999, 'hi'), ctx())
    expect((missing as any).errors.block_reply_body).toBe(M.replyErrGone)
  })

  test('a banned or opted-out replier is stopped, and so is an opted-out original sender', async () => {
    const { env, sqlite } = setup()
    const id = await sentAnonymousNote(env)

    await sqlite.prepare('UPDATE people SET banned = 1 WHERE user_id = ?').run(RECIP)
    clearSettingsCache()
    const banned = await submitReply(env, replyPayload(id, 'hi'), ctx())
    expect((banned as any).errors.block_reply_body).toBe(M.errSenderBanned)
    await sqlite.prepare('UPDATE people SET banned = 0 WHERE user_id = ?').run(RECIP)

    await sqlite.prepare('UPDATE people SET opted_out = 1 WHERE user_id = ?').run(RECIP)
    const optedOut = await submitReply(env, replyPayload(id, 'hi'), ctx())
    expect((optedOut as any).errors.block_reply_body).toBe(M.errSenderOptedOut)
    await sqlite.prepare('UPDATE people SET opted_out = 0 WHERE user_id = ?').run(RECIP)

    usersNames = { [SANTA]: 'SecretSenderName' }
    clearUserCache()
    await sqlite.prepare('UPDATE people SET opted_out = 1 WHERE user_id = ?').run(SANTA)
    const recipientGone = await submitReply(env, replyPayload(id, 'hi'), ctx())
    const optedOutError = (recipientGone as any).errors.block_reply_body as string
    expect(optedOutError).toContain('opted out')
    expect(optedOutError).not.toContain('SecretSenderName')
    expect(optedOutError).not.toContain(SANTA)
  })

  test('a reply goes through even when every cap is spent', async () => {
    const { env, sqlite } = setup()
    const id = await sentAnonymousNote(env)
    await sqlite.prepare("UPDATE settings SET value = '0' WHERE key = 'cap_pair'").run()
    await sqlite.prepare("UPDATE settings SET value = '0' WHERE key = 'cap_sender'").run()
    await sqlite.prepare("UPDATE settings SET value = '0' WHERE key = 'cap_recipient'").run()
    clearSettingsCache()

    const res = await submitReply(env, replyPayload(id, 'hi'), ctx())
    expect((res as any).errors).toBeUndefined()
    const row = await replyRow(env, id)
    expect(row).toBeDefined()
    expect(row.body).toBe('hi')
  })

  test('delivered replies never consume cap headroom, for anyone', async () => {
    const { env } = setup()
    const original = await sentAnonymousNote(env) // SANTA sent to RECIP, counts for both
    const replyId = await insertNote(env.DB, {
      sender_id: RECIP,
      recipient_id: SANTA,
      body: 'a reply',
      anonymous: true,
      replyTo: original,
      demo: false,
    })
    await env.DB.prepare("UPDATE notes SET status = 'sent' WHERE id = ?1").bind(replyId).run()

    expect(await countCaps(env.DB, 'sender', RECIP)).toBe(0) // the reply is not a sent note
    expect(await countCaps(env.DB, 'sender', SANTA)).toBe(1) // the original note still counts
    expect(await countCaps(env.DB, 'recipient', SANTA)).toBe(0) // the reply does not fill his postbox
    expect(await countCaps(env.DB, 'recipient', RECIP)).toBe(1)
    expect(await countPair(env.DB, RECIP, SANTA)).toBe(0)
    expect(await countPair(env.DB, SANTA, RECIP)).toBe(1)
  })
})

describe('the delivered reply', () => {
  test('the review card marks a reply as a reply to the original note', () => {
    const blocks = pendingCard(
      {
        id: 21,
        sender_id: RECIP,
        recipient_id: SANTA,
        body: 'a reply body',
        anonymous: 1,
        reply_to: 4,
      } as any,
      { n: 1, cap: 3, recipientName: `<@${SANTA}>`, images: [] }
    )
    const json = JSON.stringify(blocks)
    expect(json).toContain(fmt(M.cardReplyContext, { id: 4 }))
    expect(json).toContain('#4')
  })

  test('a reply chain is allowed: each reply is itself an anonymous note', async () => {
    const { env } = setup()
    const original = await sentAnonymousNote(env)
    await submitReply(env, replyPayload(original, 'reply one'), ctx())
    await flush()
    const reply = await replyRow(env, original)
    await env.DB.prepare('UPDATE notes SET status = ?2 WHERE id = ?1').bind(reply.id, 'sent').run()

    // The reply was delivered to SANTA, so SANTA can reply back the same way.
    await openReply(env, SANTA, String(reply.id), 'trig')
    expect(views).toHaveLength(1)
    expect(views[0]!.private_metadata).toBe(String(reply.id))

    const res = await submitReply(env, replyPayload(reply.id, 'reply two', SANTA), ctx())
    await flush()
    expect((res as any).response_action ?? '').toBe('update') // SANTA's first send too
    const second = await replyRow(env, reply.id)
    expect(second.reply_to).toBe(reply.id)
    expect(second.recipient_id).toBe(RECIP)
    expect(second.anonymous).toBe(1)
  })

  test('the delivery DM says what a reply is, never who sent it', async () => {
    setup()
    const messages = buildDeliveryMessages([
      {
        id: 12,
        sender_id: RECIP,
        recipient_id: SANTA,
        body: 'reply body',
        anonymous: 1,
        status: 'approved',
        reply_to: 4,
      } as any,
    ])
    const texts = JSON.stringify(messages[0]!.blocks)
    expect(texts).toContain(M.deliveryFromReply)
    expect(texts).not.toContain(RECIP)
  })
})

describe('the replier never sees the original sender named', () => {
  function replierMessages(): string {
    return posted
      .filter((p) => p.channel === `D-${RECIP}`)
      .map((p) => `${p.text}\n${JSON.stringify(p.blocks ?? '')}`)
      .join('\n')
  }

  test('on-its-way and approved DMs use the neutral reply label, never the name', async () => {
    const { env } = setup()
    usersNames = { [SANTA]: 'SecretSenderName', [RECIP]: 'ReplierName' }
    clearUserCache()
    const id = await sentAnonymousNote(env)
    await submitReply(env, replyPayload(id, 'a reply'), ctx())
    await flush()

    expect(replierMessages()).toContain(fmt(M.onItsWay, { recipient: M.replyRecipientLabel }))
    expect(replierMessages()).not.toContain('SecretSenderName')
    expect(replierMessages()).not.toContain(SANTA)

    const row = await replyRow(env, id)
    await runApprove(env, env.OWNER_ID, row.id)
    expect(replierMessages()).toContain(
      fmt(M.senderApproved, { recipient: M.replyRecipientLabel })
    )
    expect(replierMessages()).not.toContain('SecretSenderName')
    expect(replierMessages()).not.toContain(SANTA)
  })

  test('an AI auto-approved reply DM does not name the sender and posts no public feed line', async () => {
    const { env, sqlite } = setup()
    env.HACKCLUB_AI_API_KEY = 'test-key'
    usersNames = { [SANTA]: 'SecretSenderName', [RECIP]: 'ReplierName' }
    clearUserCache()
    await sqlite
      .prepare('UPDATE people SET ai_opt_in = 1, ai_asked = 1 WHERE user_id = ?')
      .run(RECIP)
    const id = await sentAnonymousNote(env)
    await submitReply(env, replyPayload(id, 'a reply'), ctx())
    await flush()

    const row = await replyRow(env, id)
    expect(row.status).toBe('approved')
    expect(replierMessages()).toContain(
      fmt(M.senderApproved, { recipient: M.replyRecipientLabel })
    )
    expect(replierMessages()).not.toContain('SecretSenderName')
    expect(replierMessages()).not.toContain(SANTA)
    // A help-channel line would be revealed later with the recipient's mention.
    expect(posted.some((p) => p.channel === 'C_HELP')).toBe(false)
  })

  test('home row, withdraw modal, edit intro and late status all hide the recipient', async () => {
    const { env } = setup()
    usersNames = { [SANTA]: 'SecretSenderName', [RECIP]: 'ReplierName' }
    clearUserCache()
    const id = await sentAnonymousNote(env)
    await submitReply(env, replyPayload(id, 'a reply'), ctx())
    await flush()
    const row = (await replyRow(env, id)) as any

    const home = JSON.stringify(await homeBlocks(env, RECIP, 'notes'))
    expect(home).toContain(M.replyRecipientLabel)
    expect(home).not.toContain('SecretSenderName')
    expect(home).not.toContain(SANTA)

    // A withdrawable note (pending, before the deadline): the confirm modal
    // must still hide the recipient. The clock is pinned because the real
    // date is already past the withdraw deadline.
    setSystemTime(new Date('2026-12-20T12:00:00Z'))
    await env.DB.prepare('UPDATE notes SET status = ?2 WHERE id = ?1').bind(row.id, 'approved').run()
    await openWithdrawModal(env, RECIP, row.id, 'trig-w')
    const withdraw = JSON.stringify(views.at(-1))
    expect(withdraw).toContain(M.replyRecipientLabel)
    expect(withdraw).not.toContain('SecretSenderName')
    expect(withdraw).not.toContain(SANTA)

    const edit = JSON.stringify(editModal(row, M.replyRecipientLabel))
    expect(edit).toContain(M.editIntroReply)
    expect(edit).not.toContain('SecretSenderName')

    // Late rows keep their status line and append the withdraw deadline.
    // The row object was fetched before the status change, so model the
    // approved note directly.
    const lateStatus = statusLineFor({ ...row, status: 'approved' } as any, M.replyRecipientLabel, true)
    expect(lateStatus).toContain(M.withdrawTooLateReply)
    expect(lateStatus).toContain(M.statusApproved)
    expect(lateStatus).not.toContain('SecretSenderName')
  })
})

describe('the shared post-insert tail', () => {
  test('afterNoteInserted sends demo notes straight to approval without a review card', async () => {
    const { env, sqlite } = setup()
    await sqlite.prepare('UPDATE people SET demo = 1 WHERE user_id = ?').run(RECIP)
    const sender = { user_id: RECIP, ai_asked: 1, demo: 1 } as any
    const res = await afterNoteInserted(env, ctx(), sender, true, 1, SANTA, 'hi', true)
    await flush()
    expect(res).toEqual({ askAi: false })
    expect(posted.some((p) => p.channel === 'C_REV')).toBe(false)
  })
})

describe('the slash command with a hand-typed id', () => {
  // The shipped default closes submissions on 2026-12-23; replies to real
  // notes happen after that, and the slash test only needs the modal path.
  async function openGate(env: any) {
    await env.DB
      .prepare("UPDATE settings SET value = '' WHERE key = 'submissions_close'")
      .bind()
      .run()
    clearSettingsCache()
  }

  test('an unknown bare id answers not-found instead of opening a dead modal', async () => {
    const { env } = setup({
      usersInfo: (id) => (id === 'UKNOWN0000' ? { ok: false, error: 'user_not_found' } : { ok: true }),
    })
    await openGate(env)
    const params = new URLSearchParams({ user_id: RECIP, trigger_id: 'trig', text: 'UKNOWN0000' })
    const res = await handleSlashCommand(env, params, ctx())
    await flush()
    expect(await res.text()).toBe(
      JSON.stringify({
        response_type: 'ephemeral',
        text: fmt(M.slashNotFound, { name: 'UKNOWN0000' }),
      })
    )
    // The modal still opens, just without a prefill.
    expect(views).toHaveLength(1)
    expect(JSON.stringify(views[0]!)).not.toContain('UKNOWN0000')
  })

  test('a known bare id opens the modal prefilled', async () => {
    const { env } = setup()
    await openGate(env)
    const params = new URLSearchParams({ user_id: RECIP, trigger_id: 'trig', text: SANTA })
    const res = await handleSlashCommand(env, params, ctx())
    await flush()
    expect(res.status).toBe(200)
    expect(views).toHaveLength(1)
    expect(JSON.stringify(views[0]!)).toContain(SANTA)
  })

  test('a picked mention is trusted without a lookup', async () => {
    const { env } = setup({
      usersInfo: () => ({ ok: false, error: 'user_not_found' }),
    })
    await openGate(env)
    const params = new URLSearchParams({
      user_id: RECIP,
      trigger_id: 'trig',
      text: `<@${SANTA}|santa>`,
    })
    const res = await handleSlashCommand(env, params, ctx())
    await flush()
    expect(res.status).toBe(200)
    expect(views).toHaveLength(1)
    expect(JSON.stringify(views[0]!)).toContain(SANTA)
  })
})

