// The only scheduler: one cron, every minute. Every send is a send_at on a
// row. Order inside a run: hold at review_close, stamp due notes with the
// recipient's christmas midnight, deliver each person's whole pile in one
// message, then the 60-day body blank.

import { heldCard } from './cards'
import type { Env } from './config'
import { revealFeedNote } from './feed'
import { logDebug } from './debug'
import { demoLog, demoState, virtualNow } from './demo'
import { refreshDigest } from './digest'
import { syncStatsCanvas } from './admin'
import { editCard, repairCardBlocks } from './flow-review'
import { cardInfoFor, postCardToReview, reviewsNotes } from './flow-send'
import { repairBulkGroupCards } from './bulk'
import {
  DELIVERY_DAY,
  FIRST_MIDNIGHT_MS,
  LAST_MIDNIGHT_MS,
  NEW_YEAR_DAY,
  NEW_YEAR_END_MS,
  NEW_YEAR_LAST_MIDNIGHT_MS,
  SEASON_END_MS,
  localMidnightUTC,
  waitsForDay,
} from './time'
import { M, fmt } from './messages'
import {
  backOffDue,
  claimDueNote,
  clearReviewDms,
  listReviewDms,
  getNote,
  holdNote,
  listNotesDueFor,
  listDirtyCards,
  listPendingHeldNotes,
  listPendingWithoutCard,
  listRecipientsDue,
  markSentMany,
  oldestPendingCard,
  pendingSummary,
  setFeedTs,
  statusCounts,
  type Note,
} from './notes'
import { getPerson } from './people'
import { buildDeliveryMessages } from './delivery'
import { imageUrlsForNotes, pruneImages } from './images'
import { allSettings, clearSettingsCache, getIsoSetting, isOn, setSettings } from './settings'
import { deleteMessage, openDm, postMessage } from './slack'
import { drainDmQueue } from './senddm'
import { nudgeDecision, nudgeText } from './reviewers'
import { newYearOpensAt } from './season'
import { actions, button, section } from './blocks'
import { permalink } from './digest'
import { userTzOrNull } from './users'

// Everything a cron invocation can spend on Slack fetches adds up against
// Workers Free's 50-subrequest cap. The steps that can fan out work through
// this shared budget so a busy midnight cannot starve the one after it.
export interface DeliveryStats {
  notes: number
  recipients: number
  replies: number
}

export interface CronBudget {
  left: number
}

// The admin DM queue goes out a few people per tick (see senddm.ts): a big
// group cannot finish inside one invocation's subrequest budget, so the
// leftovers are drained here every minute.
async function drainDmQueueStep(env: Env, _now: Date, budget: CronBudget): Promise<void> {
  // At least one person a tick, however much the deliveries used.
  const take = Math.max(6, Math.min(20, budget.left))
  budget.left -= take
  await drainDmQueue(env, { budget: take, maxMs: 12_000 })
}

export async function runCron(env: Env): Promise<void> {
  // Another isolate may have changed a setting (demo off, a new digest) that
  // this one still has cached: every run starts from what the database says.
  clearSettingsCache()
  // When demo is on the whole run works off the demo clock, so a scheduled
  // release can be tested at any date without touching the real one.
  const now = new Date(await virtualNow(env))
  // Housekeeping compares against real timestamps (created_at, sent_at), so
  // it stays on the real clock whatever the demo says.
  const real = new Date()
  // Orchard has no subrequest cap. This is paced for Slack's own limit on
  // conversations.open, about 50 a minute.
  const budget: CronBudget = { left: 96 }
  let delivered: DeliveryStats = { notes: 0, recipients: 0, replies: 0 }
  const steps: [string, (env: Env, now: Date, budget: CronBudget) => Promise<void>, Date][] = [
    ['up', announceUp, real],
    ['repair', repairMissingCards, real],
    ['cards', repairDirtyCards, real],
    ['bulkcards', async (env) => repairBulkGroupCards(env), real],
    ['release', releaseStuckRequests, real],
    ['hold', holdClosedReviews, now],
    ['tz', warmTimezones, real],
    ['schedule', scheduleChristmas, now],
    ['deliver', async (env, now, b) => { delivered = await deliverAll(env, now, b) }, now],
    ['delivery-notice', async (env) => { await announceDeliveries(env, delivered) }, real],
    ['reveal', revealSentFeedNotes, real],
    ['blank', blankOldBodies, real],
    ['milestone', announceMilestones, real],
    ['nudge', nudgeReviewQueue, real],
    ['canvas', updateStatsCanvas, real],
    ['digest', ensureDigest, real],
    ['dmqueue', drainDmQueueStep, real],
  ]
  for (const [name, fn, at] of steps) {
    try {
      await fn(env, at, budget)
    } catch (err) {
      console.error(`cron ${name} failed`, String(err))
    }
  }
  // The heartbeat /status.json reads: if these ticks stop, nothing is
  // delivered, and the health check has to be able to say so.
  await env.DB
    .prepare(
      `INSERT INTO settings (key, value) VALUES ('${CRON_HEARTBEAT_KEY}', ?1)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`
    )
    .bind(new Date().toISOString())
    .run()
    .catch((err) => console.error('cron heartbeat failed', String(err)))
}

