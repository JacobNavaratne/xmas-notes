// Flow: respond to a note you received, from the "send a response" button in
// the delivery DM. Every delivered note carries exactly one such button; a
// written response becomes a new note addressed to the original sender,
// routed through the same review pipeline as any note. It is anonymous by
// default; open signing is allowed only when the original note was itself
// named (so the replier already knew the sender).

import type { Env } from './config'
import { logDebug } from './debug'
import { inDemo } from './demo'
import { context, input, modal, richTextInput } from './blocks'
import { M, fmt } from './messages'
import { richTextInputValue } from './richtext'
import { countCaps, countPair, getNote, insertNote, type Note } from './notes'
import { ensurePerson, getPerson } from './people'
import { getNumberSetting } from './settings'
import { openView } from './slack'
import { userDisplayMrkdwn } from './users'
import { BODY_MAX, afterNoteInserted, aiOptInModal } from './flow-send'
import { responseModeFromView } from './flow-response'
import { recipientLabelForSender } from './reply-visibility'

export function replyComposeModal(note: Note): Record<string, unknown> {
  return modal({
    callback_id: 'note_reply_submit',
    title: M.replyModalTitle,
    submit: M.writeSubmit,
    close: M.cancel,
    private_metadata: String(note.id),
    blocks: [
      context(M.replyIntro),
      input({
        block_id: 'block_reply_body',
        label: M.bodyLabel,
        element: richTextInput({
          action_id: 'body',
          placeholder: M.bodyPlaceholder,
          min_lines: 5,
          max_lines: 16,
        }),
      }),
    ],
  })
}

// The button under a delivered note: only the person it was delivered to gets
// a composer, and only while the note is still a sent one. The response is
// always anonymous, so a named note can be answered anonymously too.
export async function openReply(
  env: Env,
  actorId: string,
  value: string,
  trigger: string
): Promise<void> {
  const noteId = Number(value)
  if (!Number.isFinite(noteId) || noteId <= 0) return
  const note = await getNote(env.DB, noteId)
  if (!note || note.recipient_id !== actorId) return
  if (note.status !== 'sent') return
  await openView(env, actorId, replyComposeModal(note), trigger)
}

// Validation runs synchronously so Slack gets response_action errors; every
// Slack call on the success path runs in ctx.waitUntil. The submissions
// window does not gate replies: they happen on delivery day, when the window
// is long closed. Bans, opt-outs and caps still apply.
export async function submitReply(
  env: Env,
  payload: any,
  ctx: ExecutionContext
): Promise<
  | { response_action: 'errors'; errors: Record<string, string> }
  | { response_action: 'update'; view: Record<string, unknown> }
  | Record<string, never>
> {
  const userId: string = payload.user.id
  const values = payload.view.state.values ?? {}
  const body = richTextInputValue(values.block_reply_body?.body).trim()

  const errors: Record<string, string> = {}
  if (body.length === 0) errors.block_reply_body = M.replyErrEmpty
  else if (body.length > BODY_MAX) errors.block_reply_body = fmt(M.replyErrTooLong, { max: BODY_MAX })

  const noteId = Number(payload.view.private_metadata)
  const note = Number.isFinite(noteId) && noteId > 0 ? await getNote(env.DB, noteId) : null
  // The note can change between the button click and the submit: retracted,
  // or the modal replayed by a stale client. Refuse rather than guess.
  if (!note || note.recipient_id !== userId || note.status !== 'sent') {
    errors.block_reply_body = M.replyErrGone
  }
  // Anonymous by default. An open response is only offered where it makes
  // sense — on a note whose sender the recipient already knows — and only
  // honoured there, however a client fashions its payload.
  const open = (note?.anonymous ?? 1) !== 1 && responseModeFromView(payload.view) === 'open'

  const { person: sender } = await ensurePerson(env.DB, userId)
  if (!errors.block_reply_body) {
    if (sender.banned) errors.block_reply_body = M.errSenderBanned
    else if (sender.opted_out) errors.block_reply_body = M.errSenderOptedOut
  }

  const recipientId = note?.sender_id
  // Named original notes already tell the replier who the sender is; only an
  // anonymous original needs the neutral label. Keep the same label in every
  // validation error so an anonymous sender can never be named back to them.
  let recipientLabel = M.replyRecipientLabel
  if (recipientId && open) {
    recipientLabel = recipientLabelForSender(
      { reply_to: noteId, anonymous: 0 },
      await userDisplayMrkdwn(env, recipientId)
    )
  }
  if (recipientId && !errors.block_reply_body) {
    const recipient = await getPerson(env.DB, recipientId)
    if (recipient?.opted_out) {
      errors.block_reply_body = fmt(M.errRecipientOptedOut, {
        recipient: recipientLabel,
      })
    }
  }

  // Caps: a reply counts like any other note to the same person. The pair
  // (replier -> original sender) is fresh unless they have exchanged before.
  if (recipientId && !errors.block_reply_body) {
    const [capPair, capSender, capRecipient, pair, sent, held] = await Promise.all([
      getNumberSetting(env.DB, 'cap_pair'),
      getNumberSetting(env.DB, 'cap_sender'),
      getNumberSetting(env.DB, 'cap_recipient'),
      countPair(env.DB, userId, recipientId),
      countCaps(env.DB, 'sender', userId),
      countCaps(env.DB, 'recipient', recipientId),
    ])
    if (pair >= capPair) {
      errors.block_reply_body = fmt(M.errPairCap, {
        n: pair,
        recipient: recipientLabel,
        cap: capPair,
      })
    } else if (sent >= capSender) {
      errors.block_reply_body = fmt(M.errSenderCap, { cap: capSender })
    } else if (held >= capRecipient) {
      errors.block_reply_body = open
        ? fmt(M.errRecipientCap, { recipient: recipientLabel, cap: capRecipient })
        : fmt(M.errRecipientCapReply, { cap: capRecipient })
    }
  }

  if (Object.keys(errors).length > 0) {
    ctx.waitUntil(
      logDebug(
        env.DB,
        'submit reply',
        `note=${noteId ?? '?'} body=${body.length} errs=${Object.keys(errors).join(',')}`
      ).catch(() => {})
    )
    return { response_action: 'errors', errors }
  }

  // Anonymous by default: the replier's signing choice only applies to a
  // named original. The demo flag rides the ordinary pipeline.
  const demo = await inDemo(env, sender)
  let replyId: number
  try {
    replyId = await insertNote(env.DB, {
      sender_id: userId,
      recipient_id: recipientId as string,
      body,
      anonymous: !open,
      replyTo: noteId,
      demo,
    })
  } catch (err) {
    console.error('insert reply failed', String(err))
    await logDebug(env.DB, 'insert reply failed', String(err)).catch(() => {})
    return { response_action: 'errors', errors: { block_reply_body: M.errDbBusy } }
  }
  ctx.waitUntil(
    logDebug(env.DB, 'submit reply', `note=${noteId} reply=${replyId} ok=1 body=${body.length}`).catch(
      () => {}
    )
  )

  const { askAi } = await afterNoteInserted(
    env,
    ctx,
    sender,
    demo,
    replyId,
    recipientId as string,
    body,
    !open
  )
  if (askAi) return { response_action: 'update', view: aiOptInModal() }
  return {}
}
