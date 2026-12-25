// "say thanks" on a delivered note: a thank-you to the sender, naming the
// person who tapped it - a sender with several recipients otherwise cannot
// tell which one replied. Only this DM names the thanker; the note itself
// never names its sender.
//
// Next to it, "wish them back": a short message that carries the wisher's
// name (unlike an anonymous reply), AI-reviewed for abuse like any note. One
// wish per note, ever; a rejected wish is refunded so it can be retried.

import type { Env } from './config'
import { logDebug } from './debug'
import { context, input, modal, plainTextInput } from './blocks'
import { M, fmt } from './messages'
import { escapeNames } from './escape'
import { claimThanks, claimWishBack, getNote, releaseWishBack } from './notes'
import { ensurePerson, getPerson } from './people'
import { openDm, openView, postMessage } from './slack'
import { userDisplayMrkdwn } from './users'
import { reviewBody } from './ai'
import { seasonFor, wishBackAllowed } from './season'

export const WISH_MAX = 200

export async function runThanks(env: Env, actorId: string, value: string): Promise<void> {
  const ids = value
    .split(',')
    .map((v) => Number(v))
    .filter((n) => Number.isFinite(n))
  if (ids.length === 0) return

  const senders = new Set<string>()
  for (const id of ids) {
    const note = await getNote(env.DB, id)
    // Only the person the notes were delivered to can thank anyone.
    if (!note || note.recipient_id !== actorId) continue
    // One thank-you per note, ever: a repeated tap changes nothing.
    if (!(await claimThanks(env.DB, id))) continue
    senders.add(note.sender_id)
  }

  for (const sender of senders) {
    try {
      // Opted out means no DMs from the bot, thank-yous included.
      const senderPerson = await getPerson(env.DB, sender)
      if (senderPerson?.opted_out) continue
      const dm = await openDm(env, sender)
      // The sender sent to several people, so "someone" is useless: name the
      // person who tapped the button. Only this DM changes - the note itself
      // never names its sender.
      await postMessage(env, {
        channel: dm,
        text: fmt(M.thanksReceived, { who: await userDisplayMrkdwn(env, actorId) }),
      })
    } catch (err) {
      console.error('thanks dm failed', String(err))
    }
  }
}

// --- wish them back ---

function wishIds(value: string): number[] {
  return value
    .split(',')
    .map((v) => Number(v))
    .filter((n) => Number.isFinite(n) && n > 0)
}

// Only the person the notes were delivered to can wish back, and only while
// the notes are still sent ones.
async function wishableNotes(env: Env, actorId: string, value: string) {
  const notes = []
  for (const id of wishIds(value)) {
    const note = await getNote(env.DB, id)
    if (note && note.recipient_id === actorId && note.status === 'sent') notes.push(note)
  }
  return notes
}

export function wishBackModal(ids: number[]): Record<string, unknown> {
  return modal({
    callback_id: 'wish_back_submit',
    title: M.wishBackModalTitle,
    submit: M.writeSubmit,
    close: M.cancel,
    private_metadata: ids.join(','),
    blocks: [
      context(M.wishBackHint),
      input({
        block_id: 'block_wish_body',
        label: M.wishBackLabel,
        element: plainTextInput({
          action_id: 'wish',
          placeholder: M.wishBackPlaceholder,
          max_length: WISH_MAX,
        }),
      }),
    ],
  })
}

export async function openWishBack(
  env: Env,
  actorId: string,
  value: string,
  trigger: string
): Promise<void> {
  const notes = await wishableNotes(env, actorId, value)
  if (notes.length === 0) return
  await openView(env, actorId, wishBackModal(notes.map((n) => n.id)), trigger)
}

// Validation runs synchronously so Slack gets response_action errors; the
// review and every Slack call run in ctx.waitUntil.
export async function submitWishBack(
  env: Env,
  payload: any,
  ctx: ExecutionContext
): Promise<
  | { response_action: 'errors'; errors: Record<string, string> }
  | Record<string, never>