export const CRON_HEARTBEAT_KEY = 'cron_last_run'
// Ticks are a minute apart; a few missed in a row is a real stall, not a
// slow start or one overlapping run.
export const CRON_STALE_MS = 5 * 60_000

// 'stalled' only once a heartbeat exists and has gone quiet, so a fresh
// database (or the legacy Worker, which never writes one) still reads as up.
export async function cronStalled(db: D1Database, now = Date.now()): Promise<boolean> {
  const last = await db
    .prepare('SELECT value FROM settings WHERE key = ?1')
    .bind(CRON_HEARTBEAT_KEY)
    .first<{ value: string }>()
  const at = Date.parse(last?.value ?? '')
  return !Number.isNaN(at) && now - at > CRON_STALE_MS
}

// --- one line in the review channel per deployment ---
// The server stamps orchard_boot_at on boot; the first cron tick after a new
// deploy posts a short Orchard deployment line with the queue as it stands.
// Recorded before posting so it appears once, never every minute.

async function announceUp(env: Env, _now: Date): Promise<void> {
  const settings = await allSettings(env.DB)
  const bootAt = settings.orchard_boot_at ?? ''
  if (!bootAt || settings.orchard_boot_announced === bootAt) return

  try {
    await setSettings(env.DB, { orchard_boot_announced: bootAt })
  } catch (err) {
    console.error('orchard announce skipped (write failed)', String(err))
    return
  }

  const counts = await statusCounts(env.DB)
  let dbMb = 0
  try {
    const row = await env.DB
      .prepare('SELECT pg_database_size(current_database()) AS bytes')
      .first<{ bytes: number }>()
    if (row?.bytes) dbMb = Math.round((row.bytes / 1048576) * 10) / 10
  } catch {
    // stats are best effort
  }
  try {
    await postMessage(env, {
      channel: env.REVIEW_CHANNEL_ID,
      text: fmt(M.botUp, {
        when: bootAt.slice(11, 16),
        pod: settings.orchard_boot_pod || 'orchard',
        node: settings.orchard_boot_node || 'node',
        db: dbMb,
        pending: counts.pending ?? 0,
        approved: counts.approved ?? 0,
        sent: counts.sent ?? 0,
      }),
    })
  } catch (err) {
    console.error('deploy line failed', String(err))
  }
}

// --- a card that never posted: the note would sit pending and invisible ---

async function repairMissingCards(
  env: Env,
  now: Date,
  budget: CronBudget = { left: 30 }
): Promise<void> {
  const cutoff = new Date(now.getTime() - 2 * 60_000).toISOString()
  const stuck = await listPendingWithoutCard(env.DB, cutoff, 8)
  for (const note of stuck) {
    if (budget.left < 4) break
    budget.left -= 3
    try {
      // Claim the repair so two runs cannot both post a card for one note.
      const claimed = await env.DB
        .prepare(
          "UPDATE notes SET review_ts = ?2 WHERE id = ?1 AND status = 'pending' AND review_ts IS NULL"
        )
        .bind(note.id, `posting:${now.toISOString()}`)
        .run()
      if ((claimed.meta?.changes ?? 0) === 0) continue
      await postCardToReview(env, note)
    } catch (err) {
      console.error('card repair failed', String(err))
      await logDebug(env.DB, 'card repair failed', `note ${note.id} ${String(err)}`)
      // Released back to pending-only so the next run can try again.
      await env.DB
        .prepare("UPDATE notes SET review_ts = NULL WHERE id = ?1 AND review_ts LIKE 'posting:%'")
        .bind(note.id)
        .run()
    }
  }
}

// --- cards left stale by a failed edit ---
// Approving/rejecting edits the review card; if that Slack call failed (rate
// limit, blip) the note's real status moved on but the card still showed
// approve/deny buttons. editCard flags the row card_dirty; here the card is
// rebuilt from the status itself, a few per tick.

export async function repairDirtyCards(
  env: Env,
  _now: Date,
  budget: CronBudget = { left: 20 }
): Promise<void> {
  if (budget.left < 4) return
  const cards = await listDirtyCards(env.DB, 4)
  for (const note of cards) {
    if (budget.left < 4) break
    budget.left -= 3
    try {
      const fresh = await getNote(env.DB, note.id)
      if (!fresh) continue
      await editCard(env, fresh, await repairCardBlocks(env, fresh))
    } catch (err) {
      console.error('dirty card repair failed', String(err))
      await logDebug(env.DB, 'dirty card repair failed', `note ${note.id} ${String(err)}`).catch(
        () => {}
      )
    }
  }
}

