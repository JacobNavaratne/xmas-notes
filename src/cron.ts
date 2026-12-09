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
import { editCard } from './flow-review'
import { cardInfoFor } from './flow-send'
import { DELIVERY_DAY, localMidnightUTC } from './time'
import { M, fmt } from './messages'
import {
  getNote,
  holdNote,
  listNotesDueFor,
  listPendingHeldNotes,
  listRecipientsDue,
  markSent,
  statusCounts,
} from './notes'
import { getPerson } from './people'
import { buildDeliveryMessages } from './delivery'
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
    ['schedule', scheduleChristmas],
    ['deliver', deliverAll],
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

async function announceUp(env: Env, now: Date): Promise<void> {
  const settings = await allSettings(env.DB)
  if (settings.last_deploy === env.BUILD_TAG) return
  const counts = await statusCounts(env.DB)
  await postMessage(env, {
    channel: env.REVIEW_CHANNEL_ID,
    text: fmt(M.botUp, {
      build: env.BUILD_TAG,
      when: now.toISOString().slice(11, 16),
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

// --- christmas day: every approved note is stamped with the recipient's own
// midnight, all at the same time. Nothing is staggered any more: everyone's
// notes land together, in one go. ---

async function scheduleChristmas(env: Env, now: Date): Promise<void> {
  const rows = await env.DB
    .prepare(
      "SELECT DISTINCT recipient_id FROM notes WHERE status = 'approved' AND send_at IS NULL"
    )
    .all<{ recipient_id: string }>()

  // Demo wants it now, not on 25 December.
  const demo = await demoState(env)

  for (const row of rows.results ?? []) {
    const recipientId = row.recipient_id
    const midnight = demo.on
      ? new Date(now.getTime())
      : localMidnightUTC(DELIVERY_DAY, await userTz(env, recipientId))

    // Not their christmas yet: leave the notes waiting.
    if (!demo.on && now < midnight) continue

    await env.DB
      .prepare(
        "UPDATE notes SET send_at = ?2 WHERE recipient_id = ?1 AND status = 'approved' AND send_at IS NULL"
      )
      .bind(recipientId, midnight.toISOString())
      .run()
  }
}

// --- the delivery: one person, one message, every note at once ---

async function deliverAll(env: Env, now: Date): Promise<void> {
  const recipients = await listRecipientsDue(env.DB, now.toISOString())
  const demo = await demoState(env)

  for (const recipientId of recipients) {
    try {
      const notes = await listNotesDueFor(env.DB, recipientId, now.toISOString())
      if (notes.length === 0) continue

      const dmChannel = await openDm(env, recipientId)
      for (const message of buildDeliveryMessages(notes)) {
        await postMessage(env, { channel: dmChannel, text: message.text, blocks: message.blocks })
      }

      for (const note of notes) {
        await markSent(env.DB, note.id)
        // The help-channel line flips from "added to the list" to "sent".
        await revealFeedNote(env, note)
      }

      if (demo.on) {
        await demoLog(env, fmt(M.demoLogRelease, { recipient: recipientId, n: notes.length }))
      }
    } catch (err) {
      // Nothing is marked sent on failure, so the next run retries cleanly.
      console.error('delivery failed', String(err))
      await logDebug(env.DB, 'deliver failed', `${recipientId} ${String(err)}`)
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
