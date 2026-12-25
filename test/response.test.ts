// The single "send a response" button on every delivered note: the modal with
// two anonymous instant presets (wish em back, thanks), an optional free-text
// composer that rides the ordinary reply pipeline, and the
// pure block transform that retro-updates delivery DMs sent in the old
// per-button layout.

import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import {
  handleResponsePreset,
  moderniseDeliveryBlocks,
  openResponseModal,
  responseModal,
} from '../src/flow-response'
import { buildDeliveryMessages } from '../src/delivery'
import { insertNote } from '../src/notes'
import { clearSettingsCache } from '../src/settings'
import { clearUserCache } from '../src/users'
import { clearReviewerCache } from '../src/roles'
import { M } from '../src/messages'

const SANTA = 'USANTA0001'
const RECIP = 'URECIP0001'
const BYSTANDER = 'UBYSTND01'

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

let posted: { method: string; channel: string; text: string; blocks?: any[] }[] = []
let views: Record<string, any>[] = []
let viewUpdates: { view_id: string; view: any }[] = []
let aiCalls = 0
let waits: Promise<unknown>[] = []

function stubFetch(): typeof fetch {
  let ts = 100
  return (async (input: any, init?: any) => {
    const url = new URL(String(input))
    if (url.hostname === 'ai.hackclub.com') {
      aiCalls += 1
      return new Response(
        JSON.stringify({ choices: [{ message: { content: '{"badness": 1, "reason": "kind"}' } }], model: 'test-model' }),
        { status: 200 }
      )
    }
    const method = url.pathname.split('/api/')[1] ?? ''
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    let data: any = { ok: true }
    if (method === 'conversations.open') {
      data = { ok: true, channel: { id: `D-${body.users ?? body.user}` } }
    } else if (method === 'chat.postMessage') {
      ts += 1
      posted.push({ method, channel: body.channel, text: body.text, blocks: body.blocks })
      data = { ok: true, ts: String(ts) }
    } else if (method === 'views.open') {
      views.push(body.view)
      data = { ok: true }
    } else if (method === 'views.update') {
      viewUpdates.push({ view_id: body.view_id, view: body.view })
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

function setup() {
  const sqlite = new Database(':memory:')
  const dir = path.join(import.meta.dir, '..', 'migrations')
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(dir, file), 'utf8'))
  }
  for (const id of [SANTA, RECIP, BYSTANDER]) {
    sqlite.prepare(`INSERT INTO people (user_id, first_seen) VALUES (?, '2026-12-01T00:00:00Z')`).run(id)
  }
  const env = {
    DB: d1Shim(sqlite),
    OWNER_ID: 'UOWNER0001',
    SLACK_BOT_TOKEN: 'x',
    SLACK_SIGNING_SECRET: 'test-signing-secret',
    REVIEW_CHANNEL_ID: 'C_REV',
    HELP_CHANNEL_ID: 'C_HELP',
    HACKCLUB_AI_API_KEY: 'test-ai-key',
  } as any
  return { sqlite, env }
}

function ctx(): any {
  return { waitUntil: (p: Promise<unknown>) => waits.push(Promise.resolve(p)) }
}

async function sentNote(
  env: any,
  opts: { anonymous?: boolean; sender?: string; replyTo?: number } = {}
): Promise<number> {
  const id = await insertNote(env.DB, {
    sender_id: opts.sender ?? SANTA,
    recipient_id: RECIP,
    body: 'a christmas note',
    anonymous: opts.anonymous ?? false,
    replyTo: opts.replyTo,
    demo: false,
  })
  await env.DB.prepare("UPDATE notes SET sent_at = ?1, status = 'sent' WHERE id = ?2").bind(new Date().toISOString(), id).run()
  return id
}

function presetAction(
  env: any,
  id: number,
  preset: 'response_thanks' | 'response_wish',
  actor = RECIP,
  mode?: 'anon' | 'open'
) {
  return handleResponsePreset(env, actor, { action_id: preset, value: String(id) } as any, ctx(), mode)
}

beforeEach(() => {
  posted = []
  views = []
  viewUpdates = []
  aiCalls = 0
  waits = []
  globalThis.fetch = stubFetch()
  clearSettingsCache()
  clearUserCache()
  clearReviewerCache()
})
afterEach(() => {
  clearSettingsCache()
  clearUserCache()
  clearReviewerCache()
})

describe('the new delivery layout', () => {
  test('every note carries exactly one "send a response" button with its id', () => {
    const { env } = setup()
    const notes = [
      { id: 1, body: 'one', anonymous: 0 },
      { id: 2, body: 'two', anonymous: 1 },
      { id: 3, body: 'three', anonymous: 1, reply_to: 1 },
    ].map((o) => ({ ...o })) as any[]
    const [message] = buildDeliveryMessages(notes as any)
    const buttons = (message as any).blocks
      .flatMap((b: any) => b.elements ?? [])
      .filter((e: any) => e.type === 'button')
    const responses = buttons.filter((b: any) => b.action_id === 'note_response')
    expect(responses.map((b: any) => b.value).sort()).toEqual(['1', '2', '3'])
    expect(responses.every((b: any) => b.text.text === M.responseButton)).toBe(true)
  })

  test('the old per-note and message-level quick actions are gone', () => {
    const [message] = buildDeliveryMessages([{ id: 1, body: 'one', anonymous: 1 }] as any)
    const texts = JSON.stringify(message!.blocks)
    expect(texts).not.toContain('note_reply')
    expect(texts).not.toContain('note_thanks')
    expect(texts).not.toContain('note_wish_back')
  })

  test('the images button survives on the message level', () => {
    const images = new Map([[1, ['https://x/img.png']]])
    const [message] = buildDeliveryMessages([{ id: 1, body: 'one', anonymous: 0 }] as any, images)
    const ids = (message as any).blocks
      .flatMap((b: any) => b.elements ?? [])
      .map((e: any) => e.action_id)
    expect(ids).toContain('note_images')
  })
})

describe('retro-updating delivered messages', () => {
  function oldBlocks() {
    return [
      { type: 'section', text: { type: 'mrkdwn', text: 'a christmas note for you' } },
      { type: 'divider' },
      { type: 'section', text: { type: 'mrkdwn', text: '> a christmas note' } },
      { type: 'context', elements: [{ type: 'mrkdwn', text: 'from an anonymous santa' }] },
      {
        type: 'actions',
        elements: [{ type: 'button', action_id: 'note_reply', text: { type: 'plain_text', text: 'reply anonymously' }, value: '7' }],
      },
      {
        type: 'actions',
        elements: [
          { type: 'button', action_id: 'note_thanks', text: { type: 'plain_text', text: 'say thanks' }, value: '7' },
          { type: 'button', action_id: 'note_wish_back', text: { type: 'plain_text', text: 'wish them back' }, value: '7' },
          { type: 'button', action_id: 'note_images', text: { type: 'plain_text', text: 'view images' }, value: '7' },
        ],
      },
    ]
  }

  test('swaps the reply button for the response button and drops thanks/wish', () => {
    const out: any[] = moderniseDeliveryBlocks(oldBlocks() as any)!
    expect(out).not.toBeNull()
    const actions = out.filter((b) => b.type === 'actions')
    expect(actions).toHaveLength(2)
    expect(JSON.stringify(actions[0])).toContain('"action_id":"note_response"')
    expect(JSON.stringify(actions[0])).toContain('"value":"7"')
    expect(JSON.stringify(actions[0])).not.toContain('note_reply')
    const ids = actions[1].elements.map((e: any) => e.action_id)
    expect(ids).toEqual(['note_images'])
  })

  test('drops the quick-action block entirely when only thanks and wish remain', () => {
    const blocks = oldBlocks().slice(0, 6)
    blocks[5] = {
      type: 'actions',
      elements: [
        { type: 'button', action_id: 'note_thanks', text: { type: 'plain_text', text: 'say thanks' }, value: '7' },
        { type: 'button', action_id: 'note_wish_back', text: { type: 'plain_text', text: 'wish them back' }, value: '7' },
      ],
    }
    const out: any[] = moderniseDeliveryBlocks(blocks as any)!
    expect(out.filter((b) => b.type === 'actions')).toHaveLength(1)
  })

  test('gives a named note its response button when the old layout left it none', () => {
    const blocks = [
      { type: 'section', text: { type: 'mrkdwn', text: ':christmas_tree: a christmas note for you' } },
      { type: 'divider' },
      { type: 'section', text: { type: 'mrkdwn', text: '&gt; hello!' } },
      { type: 'context', elements: [{ type: 'mrkdwn', text: 'from <@USANTA0001>' }] },
      { type: 'context', elements: [{ type: 'mrkdwn', text: "that's all of them. happy christmas :heart:" }] },
    ]
    const out: any[] = moderniseDeliveryBlocks(blocks as any, [42])!
    expect(out).toHaveLength(6)
    expect(out[4].type).toBe('actions')
    expect(out[4].elements[0].action_id).toBe('note_response')
    expect(out[4].elements[0].value).toBe('42')
    expect(out[5].elements[0].text).toContain('happy christmas')
  })

  test('leaves an already-restored named from-line alone and spends no id', () => {
    const blocks = [
      { type: 'section', text: { type: 'mrkdwn', text: ':christmas_tree: a christmas note for you' } },
      { type: 'divider' },
      { type: 'section', text: { type: 'mrkdwn', text: '&gt; hello!' } },
      { type: 'context', elements: [{ type: 'mrkdwn', text: 'from <@USANTA0001>' }] },
      {
        type: 'actions',
        elements: [{ type: 'button', action_id: 'note_response', text: { type: 'plain_text', text: 'send a response' }, value: '9' }],
      },
    ]
    expect(moderniseDeliveryBlocks(blocks as any, [42])).toBeNull()
  })

  test('cannot restore a named note without an id, so it changes nothing', () => {
    const blocks = [
      { type: 'section', text: { type: 'mrkdwn', text: ':christmas_tree: a christmas note for you' } },
      { type: 'divider' },
      { type: 'section', text: { type: 'mrkdwn', text: '&gt; hello!' } },
      { type: 'context', elements: [{ type: 'mrkdwn', text: 'from <@USANTA0001>' }] },
    ]
    expect(moderniseDeliveryBlocks(blocks as any)).toBeNull()
  })

  test('leaves modern messages alone', () => {
    expect(moderniseDeliveryBlocks(oldBlocks().slice(0, 4) as any)).toBeNull()
    const [message] = buildDeliveryMessages([{ id: 1, body: 'one', anonymous: 1 }] as any)
    expect(moderniseDeliveryBlocks(message!.blocks)).toBeNull()
  })
})

describe('the response modal', () => {
  test('carries both presets, the write-your-own input, and the reply submit route', async () => {
    const { env } = setup()
    const id = await sentNote(env)
    await openResponseModal(env, RECIP, String(id), 'trig')
    expect(views).toHaveLength(1)
    const view = views[0] as any
    expect(view.callback_id).toBe('note_reply_submit')
    expect(view.private_metadata).toBe(String(id))
    expect(view.title.text).toBe(M.responseModalTitle)
    const buttons = view.blocks.flatMap((b: any) => b.elements ?? []).filter((e: any) => e.type === 'button')
    expect(buttons.map((b: any) => b.action_id).sort()).toEqual(['response_thanks', 'response_wish'])
    expect(buttons.every((b: any) => b.value === String(id))).toBe(true)
    const input = view.blocks.find((b: any) => b.block_id === 'block_reply_body')
    expect(input.optional).toBe(true)
    expect(input.element.type).toBe('rich_text_input')
  })

  test('only the recipient of a sent note gets it', async () => {
    const { env } = setup()
    const id = await sentNote(env)
    await openResponseModal(env, BYSTANDER, String(id), 'trig')
    await openResponseModal(env, RECIP, '99999', 'trig')
    expect(views).toHaveLength(0)
  })

  test('presets stay available however many went out today — replies are exempt from quotas', async () => {
    const { env, sqlite } = setup()
    const id = await sentNote(env)
    for (let i = 0; i < 30; i++) {
      sqlite
        .prepare(`INSERT INTO rate_events (kind, key, created_at) VALUES ('response_preset', ?1, ?2)`)
        .run(RECIP, new Date().toISOString())
    }
    await openResponseModal(env, RECIP, String(id), 'trig')
    const buttons = (views[0] as any).blocks.flatMap((b: any) => b.elements ?? []).filter((e: any) => e.type === 'button')
    expect(buttons.map((b: any) => b.action_id).sort()).toEqual(['response_thanks', 'response_wish'])
  })
})

describe('preset responses', () => {
  test('thanks sends the canned line to the original sender, naming nobody', async () => {
    const { env, sqlite } = setup()
    const id = await sentNote(env, { anonymous: true })
    const res = await presetAction(env, id, 'response_thanks')
    expect(res).toEqual({ response_action: 'clear' })
    await Promise.all(waits)
    const dm = posted.find((p) => p.channel === `D-${SANTA}`)
    expect(dm).toBeDefined()
    expect(dm!.text).toContain(M.responseThanksText)
    expect(JSON.stringify(dm)).not.toContain(RECIP)
    expect(JSON.stringify(dm)).not.toContain('alisha')
    // Instant: no review pipeline touched, and the note is marked.
    expect(aiCalls).toBe(0)
    expect((sqlite.query('SELECT thanked_at FROM notes WHERE id = ?').get(id) as any).thanked_at).toBeTruthy()
  })

  test('wish em back sends the canned wish and marks the note', async () => {
    const { env, sqlite } = setup()
    const id = await sentNote(env, { anonymous: true })
    await presetAction(env, id, 'response_wish')
    await Promise.all(waits)
    const dm = posted.find((p) => p.channel === `D-${SANTA}`)!
    expect(dm!.text).toContain(M.responseWishText)
    expect((sqlite.query('SELECT wish_back_at FROM notes WHERE id = ?').get(id) as any).wish_back_at).toBeTruthy()
    expect(aiCalls).toBe(0)
  })

  test('one preset per note, ever: a second click sends nothing', async () => {
    const { env } = setup()
    const id = await sentNote(env, { anonymous: true })
    await presetAction(env, id, 'response_thanks')
    await Promise.all(waits)
    const before = posted.length
    await presetAction(env, id, 'response_thanks')
    await Promise.all(waits)
    expect(posted.length).toBe(before)
    // The second click also says why: the modal is rebuilt with a notice,
    // not closed as if the tap had worked.
    const res = await presetAction(env, id, 'response_thanks')
    expect((res as any).response_action).toBe('update')
    expect(JSON.stringify((res as any).view)).toContain(M.responseAlreadyNotice)
  })

  test('a preset tap sends even with a pile of old response events — no quota is consulted', async () => {
    const { env, sqlite } = setup()
    const id = await sentNote(env, { anonymous: true })
    for (let i = 0; i < 30; i++) {
      sqlite
        .prepare(`INSERT INTO rate_events (kind, key, created_at) VALUES ('response_preset', ?1, ?2)`)
        .run(RECIP, new Date().toISOString())
    }
    const res = (await presetAction(env, id, 'response_thanks')) as any
    expect(res.response_action).toBe('clear')
    await Promise.all(waits)
    expect(posted.find((p) => p.channel === `D-${SANTA}`)).toBeDefined()
    expect((sqlite.query('SELECT thanked_at FROM notes WHERE id = ?').get(id) as any).thanked_at).toBeTruthy()
  })

  test('presets on a note that is no longer sent explain the dead end', async () => {
    const { env, sqlite } = setup()
    const id = await sentNote(env, { anonymous: true })
    sqlite.prepare('UPDATE notes SET status = ?1 WHERE id = ?2').run('withdrawn', id)
    const res = (await presetAction(env, id, 'response_wish')) as any
    expect(res.response_action).toBe('update')
    expect(JSON.stringify(res.view)).toContain(M.responseClosedNotice)
    await Promise.all(waits)
    expect(posted).toHaveLength(0)
  })

  test('an opted-out original sender gets no DM, but the response is spent', async () => {
    const { env, sqlite } = setup()
    const id = await sentNote(env, { anonymous: true })
    sqlite.prepare('UPDATE people SET opted_out = 1 WHERE user_id = ?').run(SANTA)
    await presetAction(env, id, 'response_thanks')
    await Promise.all(waits)
    expect(posted.find((p) => p.channel === `D-${SANTA}`)).toBeUndefined()
    expect((sqlite.query('SELECT thanked_at FROM notes WHERE id = ?').get(id) as any).thanked_at).toBeTruthy()
  })

  test('a bystander, a non-sent note or a banned replier sends nothing', async () => {
    const { env, sqlite } = setup()
    const id = await sentNote(env, { anonymous: true })
    await env.DB.prepare("UPDATE notes SET status = 'approved' WHERE id = ?1").bind(id).run()
    await presetAction(env, id, 'response_thanks')
    await Promise.all(waits)
    expect(posted).toHaveLength(0)
    expect((sqlite.query('SELECT thanked_at FROM notes WHERE id = ?').get(id) as any).thanked_at).toBeNull()

    const id2 = await sentNote(env, { anonymous: true })
    await presetAction(env, id2, 'response_thanks', BYSTANDER)
    await Promise.all(waits)
    expect((sqlite.query('SELECT thanked_at FROM notes WHERE id = ?').get(id2) as any).thanked_at).toBeNull()

    const id3 = await sentNote(env, { anonymous: true })
    sqlite.prepare('UPDATE people SET banned = 1 WHERE user_id = ?').run(RECIP)
    await presetAction(env, id3, 'response_thanks')
    await Promise.all(waits)
    expect(posted).toHaveLength(0)
    expect((sqlite.query('SELECT thanked_at FROM notes WHERE id = ?').get(id3) as any).thanked_at).toBeNull()
  })

  test('presets never write a quota counter: dozens go out and rate_events stays empty', async () => {
    const { env, sqlite } = setup()
    const ids: number[] = []
    for (let i = 0; i < 30; i++) {
      ids.push(await sentNote(env, { anonymous: true, sender: `USANTA${String(i).padStart(4, '0')}` }))
    }
    for (const id of ids) await presetAction(env, id, 'response_thanks')
    await Promise.all(waits)
    const sent = sqlite.query('SELECT COUNT(*) AS n FROM notes WHERE thanked_at IS NOT NULL').get() as any
    expect(sent.n).toBe(30)
    const counters = sqlite.query("SELECT COUNT(*) AS n FROM rate_events WHERE kind = 'response_preset'").get() as any
    expect(counters.n).toBe(0)
  })

  test('a real modal click updates the view via views.update (block_actions cannot use response_action)', async () => {
    const { env } = setup()
    const id = await sentNote(env, { anonymous: true })
    const res = await handleResponsePreset(
      env,
      RECIP,
      { action_id: 'response_thanks', value: String(id) } as any,
      ctx(),
      'anon',
      'V_RESPONSE'
    )
    expect(res).toEqual({})
    await Promise.all(waits)
    const updated = viewUpdates.find((v) => v.view_id === 'V_RESPONSE')
    expect(updated).toBeDefined()
    expect(JSON.stringify(updated!.view)).toContain(M.responseSentNotice)
  })

  test('works on a named note too: the response still names nobody', async () => {
    const { env } = setup()
    const id = await sentNote(env, { anonymous: false })
    await presetAction(env, id, 'response_thanks')
    await Promise.all(waits)
    const dm = posted.find((p) => p.channel === `D-${SANTA}`)
    expect(JSON.stringify(dm)).not.toContain(RECIP)
  })
})

describe('free text from the response modal', () => {
  test('a named sent note can be replied to now, still anonymously', async () => {
    const { env, sqlite } = setup()
    const id = await sentNote(env, { anonymous: false })
    const res = await import('../src/flow-reply').then((m) =>
      m.submitReply(
        env,
        {
          user: { id: RECIP },
          view: {
            private_metadata: String(id),
            state: { values: { block_reply_body: { body: { type: 'rich_text', elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text: 'you are great' }] }] } } } },
          },
        } as any,
        ctx()
      )
    )
    await Promise.all(waits)
    // The reply itself went out for review; the first-time replier may be
    // shown the AI opt-in question on top, which is fine either way.
    expect(res === undefined || (res as any).response_action === 'update' || Object.keys(res as any).length === 0).toBe(true)
    const reply = sqlite
      .query("SELECT sender_id, recipient_id, anonymous, reply_to, status FROM notes WHERE reply_to = ?1")
      .get(id) as any
    expect(reply.anonymous).toBe(1)
    expect(reply.sender_id).toBe(RECIP)
    expect(reply.recipient_id).toBe(SANTA)
    expect(reply.status).toBe('pending')
  })
})

