// What happens after Christmas: once 25 December is over everywhere nobody
// can write a note or a reply (a quick thanks still works), and an admin can
// switch New Year notes on until 1 January is over everywhere.

import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { runCron } from '../src/cron'
import { buildDeliveryMessages } from '../src/delivery'
import { submitReply } from '../src/flow-reply'
import { handleResponsePreset, openResponseModal } from '../src/flow-response'
import { submitWrite, writeModal } from '../src/flow-send'
import { homeBlocks, submissionsGate } from '../src/home'
import { M } from '../src/messages'
import { approveNote, insertNote, type Note } from '../src/notes'
import { ensurePerson } from '../src/people'
import { clearReviewerCache } from '../src/roles'
import { approvedText, seasonAt, wishBackAllowed } from '../src/season'
import { clearSettingsCache } from '../src/settings'
import { NEW_YEAR_END_MS, NEW_YEAR_LAST_MIDNIGHT_MS, SEASON_END_MS, withdrawDeadline } from '../src/time'
import { clearUserCache } from '../src/users'

const SENDER = 'USENDER001'
const RECIP = 'URECIP0001'
const OWNER = 'UOWNER0001'

// 25 December is over everywhere from 26 December 12:00 UTC.
const BOXING_DAY_EVENING = new Date('2026-12-26T20:00:00Z')
const NEW_YEARS_EVE_NOON = new Date('2026-12-31T12:00:00Z')
// The time an admin put in the "New Year notes open" box.
const OPENS = '2026-12-28T09:00:00.000Z'

function d1Shim(sqlite: Database): any {
  const make = (sql: string, params: unknown[] = []): any => ({
    bind: (...p: unknown[]) => make(sql, p),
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

let posted: { channel: string; text: string; blocks?: any[]; attachments?: any[] }[] = []
let views: any[] = []
let tz: Record<string, string> = {}
let waits: Promise<unknown>[] = []

const ctx = () => ({ waitUntil: (p: Promise<unknown>) => waits.push(Promise.resolve(p)) }) as any
async function flush() {
  while (waits.length > 0) {
    const pending = waits
    waits = []
    await Promise.allSettled(pending)
  }
}

function setup(settings: Record<string, string> = {}) {
  const sqlite = new Database(':memory:')
  const dir = path.join(import.meta.dir, '..', 'migrations')
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(dir, file), 'utf8'))
  }
  for (const id of [SENDER, RECIP]) {
    sqlite.prepare(`INSERT INTO people (user_id, first_seen) VALUES (?, '2026-12-01T00:00:00Z')`).run(id)
  }
  for (const [key, value] of Object.entries(settings)) {
    sqlite.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value)
  }
  const env = {
    DB: d1Shim(sqlite),
    OWNER_ID: OWNER,
    SLACK_BOT_TOKEN: 'x',
    REVIEW_CHANNEL_ID: 'C_REV',
    HELP_CHANNEL_ID: 'C_HELP',
  } as any
  const row = (id: number) => sqlite.query('SELECT * FROM notes WHERE id = ?').get(id) as Note
  const all = () => sqlite.query('SELECT * FROM notes ORDER BY id').all() as Note[]
  return { sqlite, env, row, all }
}

const newYearOn = () => setup({ new_year_open: OPENS })

function writePayload(when?: 'now' | 'midnight'): any {
  const values: Record<string, any> = {
    block_recipient: { recipient: { type: 'users_select', selected_user: RECIP } },
    block_body: { body: { type: 'plain_text_input', value: 'happy new year!' } },
  }
  if (when) values.block_when = { when: { type: 'radio_buttons', selected_option: { value: when } } }
  return { user: { id: SENDER }, view: { state: { values } } }
}

// A note RECIP has already received from SENDER.
async function deliveredNote(env: any): Promise<number> {
  const id = await insertNote(env.DB, {
    sender_id: SENDER,
    recipient_id: RECIP,
    body: 'merry christmas',
    anonymous: false,
  })
  await env.DB.prepare("UPDATE notes SET status = 'sent', sent_at = ?2 WHERE id = ?1")
    .bind(id, '2026-12-25T00:00:00.000Z')
    .run()
  return id
}