> {
  const userId: string = payload.user.id
  const values = payload.view.state.values ?? {}
  const body = String(values.block_wish_body?.wish?.value ?? '').trim()

  const errors: Record<string, string> = {}
  if (body.length === 0) errors.block_wish_body = M.wishBackErrEmpty
  else if (body.length > WISH_MAX) errors.block_wish_body = fmt(M.wishBackErrTooLong, { max: WISH_MAX })

  const { person } = await ensurePerson(env.DB, userId)
  if (!errors.block_wish_body) {
    if (person.banned) errors.block_wish_body = M.errSenderBanned
    else if (person.opted_out) errors.block_wish_body = M.errSenderOptedOut
  }

  const season = await seasonFor(env, userId)
  const ids = wishIds(String(payload.view.private_metadata ?? ''))
  const notes = []
  for (const id of ids) {
    const note = await getNote(env.DB, id)
    if (note && note.recipient_id === userId && note.status === 'sent') notes.push(note)
  }
  if (ids.length > 0 && notes.length === 0 && !errors.block_wish_body) {
    errors.block_wish_body = M.wishBackErrGone
  }
  // Christmas notes stop accepting wish backs once New Year notes start; New
  // Year notes keep theirs through the end of January.
  const allowed = notes.filter((note) => wishBackAllowed(note, season))
  if (notes.length > 0 && allowed.length === 0 && !errors.block_wish_body) {
    errors.block_wish_body = M.wishBackErrClosed
  }

  // The claim is the double-submit guard: a second submit of the same modal
  // loses the race and is told so, before anything is sent.
  const claimed: typeof notes = []
  if (!errors.block_wish_body) {
    for (const note of allowed) {
      if (await claimWishBack(env.DB, note.id)) claimed.push(note)
    }
    if (allowed.length > 0 && claimed.length === 0) {
      errors.block_wish_body = M.wishBackErrAlready
    }
  }

  if (Object.keys(errors).length > 0) {
    ctx.waitUntil(
      logDebug(env.DB, 'submit wish', `errs=${Object.keys(errors).join(',')}`).catch(() => {})
    )
    return { response_action: 'errors', errors }
  }

  ctx.waitUntil(
    handleWishBack(env, claimed, body, userId)
      .then(() =>
        logDebug(env.DB, 'submit wish', `notes=${claimed.map((n) => n.id).join(',')} ok=1 body=${body.length}`)
      )
      .catch((err) => {
        console.error('wish back failed', String(err))
        return logDebug(env.DB, 'wish back failed', String(err).slice(0, 200))
      })
  )
  return {}
}

async function handleWishBack(
  env: Env,
  claimed: { id: number; sender_id: string }[],
  body: string,
  wisherId: string
): Promise<void> {
  // Same abuse review as a note. A rejected wish is stored nowhere and sent
  // to nobody; the claim is refunded so the wisher can try again. A flagged
  // one still goes: it is below the reject line and carries the wisher's
  // name, which is deterrent enough for two hundred characters.
  const verdict = await reviewBody(env, body)
  if (verdict?.decision === 'rejected') {
    for (const note of claimed) await releaseWishBack(env.DB, note.id)
    try {
      const dm = await openDm(env, wisherId)
      await postMessage(env, { channel: dm, text: M.wishBackModerated })
    } catch (err) {
      console.error('wish moderated dm failed', String(err))
    }
    await logDebug(env.DB, 'wish back moderated', `notes=${claimed.map((n) => n.id).join(',')}`).catch(() => {})
    return
  }

  const senders = [...new Set(claimed.map((n) => n.sender_id))]
  for (const sender of senders) {
    try {
      // Opted out means no DMs from the bot, wishes included.
      const senderPerson = await getPerson(env.DB, sender)
      if (senderPerson?.opted_out) continue
      const dm = await openDm(env, sender)
      await postMessage(env, {
        channel: dm,
        text: fmt(M.wishBackWithThanks, {
          who: await userDisplayMrkdwn(env, wisherId),
          // A wish is plain text, not a note body: no formatting to keep,
          // so mentions and blockquotes get escaped wholesale.
          wish: escapeNames(body),
        }),
      })
    } catch (err) {
      console.error('wish dm failed', String(err))
    }
  }
}