// --- a note waiting on one requested reviewer who cannot or does not act ---
// Only that reviewer holds the card, so if they lose the role, or sit on it,
// nobody else could ever decide it and it would be held at review_close. It
// goes back to the usual route: their copy is taken away, the channel line
// goes, and a normal card is posted.

export const REQUEST_RELEASE_MS = 12 * 60 * 60 * 1000

export async function releaseStuckRequests(env: Env, now: Date, budget: CronBudget): Promise<void> {
  // One release costs a few deletes plus a normal card post and digest.
  if (budget.left < 8) return
  let rows: Note[]
  try {
    rows =
      (
        await env.DB
          .prepare(
            "SELECT * FROM notes WHERE status = 'pending' AND reviewer_id IS NOT NULL AND review_ts IS NOT NULL AND review_ts NOT LIKE 'posting:%' ORDER BY id ASC LIMIT 20"
          )
          .all<Note>()
      ).results ?? []
  } catch {
    // No reviewer_id column yet: nobody has asked for a reviewer.
    return
  }
  const cutoff = now.getTime() - REQUEST_RELEASE_MS
  for (const note of rows) {
    const waited = Date.parse(note.created_at) <= cutoff
    if (!waited && (await reviewsNotes(env, note.reviewer_id as string).catch(() => true))) continue

    // Claim it: a decision or another run that got there first wins.
    const claim = await env.DB
      .prepare(
        "UPDATE notes SET reviewer_id = NULL, review_ts = 'posting:release', review_channel = NULL, review_redacted = 0 WHERE id = ?1 AND status = 'pending' AND reviewer_id = ?2"
      )
      .bind(note.id, note.reviewer_id)
      .run()
    if ((claim.meta?.changes ?? 0) === 0) continue
    budget.left -= 8

    // Take the old card and line away. Best effort: a copy that cannot be
    // deleted still loses nothing, the note is decided from the new card.
    const copies = await listReviewDms(env.DB, note.id)
    for (const copy of copies) {
      await deleteMessage(env, copy.channel, copy.ts).catch(() => {})
    }
    await clearReviewDms(env.DB, note.id).catch(() => {})
    if (note.review_ts) {
      await deleteMessage(env, note.review_channel ?? env.REVIEW_CHANNEL_ID, note.review_ts).catch(
        () => {}
      )
    }

    const fresh = await getNote(env.DB, note.id)
    try {
      if (fresh && fresh.status === 'pending') await postCardToReview(env, fresh)
    } catch (err) {
      console.error('request release failed', String(err))
      await logDebug(env.DB, 'request release failed', `note ${note.id} ${String(err)}`)
    }
    // Posted, or failed: either way the placeholder must not stay, so the
    // repair step can post a card if this one did not land.
    await env.DB
      .prepare("UPDATE notes SET review_ts = NULL WHERE id = ?1 AND review_ts = 'posting:release'")
      .bind(note.id)
      .run()
    // One per run: the budget is for deliveries first.
    return
  }
}

// Admins' notes are never held: they stay reviewable after review_close.
// Nor are anonymous replies: they can only be written once a note has been
// delivered, which is always after review_close. New Year notes have their
// own close: they stay reviewable for a day after the last sender's midnight.
async function listHoldable(env: Env, now: Date): Promise<Note[]> {
  const rows = await env.DB.prepare('SELECT user_id FROM people WHERE is_admin = 1').all<{
    user_id: string
  }>()
  const admins = new Set((rows.results ?? []).map((r) => r.user_id)).add(env.OWNER_ID)
  const newYearOpen = now.getTime() < NEW_YEAR_END_MS
  return (await listPendingHeldNotes(env.DB)).filter(
    (n) => !admins.has(n.sender_id) && !n.reply_to && !(n.new_year && newYearOpen)
  )
}

