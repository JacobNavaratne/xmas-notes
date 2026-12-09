// The only scheduler: one cron, every 10 minutes. Every send is a send_at on
// a row. Order inside a run: hold at review_close, heads-ups, midnight
// scheduling + announcements, due deliveries, then the 60-day body blank.

import { heldCard } from './cards'
import type { Env } from './config'
import { revealFeedNote } from './feed'
import { logDebug } from './debug'
import { demoLog, demoState, virtualNow } from './demo'
import { refreshDigest } from './digest'
import { editCard } from './flow-review'
import { cardInfoFor } from './flow-send'
import { DELIVERY_DAY, cadenceKey, intervalMinutesFor, localMidnightUTC } from './time'
import { M, fmt } from './messages'
import {
  countApprovedFor,
  getNote,
  holdNote,
  listDueNotes,
  listPendingHeldNotes,
  markSent,
  setSendAt,
  statusCounts,
} from './notes'
import { getPerson } from './people'
import { noteSections } from './render'
import { allSettings, getIsoSetting, setSettings } from './settings'
import { addPin, openDm, postMessage } from './slack'
import { userTz } from './users'

export async function runCron(env: Env): Promise<void> {
  // When demo is on the whole run works off the demo clock, so a scheduled
  // release can be tested at any date without touching the real one.
  const now = new Date(await virtualNow(env))
  const steps: [string, (env: Env, now: Date) => Promise<void>][] = [
    ['up', announceUp],
    ['hold', holdClosedReviews],
    ['heads_up', sendHeadsUps],
    ['schedule', scheduleMidnights],
    ['deliver', deliverDue],
    ['blank', blankOldBodies],
    ['digest', ensureDigest],
  ]
  for (const [name, fn] of steps) {
    try {
      await fn(env, now)
    } catch (err) {
      console.error(`cron ${name} failed`, String(err))
    }
  }
}

// --- one line in the review channel per deploy ---
// A restart should be visible in the channel people are already watching,
// with the queue as it stands. Recorded in last_deploy so it posts once.

async function announceUp(env: Env): Promise<void> {
  const settings = await allSettings(env.DB)
  if (settings.last_deploy === env.BUILD_TAG) return
  const counts = await statusCounts(env.DB)
  await postMessage(env, {
    channel: env.REVIEW_CHANNEL_ID,
    text: fmt(M.botUp, {
      build: env.BUILD_TAG,
      pending: counts.pending ?? 0,
      approved: counts.approved ?? 0,
      sent: counts.sent ?? 0,
    }),
  })
  await setSettings(env.DB, { last_deploy: env.BUILD_TAG })
}

// --- review_close: every remaining pending note becomes held ---

async function holdClosedReviews(env: Env, now: Date): Promise<void> {
  const closeAt = await getIsoSetting(env.DB, 'review_close')
  if (!closeAt || now < closeAt) return
  const pending = await listPendingHeldNotes(env.DB)
  if (pending.length === 0) return

  for (const note of pending) await holdNote(env.DB, note.id)

  // The sender is told once, one DM per sender, not per note.
  const bySender = new Map<string, number>()
  for (const note of pending) {
    bySender.set(note.sender_id, (bySender.get(note.sender_id) ?? 0) + 1)
  }
  for (const [sender, count] of bySender) {
    const dmChannel = await openDm(env, sender)
    const text = count === 1 ? M.heldOne : fmt(M.heldN, { n: count })
    await postMessage(env, { channel: dmChannel, text })
  }

  for (const note of pending) {
    if (!note.review_ts) continue
    const fresh = await getNote(env.DB, note.id)
    if (fresh) await editCard(env, fresh, heldCard(fresh, await cardInfoFor(env, fresh.recipient_id)))
  }
  await refreshDigest(env)
}

// --- 23 December: one heads-up per recipient holding approved notes ---

