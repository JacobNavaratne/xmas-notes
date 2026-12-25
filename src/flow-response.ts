// Flow: "send a response" — the one button under every delivered note. The
// modal offers two canned, anonymous, instant presets (wish em back, thanks)
// and an optional free-text composer that rides the ordinary anonymous-reply
// review pipeline. Presets need no review: they are fixed safe strings. Every
// response hides the replier's identity in both directions, and each note
// accepts each preset exactly once, rate-capped per person per day.

import type { Env } from './config'
import { logDebug } from './debug'
import { actions, button, context, divider, input, modal, richTextInput, type Block } from './blocks'
import { M } from './messages'
import { getNote, claimThanks, claimWishBack, type Note } from './notes'
import { getPerson } from './people'
import { writeAudit } from './audit'
import { countRateEvent, DAY_MS, rateCount, RESPONSE_PRESET_EVENT } from './rate'
import { openDm, openView, postMessage } from './slack'

// A preset is one tap, so a pile of notes could mean a pile of taps. A daily
// ceiling per person keeps one busy DM from becoming a broadcast cannon; the
// per-note claims do the rest.
export const RESPONSE_PRESETS_PER_USER_PER_DAY = 25

export const PRESET_THANKS = M.responseThanksText
export const PRESET_WISH = M.responseWishText

function presetButtons(id: number): Block[] {
  return [
    actions(
      button({ action_id: 'response_thanks', text: M.responseThanksButton, value: String(id) }),
      button({ action_id: 'response_wish', text: M.responseWishButton, value: String(id) })
    ),
  ]
}

// The modal reuses the reply composer's callback and block ids, so a written
// response goes through submitReply unchanged: same caps, same review, same
// anonymity. The input is optional — a person who only wanted a preset
// submits nothing and gets the ordinary "write something" nudge.
export function responseModal(note: Note, opts: { presets: boolean } = { presets: true }): Record<string, unknown> {
  const blocks: any[] = [context(M.responseIntro)]
  if (opts.presets) {
    blocks.push(...presetButtons(note.id))
    blocks.push(divider())
  }
  blocks.push(
    input({
      block_id: 'block_reply_body',
      label: M.responseWriteLabel,
      optional: true,
      element: richTextInput({
        action_id: 'body',
        placeholder: M.responseWritePlaceholder,
        min_lines: 2,
        max_lines: 16,
      }),
    })
  )
  return modal({
    callback_id: 'note_reply_submit',
    title: M.responseModalTitle,
    submit: M.writeSubmit,
    close: M.cancel,
    private_metadata: String(note.id),
    blocks,
  })
}

// Only the person the note was delivered to gets a composer, and only while
// the note is still a sent one. Over the daily cap the presets are hidden and
// only the reviewed composer remains.
export async function openResponseModal(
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
  const spent = await rateCount(env, RESPONSE_PRESET_EVENT, actorId, DAY_MS)
  const presets = spent < RESPONSE_PRESETS_PER_USER_PER_DAY
  await openView(env, actorId, responseModal(note, { presets }), trigger)
  logDebug(env.DB, 'response modal', `note=${noteId} presets=${presets ? 1 : 0}`).catch(() => {})
}

// A preset tap: claim, then send the canned line to the original sender
// without ever naming the replier. The claim runs synchronously so a
// double-click cannot double-send; the Slack send rides ctx.waitUntil.
export async function handleResponsePreset(
  env: Env,
  actorId: string,
  action: { action_id: string; value?: string },
  ctx: ExecutionContext
): Promise<Record<string, unknown>> {
  const noteId = Number(action.value)
  const preset = action.action_id === 'response_thanks' ? 'thanks' : action.action_id === 'response_wish' ? 'wish' : null
  if (!preset || !Number.isFinite(noteId) || noteId <= 0) return {}
  const note = await getNote(env.DB, noteId)
  if (!note || note.recipient_id !== actorId || note.status !== 'sent') return {}

  const actor = await getPerson(env.DB, actorId)
  if (!actor || actor.banned || actor.opted_out) return {}

  const spent = await countRateEvent(env, RESPONSE_PRESET_EVENT, actorId, DAY_MS)
  if (spent > RESPONSE_PRESETS_PER_USER_PER_DAY) {
    ctx.waitUntil(logDebug(env.DB, 'response capped', `user=${actorId} note=${noteId}`).catch(() => {}))
    return { response_action: 'clear' }
  }

  const claimed =
    preset === 'thanks' ? await claimThanks(env.DB, noteId) : await claimWishBack(env.DB, noteId)
  if (!claimed) return { response_action: 'clear' }

  ctx.waitUntil(
    sendPreset(env, note, preset === 'thanks' ? PRESET_THANKS : PRESET_WISH)
      .then(() => logDebug(env.DB, 'response preset', `note=${noteId} kind=${preset} ok=1`))
      .catch((err) => {
        console.error('response preset failed', String(err))
        return logDebug(env.DB, 'response preset failed', `note=${noteId} ${String(err)}`.slice(0, 200))
      })
  )
  ctx.waitUntil(
    writeAudit(env.DB, actorId, `response.${preset}`, String(noteId), null).catch(() => {})
  )
  return { response_action: 'clear' }
}

async function sendPreset(env: Env, note: Note, canned: string): Promise<void> {
  const sender = await getPerson(env.DB, note.sender_id)
  if (sender?.opted_out) return
  const dm = await openDm(env, note.sender_id)
  await postMessage(env, {
    channel: dm,
    text: `${M.responseReceived} ${canned}`,
    blocks: [{ type: 'section', text: { type: 'mrkdwn', text: M.responseReceived } }, { type: 'section', text: { type: 'mrkdwn', text: `*${canned}*` } }],
  })
}

// --- retro-fitting messages already delivered -------------------------------
// Delivery DMs sent before this change carry a per-note "reply anonymously"
// button and message-level "say thanks" / "wish them back" buttons. Swap the
// reply button for the new one, drop the quick-action pair, and keep
// everything else (images, and any future action). Returns null when a
// message has none of the old buttons, so already-modern messages are left
// untouched and the sweep is idempotent.
export function moderniseDeliveryBlocks(blocks: any[]): any[] | null {
  let changed = false
  const out: any[] = []
  for (const block of blocks ?? []) {
    if (block.type === 'actions' && Array.isArray(block.elements)) {
      const elements = block.elements.map((el: any) => {
        if (el.action_id === 'note_reply') {
          changed = true
          return { ...el, action_id: 'note_response', text: { type: 'plain_text', text: M.responseButton, emoji: true } }
        }
        return el
      })
      const kept = elements.filter((el: any) => el.action_id !== 'note_thanks' && el.action_id !== 'note_wish_back')
      if (kept.length !== elements.length) changed = true
      if (kept.length > 0) out.push({ ...block, elements: kept })
      continue
    }
    out.push(block)
  }
  return changed ? out : null
}
