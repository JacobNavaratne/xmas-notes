// Flow: "send a response" — the one button under every delivered note. The
// modal offers two canned, instant presets (wish em back, thanks) and an
// optional free-text composer that rides the ordinary reply review pipeline.
// Presets need no review: they are fixed safe strings. Responses are anonymous
// unless the original note was named and the replier explicitly chose to sign
// openly; each note accepts each preset exactly once. Responses are exempt
// from every quota — the per-note claims are a dedupe, not a limit.

import type { Env } from './config'
import { logDebug } from './debug'
import { actions, button, context, divider, input, modal, radio, richTextInput, section, type Block } from './blocks'
import { M, fmt } from './messages'
import { getNote, claimThanks, claimWishBack, type Note } from './notes'
import { getPerson } from './people'
import { writeAudit } from './audit'
import { openDm, openView, postMessage, updateView } from './slack'
import { seasonFor, wishBackAllowed, type Season } from './season'

export const PRESET_THANKS = M.responseThanksText
export const PRESET_WISH = M.responseWishText
export const PRESET_NEW_YEAR_WISH = M.responseNewYearWishText

// Thanks is always available. Wish back depends on the note's season:
// Christmas notes until New Year notes start, New Year notes through January.
function presetButtons(note: Pick<Note, 'id' | 'new_year'>, season: Season): Block[] {
  const buttons = [
    button({ action_id: 'response_thanks', text: M.responseThanksButton, value: String(note.id) }),
  ]
  if (wishBackAllowed(note, season)) {
    buttons.push(button({ action_id: 'response_wish', text: M.responseWishButton, value: String(note.id) }))
  }
  return [actions(...buttons)]
}

// The modal reuses the reply composer's callback and block ids, so a written
// response goes through submitReply unchanged: same caps, same review. The
// input is optional — a person who only wanted a preset submits nothing and
// gets the ordinary "write something" nudge.
// How a response is signed. Anonymous notes can only be answered anonymously
// (the recipient never knew who sent it, so there is nothing to reveal), so
// that modal never asks. On a named note the recipient knows the sender, and
// the choice is real: sign anonymously, or sign openly so the original sender
// sees who wrote back. `mode` arrives from the modal's radio (absent on
// anonymous-note modals and older clients) and always falls back to anon.
export type ResponseMode = 'anon' | 'open'

export function responseModeFromView(view: any): ResponseMode {
  const picked = String(
    view?.state?.values?.block_response_mode?.mode?.selected_option?.value ?? ''
  )
  return picked === 'open' ? 'open' : 'anon'
}

// A block_actions response cannot carry response_action for modals; Slack only
// honours views.update there. Update the open modal through the API when the
// caller has a view id (always true for a real click), and keep returning the
// synchronous response_action shape for direct/test callers without one.
function updateModal(
  env: Env,
  ctx: ExecutionContext,
  viewId: string | undefined,
  view: Record<string, unknown>,
  syncFallback: Record<string, unknown>
): Record<string, unknown> {
  if (!viewId) return syncFallback
  ctx.waitUntil(
    updateView(env, viewId, view).catch((err) => {
      console.error('response modal update failed', String(err))
      return logDebug(env.DB, 'response modal update failed', String(err)).catch(() => {})
    })
  )
  return {}
}

function responseSentView(): Record<string, unknown> {
  return modal({
    callback_id: 'response_sent',
    title: M.responseModalTitle,
    close: M.close,
    blocks: [section(M.responseSentNotice)],
  })
}

// Once the season is over (see season.ts) the composer is gone: a written
// response is a note, and nobody can send those. The quick thanks stays.
export function responseModal(
  note: Note,
  opts: { presets: boolean; notice?: string; season?: Season } = { presets: true }
): Record<string, unknown> {
  const season = opts.season ?? 'christmas'
  const named = note.anonymous !== 1
  const intro =
    season === 'over'
      ? wishBackAllowed(note, season)
        ? M.responseIntroOverWish
        : M.responseIntroOver
      : named
        ? M.responseIntroNamed
        : M.responseIntro
  const blocks: any[] = [context(intro)]
  // A one-line reason the modal looks the way it does right now: the quick
  // responses are spent, the note closed, or one already went out.
  if (opts.notice) blocks.push(context(opts.notice))
  if (named) {
    blocks.push(
      input({
        block_id: 'block_response_mode',
        label: M.responseModeLabel,
        element: radio({
          action_id: 'mode',
          options: [
            { text: M.responseModeAnon, value: 'anon' },
            { text: M.responseModeOpen, value: 'open' },
          ],
          initial: 'anon',
        }),
      })
    )
  }
  if (opts.presets) blocks.push(...presetButtons(note, season))
  if (season === 'over') {
    // Slack only takes an input (the signing choice on a named note) in a
    // modal that can be submitted, so that one gets a submit that just closes.
    return modal({
      callback_id: 'response_sent',
      title: M.responseModalTitle,
      ...(named ? { submit: M.close, close: M.cancel } : { close: M.close }),
      private_metadata: String(note.id),
      blocks,
    })
  }
  if (opts.presets) blocks.push(divider())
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
  // Responses are exempt from every quota, so the presets never hide.
  const season = await seasonFor(env, actorId)
  await openView(env, actorId, responseModal(note, { presets: true, season }), trigger)
  logDebug(env.DB, 'response modal', `note=${noteId} presets=1`).catch(() => {})
}