// With late notes on, review_close no longer ends review: a pending note is
// held only once 25 December has started for its recipient.
async function listPendingPastMidnight(env: Env, now: Date, max: number): Promise<Note[]> {
  if (now.getTime() < FIRST_MIDNIGHT_MS) return []
  const pending = await listHoldable(env, now)
  if (now.getTime() >= LAST_MIDNIGHT_MS) return pending.slice(0, max)

  // Cached zones in one read; only the misses cost a users.info call.
  await env.DB.prepare(
    'CREATE TABLE IF NOT EXISTS user_tz (user_id TEXT PRIMARY KEY, tz TEXT NOT NULL, at TEXT NOT NULL)'
  ).run()
  const rows = await env.DB.prepare(
    `SELECT DISTINCT n.recipient_id AS id, t.tz AS tz
     FROM notes n LEFT JOIN user_tz t ON t.user_id = n.recipient_id
     WHERE n.status = 'pending'`
  ).all<{ id: string; tz: string | null }>()
  const zones = new Map((rows.results ?? []).map((r) => [r.id, r.tz]))
  let lookups = LIVE_TZ_LOOKUPS_MAX
  const due: Note[] = []
  for (const note of pending) {
    if (due.length >= max) break
    let tz = zones.get(note.recipient_id) ?? null
    if (tz === null && lookups > 0) {
      lookups -= 1
      tz = await userTzOrNull(env, note.recipient_id)
      zones.set(note.recipient_id, tz)
    }
    // Unknown timezone: leave it reviewable until it is Christmas everywhere.
    if (tz && now >= localMidnightUTC(DELIVERY_DAY, tz)) due.push(note)
  }
  return due
}

// --- review_close: every remaining pending note becomes held ---

async function holdClosedReviews(env: Env, now: Date): Promise<void> {
  // The demo clock can be past review_close while the real event is not:
  // holding real pending notes because of a rehearsal would be a disaster.
  if ((await demoState(env)).on) return
  const closeAt = await getIsoSetting(env.DB, 'review_close')
  if (!closeAt || now < closeAt) return
  // Held in small batches across ticks so one close-night crowd cannot burn
  // the whole invocation's subrequest budget halfway through the notices.
  const late = isOn((await allSettings(env.DB)).allow_late)
  const pending = late
    ? await listPendingPastMidnight(env, now, 10)
    : (await listHoldable(env, now)).slice(0, 10)
  if (pending.length === 0) return

  for (const note of pending) await holdNote(env.DB, note.id)

  // The sender is told once, one DM per sender, not per note.
  const bySender = new Map<string, number>()
  for (const note of pending) {
    bySender.set(note.sender_id, (bySender.get(note.sender_id) ?? 0) + 1)
  }
  // The notes are held already and this never runs for them again, so one
  // failed DM or card edit must not cost everyone after it theirs.
  for (const [sender, count] of bySender) {
    try {
      const senderPerson = await getPerson(env.DB, sender)
      if (senderPerson?.opted_out) continue
      const dmChannel = await openDm(env, sender)
      const text = count === 1 ? M.heldOne : fmt(M.heldN, { n: count })
      await postMessage(env, { channel: dmChannel, text })
    } catch (err) {
      console.error('held dm failed', String(err))
    }
  }

  for (const note of pending) {
    if (!note.review_ts) continue
    try {
      const fresh = await getNote(env.DB, note.id)
      if (fresh) await editCard(env, fresh, heldCard(fresh, await cardInfoFor(env, fresh)))
    } catch (err) {
      console.error('held card failed', String(err))
    }
  }
  await refreshDigest(env)
}

// --- christmas day: every approved note is stamped with the recipient's own
// midnight, all at the same time. Nothing is staggered any more: everyone's
// notes land together, in one go. ---

// Warm the timezone cache for everyone with an approved note a few people per
// tick, days before the deadline. By the time 25 December starts anywhere,
// scheduleChristmas reads a D1 row instead of calling users.info. Picked at
// random: a lookup that fails every time (an account Slack cannot find) writes
// no row, and in a fixed order a handful of those would block everyone else.
const TZ_WARM_PER_TICK = 4

export async function warmTimezones(env: Env, _now: Date, budget: CronBudget): Promise<void> {
  try {
    await env.DB.prepare(
      'CREATE TABLE IF NOT EXISTS user_tz (user_id TEXT PRIMARY KEY, tz TEXT NOT NULL, at TEXT NOT NULL)'
    ).run()
  } catch (err) {
    console.error('tz table ensure failed', String(err))
    return
  }
  const limit = Math.min(TZ_WARM_PER_TICK, budget.left)
  if (limit <= 0) return
  const rows = await env.DB.prepare(
    `SELECT id FROM (
       SELECT DISTINCT n.recipient_id AS id FROM notes n
       WHERE n.status = 'approved' AND n.demo = 0
         AND NOT EXISTS (SELECT 1 FROM user_tz t WHERE t.user_id = n.recipient_id)
     ) ORDER BY RANDOM() LIMIT ?1`
  )
    .bind(limit)
    .all<{ id: string }>()
  for (const row of rows.results ?? []) {
    budget.left -= 1
    await userTzOrNull(env, row.id)
  }
}

// Users.info calls scheduleChristmas may make per run on cache misses.
const LIVE_TZ_LOOKUPS_MAX = 6

