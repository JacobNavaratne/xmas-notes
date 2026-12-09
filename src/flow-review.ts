// Flow: review. Approve, reject (modal with three reasons), retract, and
// "read the whole thing". Every decision DMs the sender in the thread under
// their "on its way" message, and the sender is never told which reviewer
// decided anything.

import {
  modal,
  plainTextInput,
  radio,
  section,
  input,
  type Block,
} from './blocks'
import { approvedCard, pendingCard, rejectedCard } from './cards'
import { dropFeedNote, postFeedNote } from './feed'
import { cardInfoFor } from './flow-send'
import { escapeNames } from './escape'
import { refreshDigest } from './digest'
import { republishHome } from './home'
import { M, fmt } from './messages'
import { getNote, rejectNote, approveNote, retractToPending, type Note } from './notes'
import { ensurePerson } from './people'
import { chunkText, renderBody } from './render'
import { canReview } from './roles'
import { openDm, openView, postEphemeral, postMessage, updateMessage } from './slack'
import { userDisplayMrkdwn } from './users'
import type { Env } from './config'

async function guardReviewer(env: Env, actorId: string): Promise<boolean> {
  const { person } = await ensurePerson(env.DB, actorId)
  if (await canReview(env, person)) return true
  await postEphemeral(env, env.REVIEW_CHANNEL_ID, actorId, M.errNotReviewer).catch(() => {})
  return false
}

async function cardText(env: Env, note: Note): Promise<string> {
  const info = await cardInfoFor(env, note.recipient_id)
  return fmt(M.reviewNoteLine, { n: info.n, cap: info.cap, recipient: info.recipientName })
}

export async function editCard(env: Env, note: Note, blocks: Block[]): Promise<void> {
  if (!note.review_ts) return
  await updateMessage(env, note.review_channel ?? env.REVIEW_CHANNEL_ID, note.review_ts, {
    text: await cardText(env, note),
    blocks,
  })
}

// --- approve ---

export async function runApprove(env: Env, actorId: string, noteId: number): Promise<void> {
  if (!(await guardReviewer(env, actorId))) return
  const note = await getNote(env.DB, noteId)
  if (!note || note.status !== 'pending') return
  // A second click, or a withdrawal that landed first, stops here.
  if (!(await approveNote(env.DB, noteId, actorId))) return
  const fresh = await getNote(env.DB, noteId)
  if (!fresh) return
  await editCard(env, fresh, approvedCard(fresh, await cardInfoFor(env, fresh.recipient_id)))

  // The sender is told, in the right thread, with no reviewer named.
  if (fresh.sender_ts) {
    const dmChannel = await openDm(env, fresh.sender_id)
    const recipientName = await userDisplayMrkdwn(env, fresh.recipient_id)
    await postMessage(env, {
      channel: dmChannel,
      text: fmt(M.senderApproved, { recipient: recipientName }),
      thread_ts: fresh.sender_ts,
    })
  }

  // The help channel gets a spoiler-free line, revealed on delivery day.
  await postFeedNote(env, fresh)

  await refreshDigest(env)
  await republishHome(env, fresh.sender_id)
}

// --- reject ---

export function rejectModal(noteId: number): Record<string, unknown> {
  return modal({
    callback_id: 'reject_reason',
    title: M.rejectModalTitle,
    submit: M.rejectSubmit,
    close: M.cancel,
    private_metadata: String(noteId),
    blocks: [
      input({
        block_id: 'block_reject_reason',
        label: M.rejectReasonLabel,
        element: radio({
          action_id: 'reason',
          options: [
            { text: M.rejectOptUnkind, value: M.rejectReasonUnkind },
            { text: M.rejectOptSpam, value: M.rejectReasonSpam },
            { text: M.rejectOptOther, value: M.rejectReasonOther },
          ],
        }),
      }),
      input({
        block_id: 'block_reject_other',
        label: M.rejectOtherLabel,
        optional: true,
        element: plainTextInput({ action_id: 'other', multiline: true }),
      }),
    ],
  })
}

export async function openRejectModal(
  env: Env,
  userId: string,
  noteId: number,
  triggerId?: string
): Promise<void> {
  await openView(env, userId, rejectModal(noteId), triggerId)
}