// A preset tap: claim, then send the canned line to the original sender —
// anonymously, or with the replier's name when the modal's radio said open.
// The claim runs synchronously so a double-click cannot double-send; the
// Slack send rides ctx.waitUntil.
export async function handleResponsePreset(
  env: Env,
  actorId: string,
  action: { action_id: string; value?: string },
  ctx: ExecutionContext,
  mode: ResponseMode = 'anon',
  viewId?: string
): Promise<Record<string, unknown>> {
  const noteId = Number(action.value)
  const preset = action.action_id === 'response_thanks' ? 'thanks' : action.action_id === 'response_wish' ? 'wish' : null
  if (!preset || !Number.isFinite(noteId) || noteId <= 0) return {}
  const note = await getNote(env.DB, noteId)
  if (!note || note.recipient_id !== actorId) return {}
  const season = await seasonFor(env, actorId)
  // A wish tapped in a modal left open after that note's wish window closed:
  // thanks is what is left.
  if (note.status !== 'sent' || (preset === 'wish' && !wishBackAllowed(note, season))) {
    // The modal's buttons otherwise sit there doing nothing forever.
    const view = responseModal(note, {
      presets: note.status === 'sent',
      notice: M.responseClosedNotice,
      season,
    })
    return updateModal(env, ctx, viewId, view, { response_action: 'update', view })
  }
  // Open signing is only ever offered on named notes; a hand-crafted payload
  // cannot switch it on for an anonymous one.
  const signed: ResponseMode = note.anonymous === 1 ? 'anon' : mode

  const actor = await getPerson(env.DB, actorId)
  if (!actor || actor.banned || actor.opted_out) return {}

  const claimed =
    preset === 'thanks' ? await claimThanks(env.DB, noteId) : await claimWishBack(env.DB, noteId)
  if (!claimed) {
    const view = responseModal(note, { presets: true, notice: M.responseAlreadyNotice, season })
    return updateModal(env, ctx, viewId, view, { response_action: 'update', view })
  }

  const canned =
    preset === 'thanks'
      ? PRESET_THANKS
      : note.new_year
        ? PRESET_NEW_YEAR_WISH
        : PRESET_WISH
  ctx.waitUntil(
    sendPreset(env, note, canned, actorId, signed)
      .then(() => logDebug(env.DB, 'response preset', `note=${noteId} kind=${preset} ok=1`))
      .catch((err) => {
        console.error('response preset failed', String(err))
        return logDebug(env.DB, 'response preset failed', `note=${noteId} ${String(err)}`.slice(0, 200))
      })
  )
  ctx.waitUntil(
    writeAudit(env.DB, actorId, `response.${preset}`, String(noteId), null).catch(() => {})
  )
  return updateModal(env, ctx, viewId, responseSentView(), { response_action: 'clear' })
}

async function sendPreset(
  env: Env,
  note: Note,
  canned: string,
  replierId: string,
  mode: ResponseMode
): Promise<void> {
  const sender = await getPerson(env.DB, note.sender_id)
  if (sender?.opted_out) return
  // An open preset signs itself with the replier's mention; an anonymous one
  // never carries an identity.
  const header =
    mode === 'open'
      ? fmt(M.responseReceivedOpen, { sender: replierId })
      : M.responseReceived
  const dm = await openDm(env, note.sender_id)
  await postMessage(env, {
    channel: dm,
    text: `${header} ${canned}`,
    blocks: [
      { type: 'section', text: { type: 'mrkdwn', text: header } },
      { type: 'section', text: { type: 'mrkdwn', text: `*${canned}*` } },
    ],
  })
}

// --- retro-fitting messages already delivered -------------------------------
// Delivery DMs sent before this change carry a per-note "reply anonymously"
// button on anonymous notes only, plus message-level "say thanks" / "wish
// them back" buttons covering the whole group. Swap the reply button for the
// new one, drop the quick-action pair, and give every note that never had a
// per-note button — named ones — a response button too, taking its id from
// `idsForMissing` in order (the sweep matches those ids to the visible sender
// in each from-line). Keep everything else (images, and any future action).
// Returns null when nothing changed, so already-modern messages are left
// untouched and the sweep is idempotent.
export function moderniseDeliveryBlocks(blocks: any[], idsForMissing: number[] = []): any[] | null {
  const list = blocks ?? []
  let changed = false
  let nextMissing = 0
  const out: any[] = []
  for (let i = 0; i < list.length; i++) {
    const block = list[i]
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
    // A named note's from-line followed by something that is not its response
    // button: the old layout gave named notes no per-note button, so put one
    // in right under the note.
    const isNamedFromLine =
      block.type === 'context' && /from <@U[0-9A-Z]+>/.test(String(block.elements?.[0]?.text ?? ''))
    if (isNamedFromLine) {
      const next = list[i + 1]
      const hasButton =
        next &&
        next.type === 'actions' &&
        (next.elements ?? []).some((el: any) => el.action_id === 'note_response' || el.action_id === 'note_reply')
      if (!hasButton && nextMissing < idsForMissing.length) {
        out.push(block)
        out.push(
          actions(
            button({
              action_id: 'note_response',
              text: M.responseButton,
              value: String(idsForMissing[nextMissing++]),
            })
          )
        )
        changed = true
        continue
      }
    }
    out.push(block)
  }
  return changed ? out : null
}