async function sendHeadsUps(env: Env, now: Date): Promise<void> {
  // Demo sends its own heads-up at approval time (a minute before delivery),
  // so the 24-hour heads-up must not fire on top of it.
  if ((await demoState(env)).on) return
  const headsUpAt = await getIsoSetting(env.DB, 'heads_up_at')
  if (!headsUpAt || now < headsUpAt) return

  const rows = await env.DB
    .prepare(
      "SELECT recipient_id, COUNT(*) AS n FROM notes WHERE status = 'approved' GROUP BY recipient_id"
    )
    .all<{ recipient_id: string; n: number }>()

  for (const row of rows.results ?? []) {
    const recipientId = row.recipient_id
    const person = await getPerson(env.DB, recipientId)
    if (person?.opted_out) continue

    const existing = await env.DB
      .prepare('SELECT sent_at FROM heads_up WHERE recipient_id = ?1')
      .bind(recipientId)
      .first<{ sent_at: string | null }>()
    if (existing?.sent_at) continue

    // After their midnight the announcement has taken over; no heads-up.
    const tz = await userTz(env, recipientId)
    if (now.getTime() >= localMidnightUTC(DELIVERY_DAY, tz).getTime()) continue

    try {
      const dmChannel = await openDm(env, recipientId)
      await postMessage(env, { channel: dmChannel, text: fmt(M.headsUp, { n: row.n }) })
    } catch (err) {
      console.error('heads-up failed', String(err))
      if (!existing) {
        // Row with sent_at NULL marks the attempt; next run retries.
        await env.DB
          .prepare('INSERT INTO heads_up (recipient_id, send_at, sent_at) VALUES (?1, ?2, NULL)')
          .bind(recipientId, headsUpAt.toISOString())
          .run()
      }
      continue
    }

    if (existing) {
      await env.DB
        .prepare('UPDATE heads_up SET sent_at = ?2 WHERE recipient_id = ?1')
        .bind(recipientId, now.toISOString())
        .run()
    } else {
      await env.DB
        .prepare(
          'INSERT INTO heads_up (recipient_id, send_at, sent_at) VALUES (?1, ?2, ?3)'
        )
        .bind(recipientId, headsUpAt.toISOString(), now.toISOString())
        .run()
    }
  }
}

// --- the recipient's local midnight: announcement row, send_at pass, DM ---

async function scheduleMidnights(env: Env, now: Date): Promise<void> {
  // In demo the whole point is speed: anything approved and unscheduled goes
  // out a minute from the demo clock instead of waiting for real midnight.
  if ((await demoState(env)).on) {
    const demoRows = await env.DB
      .prepare(
        "SELECT id FROM notes WHERE status = 'approved' AND send_at IS NULL ORDER BY id ASC"
      )
      .all<{ id: number }>()
    const at = new Date(now.getTime() + 60_000).toISOString()
    for (const row of demoRows.results ?? []) await setSendAt(env.DB, row.id, at)
    return
  }

  const rows = await env.DB
    .prepare(
      "SELECT recipient_id, COUNT(*) AS n FROM notes WHERE status = 'approved' AND send_at IS NULL GROUP BY recipient_id"
    )
    .all<{ recipient_id: string; n: number }>()

  for (const row of rows.results ?? []) {
    const recipientId = row.recipient_id
    const tz = await userTz(env, recipientId)
    const midnight = localMidnightUTC(DELIVERY_DAY, tz)
    const ann = await env.DB
      .prepare('SELECT * FROM announcements WHERE recipient_id = ?1 AND day = ?2')
      .bind(recipientId, DELIVERY_DAY)
      .first<{ send_at: string; note_count: number; sent_at: string | null }>()

    const unscheduled = await env.DB
      .prepare(
        "SELECT id FROM notes WHERE recipient_id = ?1 AND status = 'approved' AND send_at IS NULL ORDER BY reviewed_at ASC, id ASC"
      )
      .bind(recipientId)
      .all<{ id: number }>()
    const list = unscheduled.results ?? []

    if (!ann) {
      // Not their midnight yet: hold off.
      if (now < midnight) continue
      const interval = intervalMinutesFor(list.length)
      for (let i = 0; i < list.length; i++) {
        const at = new Date(midnight.getTime() + i * interval * 60_000)
        await setSendAt(env.DB, (list[i] as { id: number }).id, at.toISOString())
      }
      await env.DB
        .prepare(
          'INSERT INTO announcements (recipient_id, day, send_at, note_count, sent_at) VALUES (?1, ?2, ?3, ?4, NULL)'
        )
        .bind(recipientId, DELIVERY_DAY, midnight.toISOString(), list.length)
        .run()
    } else if (list.length > 0) {
      // Approved after the announcement (a retraction that came back, say):
      // queue them behind everything already scheduled.
      const last = await env.DB
        .prepare('SELECT MAX(send_at) AS m FROM notes WHERE recipient_id = ?1 AND send_at IS NOT NULL')
        .bind(recipientId)
        .first<{ m: string | null }>()
      const interval = intervalMinutesFor(list.length)
      let base = last?.m ? Date.parse(last.m) : Math.max(now.getTime(), midnight.getTime())
      if (base < now.getTime()) base = now.getTime()
      for (let i = 0; i < list.length; i++) {
        const at = new Date(base + (i + 1) * interval * 60_000)
        await setSendAt(env.DB, (list[i] as { id: number }).id, at.toISOString())
      }
    }

    // Send the announcement once (sent_at is the guard for the actual send).
    const fresh = await env.DB
      .prepare('SELECT note_count, sent_at FROM announcements WHERE recipient_id = ?1 AND day = ?2')
      .bind(recipientId, DELIVERY_DAY)
      .first<{ note_count: number; sent_at: string | null }>()
    if (!fresh || fresh.sent_at) continue
    const cadence = M[cadenceKey(intervalMinutesFor(fresh.note_count))]
    try {
      const dmChannel = await openDm(env, recipientId)
      await postMessage(env, {
        channel: dmChannel,
        text: fmt(M.announcement, { n: fresh.note_count, cadence }),
      })
      await env.DB
        .prepare('UPDATE announcements SET sent_at = ?3 WHERE recipient_id = ?1 AND day = ?2')
        .bind(recipientId, DELIVERY_DAY, now.toISOString())
        .run()
      // In demo the release is the thing being watched: give the drip a
      // visible starting gun in the demo channel.
      if ((await demoState(env)).on) {
        await demoLog(env, fmt(M.demoLogRelease, { recipient: recipientId, n: fresh.note_count }))
      }
    } catch (err) {
      // Stays unsent and retries next run.
      console.error('announcement failed', String(err))
    }
  }

  // Repair: notes scheduled but no announcement row (crash between writes).
  const orphans = await env.DB
    .prepare(
      `SELECT DISTINCT n.recipient_id AS recipient_id FROM notes n
       WHERE n.send_at IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM announcements a WHERE a.recipient_id = n.recipient_id AND a.day = ?1
         )`
    )
    .bind(DELIVERY_DAY)
    .all<{ recipient_id: string }>()
  for (const row of orphans.results ?? []) {
    const count = await env.DB
      .prepare("SELECT COUNT(*) AS n FROM notes WHERE recipient_id = ?1 AND status = 'approved'")
      .bind(row.recipient_id)
      .first<{ n: number }>()
    const tz = await userTz(env, row.recipient_id)
    await env.DB
      .prepare(
        'INSERT INTO announcements (recipient_id, day, send_at, note_count, sent_at) VALUES (?1, ?2, ?3, ?4, NULL)'
      )
      .bind(
        row.recipient_id,
        DELIVERY_DAY,
        localMidnightUTC(DELIVERY_DAY, tz).toISOString(),
        count?.n ?? 0
      )
      .run()
  }
}

