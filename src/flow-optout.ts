// Flow: opt out / opt in. One switch for everything. Opting out warns first,
// then cancels every approved and pending note addressed to the person, tells
// them how many they lost, and DMs each sender that their note was cancelled.
// Opting back in before their local midnight restores only the notes that
// were cancelled this way.

import { modal, section } from './blocks'
import { cancelledCard } from './cards'
import type { Env } from './config'
import { refreshDigest } from './digest'
import { cardInfoFor } from './flow-send'
import { dropFeedNote } from './feed'
import { republishHome } from './home'
import { DELIVERY_DAY, localMidnightUTC } from './time'
import { M, fmt } from './messages'
import {
  cancelNoteByOptOut,
  getNote,
  listCancelableForRecipient,
  listCancelledByOptOut,
  restoreNoteAfterOptIn,
  type NoteStatus,
} from './notes'
import { ensurePerson, setOptedOut } from './people'
import { openDm, postMessage, updateMessage } from './slack'
import { userDisplayMrkdwn, userTz } from './users'

export function optOutWarnModal(): Record<string, unknown> {
  return modal({
    callback_id: 'opt_out_confirm',
    title: M.optOutWarnTitle,
    submit: M.optOutSubmit,
    close: M.cancel,
    blocks: [section(M.optOutWarnBody)],
  })
}

export async function runOptOut(env: Env, userId: string): Promise<void> {
  const { person } = await ensurePerson(env.DB, userId)
  if (person.opted_out) return

  const cancelable = await listCancelableForRecipient(env.DB, userId)
  for (const note of cancelable) {
    await cancelNoteByOptOut(env.DB, note.id, note.status)
    // Approved notes may already have a help-channel line: take it away.
    await dropFeedNote(env, note)
  }
  await setOptedOut(env.DB, userId, true)

  const dmChannel = await openDm(env, userId)
  const text =
    cancelable.length === 0 ? M.optOutDone : fmt(M.optOutDoneN, { n: cancelable.length })
  await postMessage(env, { channel: dmChannel, text })

  for (const note of cancelable) {
    // Tell the sender, in the thread for that specific note.
    if (note.sender_ts) {
      const senderDm = await openDm(env, note.sender_id)
      const recipientName = await userDisplayMrkdwn(env, note.recipient_id)
      await postMessage(env, {
        channel: senderDm,
        text: fmt(M.optOutCancelledSender, { recipient: recipientName }),
        thread_ts: note.sender_ts,
      })
    }
    // Update the review card so the queue shows why it vanished.
    const fresh = await getNote(env.DB, note.id)
    if (fresh?.review_ts) {
      const info = await cardInfoFor(env, fresh.recipient_id)
      await updateMessage(env, fresh.review_channel ?? env.REVIEW_CHANNEL_ID, fresh.review_ts, {
        text: fmt(M.reviewNoteLine, { n: info.n, cap: info.cap, recipient: info.recipientName }),
        blocks: cancelledCard(fresh, info),
      })
    }
  }

  if (cancelable.some((n) => n.status === 'pending')) await refreshDigest(env)
  await republishHome(env, userId)
}

export async function runOptIn(env: Env, userId: string): Promise<void> {
  const { person } = await ensurePerson(env.DB, userId)
  if (!person.opted_out) return

  const tz = await userTz(env, userId)
  const late = Date.now() >= localMidnightUTC(DELIVERY_DAY, tz).getTime()

  let restored = 0
  let restoredPending = false
  if (!late) {
    const cancelled = await listCancelledByOptOut(env.DB, userId)
    for (const note of cancelled) {
      const original: NoteStatus | null =
        note.reject_detail === 'approved' || note.reject_detail === 'pending'
          ? note.reject_detail
          : null
      if (!original) continue
      await restoreNoteAfterOptIn(env.DB, note.id, original)
      restored += 1
      if (original === 'pending') restoredPending = true
    }
  }
  await setOptedOut(env.DB, userId, false)

  const dmChannel = await openDm(env, userId)
  const text = late
    ? M.optInTooLate
    : restored === 0
      ? M.optInDone
      : fmt(M.optInDoneN, { n: restored })
  await postMessage(env, { channel: dmChannel, text })

  if (restoredPending) await refreshDigest(env)
  await republishHome(env, userId)
}
