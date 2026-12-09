// Flow: send a note. Modal, validation (one copy per failure), insert,
// the "on its way" DM with its stored ts, then the review card.

import { pendingCard } from './cards'
import type { Env } from './config'
import { escapeNames } from './escape'
import { refreshDigest } from './digest'
import {
  input,
  modal,
  plainTextInput,
  section,
  actions,
  button,
  type Block,
} from './blocks'
import { M, fmt } from './messages'
import {
  countCaps,
  countPair,
  countRecipientTotal,
  getNote,
  insertNote,
  setReviewTs,
  setSenderTs,
} from './notes'
import { ensurePerson, getPerson } from './people'
import { republishHome } from './home'
import { allSettings, getNumberSetting } from './settings'
import { openDm, openView, postMessage } from './slack'
import { resolveRecipient, userDisplayName } from './users'

export const BODY_MAX = 2000

const ANON_OPTION = '1'

export function writeModal(): Record<string, unknown> {
  return modal({
    callback_id: 'write_note',
    title: M.writeModalTitle,
    submit: M.writeSubmit,
    close: M.cancel,
    blocks: [
      input({
        block_id: 'block_recipient',
        label: M.recipientLabel,
        element: plainTextInput({
          action_id: 'recipient',
          placeholder: M.recipientPlaceholder,
        }),
      }),
      input({
        block_id: 'block_body',
        label: M.bodyLabel,
        element: plainTextInput({
          action_id: 'body',
          placeholder: M.bodyPlaceholder,
          multiline: true,
          max_length: BODY_MAX,
        }),
      }),
      input({
        block_id: 'block_anon',
        label: M.anonLabel,
        hint: M.anonHint,
        element: {
          type: 'checkbox',
          action_id: 'anon',
          options: [{ text: { type: 'plain_text', text: M.anonLabel, emoji: true }, value: ANON_OPTION }],
        },
      }),
    ],
  })
}

export async function openWriteModal(env: Env, userId: string, triggerId?: string): Promise<void> {
  await openView(env, userId, writeModal(), triggerId)
}

type Errors = Record<string, string>

// Validation runs synchronously so Slack gets response_action errors; every
// Slack call on the success path runs in ctx.waitUntil.
export async function submitWrite(
  env: Env,
  payload: any,
  ctx: ExecutionContext
): Promise<{ response_action: 'errors'; errors: Errors } | Record<string, never>> {
  const userId: string = payload.user.id
  const values = payload.view.state.values ?? {}
  const recipientInput: string = values.block_recipient?.recipient?.value ?? ''
  const bodyRaw: string = values.block_body?.body?.value ?? ''
  const anon: boolean = (values.block_anon?.anon?.selected_options ?? []).length > 0

  const errors: Errors = {}
  const settings = await allSettings(env.DB)

  // 1. submissions closed
  if (Date.now() >= Date.parse(settings.submissions_close ?? '')) {
    errors.block_recipient = M.errClosed
  }

  // 2. sender banned (and opted out: the switch is for everything)
  const { person: sender } = await ensurePerson(env.DB, userId)
  if (!errors.block_recipient) {
    if (sender.banned) errors.block_recipient = M.errSenderBanned
    else if (sender.opted_out) errors.block_recipient = M.errSenderOptedOut
  }

  // 3 + 4. self-note before recipient-not-found
  let recipientId: string | null = null
  if (!errors.block_recipient) {
    recipientId = await resolveRecipient(env, recipientInput)
    if (recipientId === userId) {
      errors.block_recipient = M.errSelf
      recipientId = null
    } else if (!recipientId) {
      errors.block_recipient = M.errRecipientNotFound
    }
  }

  // recipients who opted out are off limits too
  if (recipientId) {
    const recipient = await getPerson(env.DB, recipientId)
    if (recipient?.opted_out) {
      errors.block_recipient = fmt(M.errRecipientOptedOut, {
        recipient: await userDisplayName(env, recipientId),
      })
      recipientId = null
    }
  }

  // 5 + 6. body
  const body = bodyRaw.trim()
  if (body.length === 0) errors.block_body = M.errEmpty
  else if (body.length > BODY_MAX) errors.block_body = M.errTooLong

  // 7 + 8 + 9. caps: pair, sender, recipient postbox
  if (recipientId && !errors.block_recipient) {
    const capPair = await getNumberSetting(env.DB, 'cap_pair')
    const capSender = await getNumberSetting(env.DB, 'cap_sender')
    const capRecipient = await getNumberSetting(env.DB, 'cap_recipient')
    const recipientName = await userDisplayName(env, recipientId)
    const pair = await countPair(env.DB, userId, recipientId)
    if (pair >= capPair) {
      errors.block_recipient = fmt(M.errPairCap, { n: pair, recipient: recipientName, cap: capPair })
    } else {
      const sent = await countCaps(env.DB, 'sender', userId)
      if (sent >= capSender) {
        errors.block_recipient = fmt(M.errSenderCap, { cap: capSender })
      } else {
        const held = await countCaps(env.DB, 'recipient', recipientId)
        if (held >= capRecipient) {
          errors.block_recipient = fmt(M.errRecipientCap, {
            recipient: recipientName,
            cap: capRecipient,
          })
        }
      }
    }
  }

  if (Object.keys(errors).length > 0) return { response_action: 'errors', errors }

  // Success: insert pending, then DM + review card off the request.
  const noteId = await insertNote(env.DB, {
    sender_id: userId,
    recipient_id: recipientId as string,
    body,
    anonymous: anon,
  })
  ctx.waitUntil(
    postToReview(env, noteId).catch((err) => console.error('post to review failed', String(err)))
  )
  return {}
}

async function postToReview(env: Env, noteId: number): Promise<void> {
  const note = await getNote(env.DB, noteId)
  if (!note) return
  const recipientName = await userDisplayName(env, note.recipient_id)

  // The "on its way" DM first: its ts is the thread anchor for every decision.
  const dmChannel = await openDm(env, note.sender_id)
  const senderTs = await postMessage(env, {
    channel: dmChannel,
    text: fmt(M.onItsWay, { recipient: recipientName }),
  })
  await setSenderTs(env.DB, noteId, senderTs)

  const n = await countRecipientTotal(env.DB, note.recipient_id)
  const cap = await getNumberSetting(env.DB, 'cap_recipient')
  const info = { n, cap, recipientName: escapeNames(recipientName) }
  const blocks = pendingCard(note, info)
  const cardTs = await postMessage(env, {
    channel: env.REVIEW_CHANNEL_ID,
    text: fmt(M.reviewNoteLine, { n, cap, recipient: recipientName }),
    blocks,
  })
  await setReviewTs(env.DB, noteId, env.REVIEW_CHANNEL_ID, cardTs)
  await refreshDigest(env)
  await republishHome(env, note.sender_id)
}

// Used by the review flow to rebuild cards with fresh counts.
export async function cardInfoFor(
  env: Env,
  recipientId: string
): Promise<{ n: number; cap: number; recipientName: string }> {
  const n = await countRecipientTotal(env.DB, recipientId)
  const cap = await getNumberSetting(env.DB, 'cap_recipient')
  const recipientName = escapeNames(await userDisplayName(env, recipientId))
  return { n, cap, recipientName }
}

// Small helper kept here so the intro/nudge DMs share one shape.
export function introBlocks(introText: string): Block[] {
  return [
    section(introText),
    actions(button({ action_id: 'write_note', text: M.writeButton, style: 'primary' })),
  ]
}