// A New Year note RECIP has already received from SENDER.
async function deliveredNewYearNote(env: any): Promise<number> {
  const id = await insertNote(env.DB, {
    sender_id: SENDER,
    recipient_id: RECIP,
    body: 'happy new year',
    anonymous: false,
    newYear: 'now',
  })
  await env.DB.prepare("UPDATE notes SET status = 'sent', sent_at = ?2 WHERE id = ?1")
    .bind(id, '2027-01-01T00:00:00.000Z')
    .run()
  return id
}

const replyPayload = (noteId: number) => ({
  user: { id: RECIP },
  view: {
    private_metadata: String(noteId),
    state: { values: { block_reply_body: { body: { type: 'plain_text_input', value: 'thank you so much' } } } },
  },
})

const realFetch = globalThis.fetch

beforeEach(() => {
  posted = []
  views = []
  tz = {}
  waits = []
  let ts = 100
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = new URL(String(input))
    const method = url.pathname.split('/api/')[1] ?? ''
    const body = init?.body ? JSON.parse(String(init.body)) : {}
    let data: any = { ok: true }
    if (method === 'conversations.open') data = { ok: true, channel: { id: `D-${body.users}` } }
    else if (method === 'chat.postMessage') {
      ts += 1
      posted.push(body)
      data = { ok: true, ts: String(ts) }
    } else if (method === 'views.open') views.push(body.view)
    else if (method === 'users.info') {
      const user = url.searchParams.get('user') ?? ''
      data = { ok: true, user: { id: user, name: 'someone', profile: {}, tz: tz[user] ?? 'UTC' } }
    }
    return new Response(JSON.stringify(data), { status: 200 })
  }) as unknown as typeof fetch
  clearSettingsCache()
  clearUserCache()
  clearReviewerCache()
})

afterEach(() => {
  globalThis.fetch = realFetch
  setSystemTime()
})

describe('the season', () => {
  test('christmas until 25 December is over everywhere, then over', () => {
    expect(seasonAt(SEASON_END_MS - 1, {})).toBe('christmas')
    expect(seasonAt(SEASON_END_MS, {})).toBe('over')
    expect(new Date(SEASON_END_MS).toISOString()).toBe('2026-12-26T12:00:00.000Z')
  })

  test('New Year notes open at the time an admin set, and never without one', () => {
    const set = { new_year_open: OPENS }
    const opens = Date.parse(OPENS)
    expect(seasonAt(opens - 1, set)).toBe('over')
    expect(seasonAt(opens, set)).toBe('newyear')
    expect(seasonAt(opens, {})).toBe('over')
    expect(seasonAt(opens, { new_year_open: '' })).toBe('over')
    // A time before Christmas is over cannot cut Christmas short.
    expect(seasonAt(SEASON_END_MS - 1, { new_year_open: '2026-12-01T00:00:00Z' })).toBe('christmas')
  })

  test("they close at midnight on 1 January on the sender's own clock", () => {
    const set = { new_year_open: OPENS }
    const london = Date.parse('2027-01-01T00:00:00Z')
    const newYork = Date.parse('2027-01-01T05:00:00Z')
    expect(seasonAt(london - 1, set, 'Europe/London')).toBe('newyear')
    expect(seasonAt(london, set, 'Europe/London')).toBe('over')
    expect(seasonAt(london, set, 'America/New_York')).toBe('newyear')
    expect(seasonAt(newYork, set, 'America/New_York')).toBe('over')
    // No timezone to go on: the last midnight on Earth.
    expect(seasonAt(NEW_YEAR_LAST_MIDNIGHT_MS - 1, set)).toBe('newyear')
    expect(seasonAt(NEW_YEAR_LAST_MIDNIGHT_MS, set)).toBe('over')
    expect(new Date(NEW_YEAR_LAST_MIDNIGHT_MS).toISOString()).toBe('2027-01-01T12:00:00.000Z')
  })
})