export async function scheduleChristmas(
  env: Env,
  now: Date,
  budget: CronBudget = { left: 16 }
): Promise<void> {
  // Demo wants it now, not on 25 December.
  const demo = await demoState(env)

  // Until 25 December has started somewhere nobody can be due, so the run
  // skips a users.info lookup per recipient, every minute, for weeks.
  if (!demo.on && now.getTime() < FIRST_MIDNIGHT_MS) return

  // Demo only ever touches notes written in the demo (demo = 1). An admin's
  // real note from before the demo was switched on is still a real note:
  // stamping it with the demo clock would deliver it early.
  if (demo.on) {
    const due = await env.DB
      .prepare(
        `SELECT n.id FROM notes n JOIN people p ON p.user_id = n.sender_id
         WHERE n.status = 'approved' AND n.send_at IS NULL AND n.demo = 1
           AND (p.demo = 1 OR p.is_admin = 1 OR p.user_id = ?1)`
      )
      .bind(env.OWNER_ID)
      .all<{ id: number }>()
    const at = now.toISOString()
    for (const row of due.results ?? []) {
      await env.DB
        .prepare("UPDATE notes SET send_at = ?2 WHERE id = ?1 AND status = 'approved'")
        .bind(row.id, at)
        .run()
    }
    return
  }

  // New Year notes that wait for nothing are due the moment they are approved.
  await env.DB
    .prepare(
      "UPDATE notes SET send_at = ?1 WHERE status = 'approved' AND send_at IS NULL AND demo = 0 AND new_year = 'now'"
    )
    .bind(now.toISOString())
    .run()

  // One read for everyone still waiting for a midnight (25 December, or
  // 1 January for a New Year note that asked to wait), with their cached
  // timezone, instead of a read per recipient every minute of a 26-hour night.
  type Waiting = { recipient_id: string; new_year: string | null; tz: string | null }
  const sql = `SELECT DISTINCT n.recipient_id AS recipient_id, n.new_year AS new_year, t.tz AS tz
     FROM notes n LEFT JOIN user_tz t ON t.user_id = n.recipient_id
     WHERE n.status = 'approved' AND n.send_at IS NULL AND n.demo = 0`
  let rows: Waiting[]
  try {
    rows = (await env.DB.prepare(sql).all<Waiting>()).results ?? []
  } catch {
    // The cache table is made on demand: make it and read again.
    await env.DB.prepare(
      'CREATE TABLE IF NOT EXISTS user_tz (user_id TEXT PRIMARY KEY, tz TEXT NOT NULL, at TEXT NOT NULL)'
    ).run()
    rows = (await env.DB.prepare(sql).all<Waiting>()).results ?? []
  }

  // Most people share a handful of timezones, and Intl is not free on a
  // 10 ms CPU budget: one midnight per day and timezone per run.
  const midnights = new Map<string, Date>()
  const midnightIn = (day: string, tz: string): Date => {
    const key = `${day} ${tz}`
    let at = midnights.get(key)
    if (!at) {
      at = localMidnightUTC(day, tz)
      midnights.set(key, at)
    }
    return at
  }

  // Live lookups are capped so a pile of cache misses (or accounts whose
  // lookup always fails) cannot spend the budget the deliveries need.
  let lookups = Math.min(LIVE_TZ_LOOKUPS_MAX, budget.left)
  const updates: D1PreparedStatement[] = []
  for (const row of rows) {
    const recipientId = row.recipient_id
    const day = waitsForDay(row)
    // Approved in the instant since the write above: the next run takes it.
    if (!day) continue
    const lastMidnight = day === NEW_YEAR_DAY ? NEW_YEAR_LAST_MIDNIGHT_MS : LAST_MIDNIGHT_MS
    let tz = row.tz
    if (tz === null && lookups > 0) {
      lookups -= 1
      budget.left -= 1
      tz = await userTzOrNull(env, recipientId)
    }
    // The lookup failed: guessing UTC could deliver hours before their
    // midnight, so wait for the next run. Once the day has started everywhere
    // the timezone no longer matters and nothing is left waiting on it.
    if (tz === null && now.getTime() < lastMidnight) continue
    const midnight = midnightIn(day, tz ?? 'UTC')

    // Not their midnight yet: leave the notes waiting.
    if (now < midnight) continue

    updates.push(
      env.DB.prepare(
        "UPDATE notes SET send_at = ?2 WHERE recipient_id = ?1 AND status = 'approved' AND send_at IS NULL AND COALESCE(new_year, '') = ?3"
      ).bind(recipientId, midnight.toISOString(), row.new_year ?? '')
    )
  }
  // One round trip when a whole timezone turns over at once.
  if (updates.length > 0) await env.DB.batch(updates)
}

// --- the delivery: one person, one message, every note at once ---