export async function submitReject(
  env: Env,
  payload: any,
  ctx: ExecutionContext
): Promise<{ response_action: 'errors'; errors: Record<string, string> } | Record<string, never>> {
  const noteId = Number(payload.view.private_metadata)
  const values = payload.view.state.values ?? {}
  const reason: string = values.block_reject_reason?.reason?.selected_option?.value ?? ''
  const detail: string = (values.block_reject_other?.other?.value ?? '').trim()

  const errors: Record<string, string> = {}
  if (!reason) errors.block_reject_reason = M.errRejectReason
  if (reason === M.rejectReasonOther && !detail) errors.block_reject_other = M.errRejectDetail
  if (Object.keys(errors).length > 0) return { response_action: 'errors', errors }

  const actorId: string = payload.user.id
  ctx.waitUntil(
    runReject(env, actorId, noteId, reason, detail).catch((err) =>
      console.error('reject failed', String(err))
    )
  )
  return {}
}

async function runReject(
  env: Env,
  actorId: string,
  noteId: number,
  reason: string,
  detail: string
): Promise<void> {
  if (!(await guardReviewer(env, actorId))) return
  const note = await getNote(env.DB, noteId)
  if (!note || note.status !== 'pending') return
  const rejected = await rejectNote(env.DB, noteId, {
    by: actorId,
    reason,
    detail: reason === M.rejectReasonOther ? detail : null,
    pendingOnly: true,
  })
  if (!rejected) return

  // Sender DM, reason only, no note copy, in the right thread.
  if (note.sender_ts) {
    const dmChannel = await openDm(env, note.sender_id)
    const recipientName = await userDisplayMrkdwn(env, note.recipient_id)
    const text =
      reason === M.rejectReasonOther
        ? fmt(M.senderRejectedOther, { recipient: recipientName, detail: escapeNames(detail) })
        : fmt(M.senderRejected, { recipient: recipientName, reason })
    await postMessage(env, { channel: dmChannel, text, thread_ts: note.sender_ts })
  }

  const fresh = await getNote(env.DB, noteId)
  if (fresh) await editCard(env, fresh, rejectedCard(fresh, await cardInfoFor(env, fresh.recipient_id)))
  await refreshDigest(env)
  await republishHome(env, note.sender_id)
}

// --- read the whole thing ---

export function readModal(note: Note): Record<string, unknown> {
  return modal({
    callback_id: 'read_note',
    title: M.readModalTitle,
    close: M.close,
    blocks: chunkText(renderBody(note.body)).map(section),
  })
}

export async function openReadModal(
  env: Env,
  userId: string,
  noteId: number,
  triggerId?: string
): Promise<void> {
  const note = await getNote(env.DB, noteId)
  if (!note) return
  await openView(env, userId, readModal(note), triggerId)
}

// --- retract ---

export function retractModal(noteId: number): Record<string, unknown> {
  return modal({
    callback_id: 'retract',
    title: M.retractModalTitle,
    submit: M.retractSubmit,
    close: M.cancel,
    private_metadata: String(noteId),
    blocks: [
      input({
        block_id: 'block_retract_reason',
        label: M.retractReasonLabel,
        element: plainTextInput({
          action_id: 'reason',
          placeholder: M.retractReasonPlaceholder,
          multiline: true,
        }),
      }),
    ],
  })
}

export async function openRetractModal(
  env: Env,
  userId: string,
  noteId: number,
  triggerId?: string
): Promise<void> {
  await openView(env, userId, retractModal(noteId), triggerId)
}

export async function submitRetract(
  env: Env,
  payload: any,
  ctx: ExecutionContext
): Promise<{ response_action: 'errors'; errors: Record<string, string> } | Record<string, never>> {
  const noteId = Number(payload.view.private_metadata)
  const values = payload.view.state.values ?? {}
  const reason: string = (values.block_retract_reason?.reason?.value ?? '').trim()
  if (!reason) {
    return { response_action: 'errors', errors: { block_retract_reason: M.errRetractReason } }
  }
  const actorId: string = payload.user.id
  ctx.waitUntil(
    runRetract(env, actorId, noteId, reason).catch((err) =>
      console.error('retract failed', String(err))
    )
  )
  return {}
}

async function runRetract(env: Env, actorId: string, noteId: number, reason: string): Promise<void> {
  if (!(await guardReviewer(env, actorId))) return
  const note = await getNote(env.DB, noteId)
  if (!note || note.status !== 'approved') return
  if (!(await retractToPending(env.DB, noteId))) return
  const fresh = await getNote(env.DB, noteId)
  if (!fresh) return
  await editCard(
    env,
    fresh,
    pendingCard(fresh, await cardInfoFor(env, fresh.recipient_id), {
      by: `<@${actorId}>`,
      // pendingCard escapes it: escaping here too printed "&amp;amp;".
      reason,
    })
  )
  // Approval is gone, so the help-channel line goes too.
  await dropFeedNote(env, fresh)
  await refreshDigest(env)
  await republishHome(env, fresh.sender_id)
}