describe('once Christmas is over', () => {
  beforeEach(() => setSystemTime(BOXING_DAY_EVENING))

  test('nobody can write a note, admins included', async () => {
    const { env, all } = setup()
    const { person } = await ensurePerson(env.DB, SENDER)
    const { person: owner } = await ensurePerson(env.DB, OWNER)
    expect(await submissionsGate(env, person, {})).toEqual({ open: false, reason: M.errSeasonOver })
    expect(await submissionsGate(env, owner, {})).toEqual({ open: false, reason: M.errSeasonOver })

    const answer: any = await submitWrite(env, writePayload(), ctx())
    await flush()
    expect(answer.errors.block_recipient).toBe(M.errSeasonOver)
    expect(all()).toEqual([])
  })

  test('a written reply is refused and not stored', async () => {
    const { env, all } = setup()
    const id = await deliveredNote(env)
    const answer: any = await submitReply(env, replyPayload(id), ctx())
    await flush()
    expect(answer.errors.block_reply_body).toBe(M.errSeasonOver)
    expect(all()).toHaveLength(1)
  })

  test('the response window offers a thanks and nothing to write in', async () => {
    const { env } = setup()
    const id = await deliveredNote(env)
    await openResponseModal(env, RECIP, String(id), 'trig')
    const view = JSON.stringify(views[0])
    expect(view).toContain('response_thanks')
    expect(view).not.toContain('response_wish')
    expect(view).not.toContain('block_reply_body')
    expect(view).toContain(M.responseIntroOver)
  })

  test('a thanks still reaches the sender; a wish does not', async () => {
    const { env, row } = setup()
    const id = await deliveredNote(env)
    await handleResponsePreset(env, RECIP, { action_id: 'response_wish', value: String(id) }, ctx())
    await flush()
    expect(posted).toEqual([])
    expect((row(id) as any).wish_back_at).toBeNull()

    await handleResponsePreset(env, RECIP, { action_id: 'response_thanks', value: String(id) }, ctx())
    await flush()
    expect(posted).toHaveLength(1)
    expect(posted[0]!.channel).toBe(`D-${SENDER}`)
    expect(posted[0]!.text).toContain(M.responseThanksText)
  })

  test('the home tab says it is finished and has no write button', async () => {
    const { env } = setup()
    const home = JSON.stringify(await homeBlocks(env, SENDER))
    expect(home).toContain(JSON.stringify(M.homeSeasonOver).slice(1, -1))
    expect(home).not.toContain('write_note')
  })
})