export async function deliverAll(
  env: Env,
  _now: Date,
  budget: CronBudget = { left: 36 }
): Promise<DeliveryStats> {
  // Demo notes are judged on the rehearsal clock, everything else on real
  // time, so a demo running ahead cannot release a real note early.
  const realNow = new Date()
  const demo = await demoState(env)
  const demoNow = new Date(demo.clock ?? realNow.getTime())
  const recipients = await listRecipientsDue(
    env.DB,
    realNow.toISOString(),
    demoNow.toISOString()
  )
  let didOne = false
  let sentNotes = 0
  let sentRecipients = 0
  let sentReplies = 0

  for (const recipientId of recipients) {
    const claimed: number[] = []
    let due: Note[] = []
    try {
      due = await listNotesDueFor(
        env.DB,
        recipientId,
        realNow.toISOString(),
        demoNow.toISOString()
      )
      if (due.length === 0) continue

      // How many Slack fetches this person will cost: openDm and one post per
      // message chunk. The help-channel reveals wait for revealSentFeedNotes,
      // so a busy midnight spends its budget on DMs first. Stop before going
      // over this tick's budget: the remaining recipients stay due and go out
      // on the next minute's run.
      const planned = buildDeliveryMessages(due)
      const cost = 1 + planned.length
      if (budget.left < cost) {
        if (didOne) break
        // A single heavy recipient still has to go out: let it borrow.
        budget.left = cost
      }
      budget.left -= cost

      // Claim each note before sending it: an overlapping run cannot claim the
      // same row, so the same note is never delivered twice.
      // Each note on its own clock: a real note claimed while the demo clock
      // runs behind would otherwise be "due" again at once and could be
      // claimed by an overlapping run.
      const notes: typeof due = []
      for (const note of due) {
        const clock = note.demo === 1 ? demoNow : realNow
        const retryAt = new Date(clock.getTime() + 30 * 60_000).toISOString()
        if (await claimDueNote(env.DB, note.id, retryAt, clock.toISOString())) {
          notes.push(note)
          claimed.push(note.id)
        }
      }
      if (notes.length === 0) continue

      let imagesByNote: Map<number, string[]> | undefined
      try {
        imagesByNote = await imageUrlsForNotes(
          env,
          notes.map((n) => n.id)
        )
      } catch (err) {
        console.error('delivery images lookup failed', String(err))
      }
      const dmChannel = await openDm(env, recipientId)
      const byId = new Map(notes.map((n) => [n.id, n]))
      let recipientOriginals = 0
      for (const message of buildDeliveryMessages(notes, imagesByNote)) {
        await postMessage(env, { channel: dmChannel, text: message.text, blocks: message.blocks })
        // Marked as soon as it lands, in one write, before anything else can
        // fail: a note that was delivered is never delivered again.
        await markSentMany(env.DB, message.noteIds)
        for (const id of message.noteIds) {
          if (byId.get(id)?.reply_to) sentReplies += 1
          else {
            sentNotes += 1
            recipientOriginals += 1
          }
        }
      }
      if (recipientOriginals > 0) sentRecipients += 1

      if (demo.on) {
        await demoLog(env, fmt(M.demoLogRelease, { recipient: recipientId, n: notes.length }))
      }
      didOne = true
    } catch (err) {
      // Only what actually landed is marked sent, so the next run picks up
      // exactly the rest - but not every minute: an undeliverable recipient
      // (deactivated account) backs off half an hour at a time.
      console.error('delivery failed', String(err))
      await logDebug(env.DB, 'deliver failed', `${recipientId} ${String(err)}`)
      // Back off half an hour, or exactly as long as Slack asked.
      const asked = (err as { retryAfter?: number }).retryAfter
      const waitMs = asked ? asked * 1000 : 30 * 60_000
      // The claim already moved these out of "due", so they are named here
      // rather than listed again. Notes that did land are sent, not approved,
      // and backOffDue leaves them alone. Demo notes back off on the demo clock.
      const demoIds = new Set(
        claimed.filter((id) => due.find((n) => n.id === id)?.demo === 1)
      )
      const realIds = claimed.filter((id) => !demoIds.has(id))
      await backOffDue(env.DB, realIds, new Date(realNow.getTime() + waitMs).toISOString()).catch(() => {})
      await backOffDue(env.DB, [...demoIds], new Date(demoNow.getTime() + waitMs).toISOString()).catch(
        () => {}
      )
      // Slack asked us to slow down: the rest stay due for the next tick.
      if (asked) break
    }
  }
  return { notes: sentNotes, recipients: sentRecipients, replies: sentReplies }
}