describe('signed responses (anon vs open)', () => {
  test('a named-note modal asks how to sign it; an anonymous one never does', async () => {
    const { env } = setup()
    const named = await sentNote(env, { anonymous: false })
    await openResponseModal(env, RECIP, String(named), 'trig')
    const namedView = views[0] as any
    const radioBlock = namedView.blocks.find((b: any) => b.block_id === 'block_response_mode')
    expect(radioBlock).toBeTruthy()
    expect(radioBlock.element.initial_option.value).toBe('anon')
    expect(radioBlock.element.options.map((o: any) => o.value)).toEqual(['anon', 'open'])
    expect(namedView.blocks[0].elements[0].text).toBe(M.responseIntroNamed)

    views.length = 0
    const anon = await sentNote(env, { anonymous: true })
    await openResponseModal(env, RECIP, String(anon), 'trig')
    const anonView = views[0] as any
    expect(anonView.blocks.find((b: any) => b.block_id === 'block_response_mode')).toBeUndefined()
    expect(anonView.blocks[0].elements[0].text).toBe(M.responseIntro)
  })

  test('an open preset signs itself with the replier; an anonymous one never does', async () => {
    const { env } = setup()
    const named = await sentNote(env, { anonymous: false })
    await presetAction(env, named, 'response_thanks', RECIP, 'open')
    await Promise.all(waits)
    const dm = posted.find((p) => p.channel === `D-${SANTA}`)
    expect(dm!.text).toContain('<@' + RECIP + '>')

    posted.length = 0
    const anon = await sentNote(env, { anonymous: true })
    // Even a hand-crafted "open" mode cannot unmask an anonymous note.
    await presetAction(env, anon, 'response_thanks', RECIP, 'open')
    await Promise.all(waits)
    const anonDm = posted.find((p) => p.channel === `D-${SANTA}`)
    expect(anonDm!.text).not.toContain('<@' + RECIP + '>')
    expect(anonDm!.text).toContain(M.responseReceived)
  })

  test('an anonymous default stays anonymous when the radio is left alone', async () => {
    const { env } = setup()
    const named = await sentNote(env, { anonymous: false })
    await presetAction(env, named, 'response_thanks')
    await Promise.all(waits)
    const dm = posted.find((p) => p.channel === `D-${SANTA}`)
    expect(dm!.text).not.toContain('<@' + RECIP + '>')
  })
})