describe('New Year notes', () => {
  beforeEach(() => setSystemTime(NEW_YEARS_EVE_NOON))

  test('nothing reopens before the time an admin set', async () => {
    const { env } = newYearOn()
    const { person } = await ensurePerson(env.DB, SENDER)
    setSystemTime(new Date(Date.parse(OPENS) - 60_000))
    expect(await submissionsGate(env, person, {})).toEqual({ open: false, reason: M.errSeasonOver })
    setSystemTime(new Date(OPENS))
    expect((await submissionsGate(env, person, {})).open).toBe(true)
  })

  test('the opening time reopens writing for everyone; a pause still closes it', async () => {
    const { env, sqlite } = newYearOn()
    const { person } = await ensurePerson(env.DB, SENDER)
    expect((await submissionsGate(env, person, {})).open).toBe(true)
    expect(JSON.stringify(await homeBlocks(env, SENDER))).toContain('write_note')

    sqlite.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('submissions_paused', '1')").run()
    clearSettingsCache()
    expect((await submissionsGate(env, person, {})).reason).toBe(M.homePaused)
  })

  test('each sender stops at their own midnight, admins included', async () => {
    const { env, all } = newYearOn()
    tz[SENDER] = 'Europe/London'
    tz[OWNER] = 'America/New_York'
    const { person } = await ensurePerson(env.DB, SENDER)
    const { person: owner } = await ensurePerson(env.DB, OWNER)

    setSystemTime(new Date('2026-12-31T23:59:00Z'))
    expect((await submissionsGate(env, person, {})).open).toBe(true)

    // Midnight in London, still the evening of the 31st in New York.
    setSystemTime(new Date('2027-01-01T00:00:30Z'))
    expect(await submissionsGate(env, person, {})).toEqual({ open: false, reason: M.errNewYearOver })
    expect((await submissionsGate(env, owner, {})).open).toBe(true)
    const answer: any = await submitWrite(env, writePayload(), ctx())
    await flush()
    expect(answer.errors.block_recipient).toBe(M.errNewYearOver)
    expect(all()).toEqual([])
    const home = JSON.stringify(await homeBlocks(env, SENDER))
    expect(home).not.toContain('write_note')

    setSystemTime(new Date('2027-01-01T05:00:30Z'))
    expect(await submissionsGate(env, owner, {})).toEqual({ open: false, reason: M.errNewYearOver })
  })

  test('a written reply stops at the same midnight', async () => {
    const { env, all } = newYearOn()
    tz[RECIP] = 'Europe/London'
    const id = await deliveredNote(env)
    setSystemTime(new Date('2027-01-01T00:00:30Z'))
    const answer: any = await submitReply(env, replyPayload(id), ctx())
    await flush()
    expect(answer.errors.block_reply_body).toBe(M.errNewYearOver)
    expect(all()).toHaveLength(1)
  })

  test('the composer asks when it should arrive, only in the New Year season', async () => {
    const { env } = newYearOn()
    expect(JSON.stringify(await writeModal(env, SENDER))).toContain('block_when')
    setSystemTime(new Date('2026-12-20T12:00:00Z'))
    expect(JSON.stringify(await writeModal(env, SENDER))).not.toContain('block_when')
  })

  test('the arrival radio preselects midnight on 1 January, not right away', async () => {
    const { env } = newYearOn()
    const when = JSON.parse(JSON.stringify((await writeModal(env, SENDER) as any).blocks
      .find((b: any) => b.block_id === 'block_when').element))
    expect(when.initial_option.value).toBe('midnight')
    // The other option stays available for senders who want it out at once.
    expect(when.options.map((o: any) => o.value).sort()).toEqual(['midnight', 'now'])
  })

  test('a note goes out as soon as it is approved, with New Year wording', async () => {
    const { env, row, all } = newYearOn()
    const answer: any = await submitWrite(env, writePayload(), ctx())
    await flush()
    expect(answer.errors).toBeUndefined()
    const note = all()[0]!
    expect(note.new_year).toBe('now')
    expect(note.status).toBe('pending')

    // Review is long closed for Christmas notes: this one must not be held.
    await runCron(env)
    expect(row(note.id).status).toBe('pending')

    await approveNote(env.DB, note.id, 'UREVIEWER1')
    posted = []
    await runCron(env)
    expect(row(note.id).status).toBe('sent')
    const delivery = posted.find((p) => p.channel === `D-${RECIP}`)!
    expect(JSON.stringify(delivery.blocks)).toContain(M.newYearDeliveryOne)
    expect(JSON.stringify(delivery.blocks)).not.toContain(M.deliveryOne)
    // No @channel roll call in the review channel for a single note.
    expect(JSON.stringify(posted)).not.toContain('<!channel>')
  })

  test("a note that waits is held for the recipient's own New Year midnight", async () => {
    const { env, row, all } = newYearOn()
    tz[RECIP] = 'America/New_York' // midnight is 1 January 05:00 UTC
    await submitWrite(env, writePayload('midnight'), ctx())
    await flush()
    const note = all()[0]!
    expect(note.new_year).toBe('midnight')
    await approveNote(env.DB, note.id, 'UREVIEWER1')

    await runCron(env)
    expect(row(note.id).status).toBe('approved')

    setSystemTime(new Date('2027-01-01T04:59:00Z'))
    await runCron(env)
    expect(row(note.id).status).toBe('approved')

    setSystemTime(new Date('2027-01-01T05:00:30Z'))
    await runCron(env)
    expect(row(note.id).status).toBe('sent')
  })

  test('the sender is told which of the two it is, and can withdraw to match', () => {
    expect(approvedText({ new_year: 'now' }, 'Sam')).toContain('now')
    expect(approvedText({ new_year: 'midnight' }, 'Sam')).toBe(
      M.senderApprovedNewYear.replace('{recipient}', 'Sam')
    )
    expect(approvedText({}, 'Sam')).toBe(M.senderApproved.replace('{recipient}', 'Sam'))

    expect(withdrawDeadline('UTC', { new_year: 'midnight' }).toISOString()).toBe('2026-12-31T23:00:00.000Z')
    expect(withdrawDeadline('UTC', {}).toISOString()).toBe('2026-12-24T23:00:00.000Z')
    // Nothing to wait for: withdrawable for as long as it has not gone out.
    expect(withdrawDeadline('UTC', { new_year: 'now' }).getTime()).toBeGreaterThan(NEW_YEAR_END_MS)
  })

  test('wish back on New Year notes stays available while the notes are open', async () => {
    const { env, row } = newYearOn()
    const id = await deliveredNewYearNote(env)
    await openResponseModal(env, RECIP, String(id), 'trig')
    expect(JSON.stringify(views[0])).toContain('response_wish')
    posted = []
    await handleResponsePreset(env, RECIP, { action_id: 'response_wish', value: String(id) }, ctx())
    await flush()
    const dm = posted.find((p) => p.channel === `D-${SENDER}`)
    expect(dm?.text).toContain(M.responseNewYearWishText)
    expect((row(id) as any).wish_back_at).toBeTruthy()
  })

  test('wish back on Christmas notes stops when New Year notes start', async () => {
    const { env, row } = newYearOn()
    const id = await deliveredNote(env)
    await openResponseModal(env, RECIP, String(id), 'trig')
    const view = JSON.stringify(views[0])
    expect(view).toContain('response_thanks')
    expect(view).not.toContain('response_wish')
    posted = []
    await handleResponsePreset(env, RECIP, { action_id: 'response_wish', value: String(id) }, ctx())
    await flush()
    expect(posted).toHaveLength(0)
    expect((row(id) as any).wish_back_at).toBeNull()
  })

  test('wish back on New Year notes lasts through the end of January', async () => {
    const { env } = newYearOn()
    expect(wishBackAllowed({ new_year: 'now' }, 'over', Date.parse('2027-01-15T12:00:00Z'))).toBe(true)
    expect(wishBackAllowed({ new_year: 'now' }, 'over', Date.parse('2027-02-01T00:00:00Z'))).toBe(false)
    expect(wishBackAllowed({}, 'christmas')).toBe(true)
    expect(wishBackAllowed({}, 'newyear')).toBe(false)

    const id = await deliveredNewYearNote(env)
    setSystemTime(new Date('2027-01-15T12:00:00Z'))
    await openResponseModal(env, RECIP, String(id), 'trig')
    expect(JSON.stringify(views[0])).toContain('response_wish')
    expect(JSON.stringify(views[0])).toContain(M.responseIntroOverWish)

    const id2 = await deliveredNewYearNote(env)
    views = []
    setSystemTime(new Date('2027-02-01T00:00:00Z'))
    await openResponseModal(env, RECIP, String(id2), 'trig')
    expect(JSON.stringify(views[0])).toContain('response_thanks')
    expect(JSON.stringify(views[0])).not.toContain('response_wish')
  })

  test('a written reply is a New Year note too', async () => {
    const { env, all } = newYearOn()
    const id = await deliveredNote(env)
    const answer: any = await submitReply(env, replyPayload(id), ctx())
    await flush()
    expect(answer.errors).toBeUndefined()
    const reply = all().find((n) => n.reply_to === id)!
    expect(reply.new_year).toBe('now')
  })

  test('limits start again: Christmas notes do not use up the New Year count', async () => {
    const { env, all } = setup({ new_year_open: OPENS, cap_sender: '1' })
    await deliveredNote(env) // the one Christmas note this sender was allowed
    const first: any = await submitWrite(env, writePayload(), ctx())
    await flush()
    expect(first.errors).toBeUndefined()
    expect(all().filter((n) => n.new_year)).toHaveLength(1)

    const second: any = await submitWrite(env, writePayload('midnight'), ctx())
    await flush()
    expect(second.errors.block_recipient).toBe(M.errSenderCap.replace('{cap}', '1'))
  })

  test('reviewers get a day after the last midnight, then the rest is held', async () => {
    const { env, row, all } = newYearOn()
    await submitWrite(env, writePayload(), ctx())
    await flush()
    const note = all()[0]!
    setSystemTime(new Date(NEW_YEAR_LAST_MIDNIGHT_MS + 60_000))
    await runCron(env)
    expect(row(note.id).status).toBe('pending')
    setSystemTime(new Date(NEW_YEAR_END_MS + 60_000))
    await runCron(env)
    expect(row(note.id).status).toBe('held')
  })
})

describe('delivery wording', () => {
  const note = (over: Partial<Note>): Note =>
    ({ id: 1, sender_id: SENDER, recipient_id: RECIP, body: 'hi', anonymous: 0, status: 'approved', ...over }) as Note

  test('christmas notes keep the christmas header', () => {
    const [message] = buildDeliveryMessages([note({})])
    expect(JSON.stringify(message!.blocks)).toContain(M.deliveryOne)
  })

  test('new year notes say happy new year and drop the santa', () => {
    const [message] = buildDeliveryMessages([
      note({ new_year: 'now', anonymous: 1 }),
      note({ id: 2, new_year: 'midnight' }),
    ])
    const text = JSON.stringify(message!.blocks)
    expect(text).toContain(M.newYearDeliveryMany.replace('{n}', '2'))
    expect(text).toContain(M.newYearDeliveryClosing)
    expect(text).toContain(M.newYearFromAnon)
    expect(text).not.toContain(M.deliveryFromAnon)
  })
})