// --- tell the review channel when notes actually go out -------------------
// Each delivery batch posts a fresh @channel ping. Like the admin channel
// ping feature, the broadcast token rides inside an attachment text field:
// top-level message text gets stored as literal "@channel" in this workspace.
async function announceDeliveries(env: Env, tick: DeliveryStats): Promise<void> {
  // Only original Christmas notes get the roll call. Replies are answers to
  // notes that already went out; announcing and @channel-pinging for them is
  // noise in the review channel.
  if (!env.REVIEW_CHANNEL_ID || tick.notes <= 0) return
  // This is the Christmas Day roll call. Afterwards notes go out one at a
  // time as they are approved, and an @channel for each would be noise.
  if (Date.now() >= SEASON_END_MS) return
  const sent = await env.DB
    .prepare(
      "SELECT COUNT(*) AS notes, COUNT(DISTINCT recipient_id) AS recipients FROM notes WHERE status = 'sent' AND demo = 0 AND reply_to IS NULL"
    )
    .first<{ notes: number; recipients: number }>()
  const sentNotes = sent?.notes ?? 0
  const sentRecipients = sent?.recipients ?? 0
  const queued = await env.DB
    .prepare(
      "SELECT COUNT(*) AS notes, COUNT(DISTINCT recipient_id) AS recipients FROM notes WHERE status = 'approved' AND demo = 0 AND reply_to IS NULL"
    )
    .first<{ notes: number; recipients: number }>()
  const queuedNotes = queued?.notes ?? 0
  const queuedRecipients = queued?.recipients ?? 0
  const done = queuedNotes === 0
  const body = [
    `📬 *notes sent out* — ${tick.notes} notes just went to ${tick.recipients} recipients at their local midnight.`,
    `Total sent: ${sentNotes} notes to ${sentRecipients} recipients.`,
    done
      ? '✅ all christmas notes have been sent out.'
      : `Still queued: ${queuedNotes} notes for ${queuedRecipients} recipients.`,
  ].join(' ')
  const text = `${body}\n\n<!channel>`
  await postMessage(env, {
    channel: env.REVIEW_CHANNEL_ID,
    attachments: [{ text, fallback: text }],
  })
}

// --- the help-channel lines name both ends once the notes have landed ---
// Cosmetic, so it only gets what the deliveries left over this tick. A
// revealed line's feed_ts is cleared: nothing reads it once a note is sent.

const REVEAL_PER_TICK = 20
// Only recent deliveries: older sent notes were revealed before this step
// existed and still carry their feed_ts.
const REVEAL_WINDOW_MS = 2 * 24 * 60 * 60 * 1000

export async function revealSentFeedNotes(env: Env, now: Date, budget: CronBudget): Promise<void> {
  const take = Math.min(REVEAL_PER_TICK, budget.left)
  if (take <= 0) return
  const since = new Date(now.getTime() - REVEAL_WINDOW_MS).toISOString()
  const rows = await env.DB
    .prepare(
      `SELECT * FROM notes WHERE status = 'sent' AND feed_ts IS NOT NULL AND sent_at >= ?1
       ORDER BY sent_at ASC LIMIT ?2`
    )
    .bind(since, take)
    .all<Note>()
  for (const note of rows.results ?? []) {
    budget.left -= 1
    if (await revealFeedNote(env, note)) await setFeedTs(env.DB, note.id, null)
  }
}

// --- two weeks after sent_at: blank the body, keep the row ---

const BODY_RETENTION_DAYS = 14

async function blankOldBodies(env: Env, now: Date): Promise<void> {
  // Event ids only matter for a retry window of minutes; keep a month and let
  // the table stay small forever.
  await env.DB
    .prepare('DELETE FROM events_seen WHERE at <= ?1')
    .bind(new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000).toISOString())
    .run()
  const cutoff = new Date(
    now.getTime() - BODY_RETENTION_DAYS * 24 * 60 * 60 * 1000
  ).toISOString()
  await env.DB
    .prepare(
      "UPDATE notes SET body = '' WHERE status = 'sent' AND sent_at IS NOT NULL AND sent_at <= ?1 AND body <> ''"
    )
    .bind(cutoff)
    .run()
  await pruneImages(env, cutoff)
}

// --- milestone announcements in the help channel every 50 notes ---

const MILESTONE_STEP = 50