// --- the drip: approved, send_at set, send_at <= now, batch of 50 ---

async function deliverDue(env: Env, now: Date): Promise<void> {
  const due = await listDueNotes(env.DB, now.toISOString(), 50)
  for (const note of due) {
    try {
      const remaining = await countApprovedFor(env.DB, note.recipient_id, note.id)
      const moreLine = remaining === 0 ? M.noteLast : fmt(M.noteMore, { n: remaining })
      const fromLine = note.anonymous
        ? M.noteFromAnon
        : fmt(M.noteFrom, { sender: note.sender_id })
      const blocks = noteSections({ body: note.body, fromLine, moreLine })
      const dmChannel = await openDm(env, note.recipient_id)
      await postMessage(env, {
        channel: dmChannel,
        text: `${fromLine} ${moreLine}`,
        blocks,
      })
      await markSent(env.DB, note.id)
      // The help-channel line now names both ends.
      await revealFeedNote(env, note)
    } catch (err) {
      // A failed send stays approved and retries next run.
      console.error('note delivery failed', String(err))
      await logDebug(env.DB, 'deliver failed', `note ${note.id} ${String(err)}`)
    }
  }
}

// --- 60 days after sent_at: blank the body, keep the row ---

async function blankOldBodies(env: Env, now: Date): Promise<void> {
  const cutoff = new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000).toISOString()
  await env.DB
    .prepare(
      "UPDATE notes SET body = '' WHERE status = 'sent' AND sent_at IS NOT NULL AND sent_at <= ?1 AND body <> ''"
    )
    .bind(cutoff)
    .run()
}

// --- the pinned digest exists from the first run, even with an empty queue ---
// refreshDigest only fires when the queue changes, so with no notes ever
// submitted nothing would ever post it. Once digest_ts is set this instead
// retries a pin that failed earlier, so the anchor appears without reposting.

async function ensureDigest(env: Env): Promise<void> {
  const settings = await allSettings(env.DB)
  if (!settings.digest_ts) {
    await refreshDigest(env)
    return
  }
  if (settings.digest_pinned === '1' || !settings.digest_channel) return
  await addPin(env, settings.digest_channel, settings.digest_ts)
    .then(() => setSettings(env.DB, { digest_pinned: '1' }))
    .catch((err) => console.error('digest pin retry failed', String(err)))
}