async function announceMilestones(env: Env): Promise<void> {
  // "N notes written for christmas" belongs to Christmas.
  if (Date.now() >= SEASON_END_MS) return
  const row = await env.DB
    .prepare("SELECT COUNT(*) AS n FROM notes WHERE status IN ('pending', 'approved', 'sent')")
    .first<{ n: number }>()
  const total = row?.n ?? 0
  const reached = Math.floor(total / MILESTONE_STEP) * MILESTONE_STEP
  if (reached < MILESTONE_STEP) return

  const settings = await allSettings(env.DB)
  const last = Number.parseInt(settings.milestone_last || '0', 10) || 0

  // The premature 50 was recorded before the count was limited to live notes.
  // While the live count is still under 50, clear that marker (the write
  // starts working again after any D1 limit reset) so 50 gets announced once
  // it is real.
  if (last === MILESTONE_STEP && total < MILESTONE_STEP) {
    await env.DB
      .prepare("UPDATE settings SET value = '' WHERE key = 'milestone_last'")
      .run()
      .catch(() => {})
    return
  }
  if (reached <= last) return

  // Claim the milestone first: if the write fails (limit, outage) nothing is
  // posted, so the announcement can never repeat every minute.
  const claim = await env.DB
    .prepare(
      `INSERT INTO settings (key, value) VALUES ('milestone_last', ?1)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value
       WHERE COALESCE(CAST(NULLIF(settings.value, '') AS INTEGER), 0) < ?2`
    )
    .bind(String(reached), reached)
    .run()
  if ((claim.meta?.changes ?? 0) === 0) return

  try {
    await postMessage(env, {
      channel: env.HELP_CHANNEL_ID,
      text: fmt(M.notesMilestone, { n: reached }),
    })
  } catch (err) {
    console.error('milestone post failed', String(err))
  }
}

// --- nudge the review channel when the queue goes stale or review closes ---
// Real clock: demo notes are auto-approved, so they never sit in the queue.

async function claimSetting(env: Env, key: string, from: string, to: string): Promise<boolean> {
  // Compare-and-swap: two isolates running the same minute cannot both win.
  const res = await env.DB
    .prepare(
      `INSERT INTO settings (key, value) VALUES (?1, ?3)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value WHERE settings.value = ?2`
    )
    .bind(key, from, to)
    .run()
  clearSettingsCache()
  return (res.meta?.changes ?? 0) > 0
}

async function nudgeReviewQueue(env: Env, now: Date, budget: CronBudget): Promise<void> {
  const settings = await allSettings(env.DB)
  if (!isOn(settings.queue_nudge)) return
  if (budget.left < 1) return
  const queue = await pendingSummary(env.DB)
  // Late notes stay reviewable past review_close, so keep nudging for them,
  // and for New Year notes, which review_close was never about.
  const reviewingNewYear = now.getTime() >= newYearOpensAt(settings) && now.getTime() < NEW_YEAR_END_MS
  const reviewClose =
    (isOn(settings.allow_late) && now.getTime() < LAST_MIDNIGHT_MS) || reviewingNewYear
      ? ''
      : settings.review_close ?? ''
  const kind = nudgeDecision({
    now: now.getTime(),
    pending: queue.n,
    oldest: queue.oldest,
    reviewClose,
    closeWarnedFor: settings.nudge_close_for ?? '',
    lastNudgeAt: settings.nudge_last_at ?? '',
  })
  if (!kind) return

  // Claim first, post second: a failed write must never mean a post a minute.
  const claimed =
    kind === 'closing'
      ? await claimSetting(env, 'nudge_close_for', settings.nudge_close_for ?? '', reviewClose)
      : await claimSetting(env, 'nudge_last_at', settings.nudge_last_at ?? '', now.toISOString())
  if (!claimed) return
  // A closing warning also counts as the latest nudge.
  if (kind === 'closing') await setSettings(env.DB, { nudge_last_at: now.toISOString() })

  budget.left -= 1
  const text = nudgeText(kind, { now: now.getTime(), pending: queue.n, oldest: queue.oldest, reviewClose })
  const oldest = await oldestPendingCard(env.DB)
  const blocks = [section(text)]
  if (oldest?.review_ts) {
    blocks.push(
      actions(
        button({
          action_id: 'digest_open',
          text: M.adminGlanceReview,
          url: permalink(env.REVIEW_CHANNEL_ID, oldest.review_ts),
        })
      )
    )
  }
  try {
    await postMessage(env, { channel: env.REVIEW_CHANNEL_ID, text, blocks })
  } catch (err) {
    console.error('queue nudge failed', String(err))
  }
}

// --- keep the stats canvas current: rewrite only when the numbers change ---
// syncStatsCanvas takes a D1 lock and only edits the saved canvas in place;
// a failed edit backs off for 10 minutes.

async function updateStatsCanvas(env: Env): Promise<void> {
  const settings = await allSettings(env.DB)
  if (!settings.stats_canvas_url) return
  try {
    await syncStatsCanvas(env, { respectBackoff: true })
  } catch (err) {
    console.error('stats canvas update failed', String(err))
  }
}

// --- the pinned digest exists from the first run, even with an empty queue ---
// refreshDigest only fires when the queue changes, so with no notes ever
// submitted nothing would ever post it. Once digest_ts is set this instead
// retries a pin that failed earlier, so the anchor appears without reposting.

async function ensureDigest(env: Env): Promise<void> {
  // Cheap when nothing changed (the digest compares a signature and skips),
  // and it heals a stale count or a missing pin after any dropped refresh.
  await refreshDigest(env)
}
