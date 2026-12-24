// Flow: anonymous feedback. Not a note to a person — free text that goes to
// the organisers in the review channel, with no sender identity stored
// anywhere: not in the feedback row, not in the audit log, not in the debug
// log, and never in a Slack payload anyone else sees. The per-person daily
// cap keys a hash that rotates at midnight (see feedbackRateKey), so even the
// rate table cannot be read as "who spoke up, how often".
//
// It passes the same AI abuse review as a note. AI-rejected feedback is
// stored with its verdict but posted to no human; the sender alone learns
// their copy did not pass moderation. The submissions window does not gate
// feedback: it is not a note, and the organisers read it whenever it lands.

import type { Env } from './config'
import { nowIso } from './config'
import { context, header, input, modal, richTextInput, section, type Block } from './blocks'
import { logDebug } from './debug'
import { escapeBody } from './escape'
import { M, fmt } from './messages'
import { richTextInputValue } from './richtext'
import { ensurePerson } from './people'
import { openDm, openView, postMessage } from './slack'
import { writeAudit } from './audit'
import { reviewBody, type AiVerdict } from './ai'
import { BODY_MAX } from './flow-send'
import {
  countRateEvent,
  DAY_MS,
  FEEDBACK_EVENT,
  FEEDBACK_PER_USER_PER_DAY,
  feedbackRateKey,
} from './rate'

export function feedbackModal(): Record<string, unknown> {
  return modal({
    callback_id: 'feedback_submit',
    title: M.feedbackModalTitle,
    submit: M.writeSubmit,
    close: M.cancel,
    blocks: [
      context(M.feedbackIntro),
      input({
        block_id: 'block_feedback_body',
        label: M.feedbackLabel,
        element: richTextInput({
          action_id: 'body',
          placeholder: M.feedbackPlaceholder,
          min_lines: 4,
          max_lines: 16,
        }),
      }),
    ],
  })
}

export async function openFeedback(env: Env, actorId: string, trigger: string): Promise<void> {
  await openView(env, actorId, feedbackModal(), trigger)
}

// Validation runs synchronously so Slack gets response_action errors; every
// Slack call on the success path runs in ctx.waitUntil.
export async function submitFeedback(
  env: Env,
  payload: any,
  ctx: ExecutionContext
): Promise<
  | { response_action: 'errors'; errors: Record<string, string> }
  | Record<string, never>
> {
  const userId: string = payload.user.id
  const values = payload.view.state.values ?? {}
  const body = richTextInputValue(values.block_feedback_body?.body).trim()

  const errors: Record<string, string> = {}
  if (body.length === 0) errors.block_feedback_body = M.feedbackErrEmpty
  else if (body.length > BODY_MAX)
    errors.block_feedback_body = fmt(M.feedbackErrTooLong, { max: BODY_MAX })

  const { person } = await ensurePerson(env.DB, userId)
  if (!errors.block_feedback_body) {
    if (person.banned) errors.block_feedback_body = M.errSenderBanned
    else if (person.opted_out) errors.block_feedback_body = M.errSenderOptedOut
  }

  // The cap counts the attempt, before anything downstream can fail: a flood
  // of AI-rejected copies would still be a flood.
  if (!errors.block_feedback_body) {
    const key = await feedbackRateKey(env, userId)
    const n = await countRateEvent(env, FEEDBACK_EVENT, key, DAY_MS)
    if (n > FEEDBACK_PER_USER_PER_DAY) {
      errors.block_feedback_body = fmt(M.feedbackErrRate, { cap: FEEDBACK_PER_USER_PER_DAY })
    }
  }

  if (Object.keys(errors).length > 0) {
    ctx.waitUntil(
      logDebug(env.DB, 'submit feedback', `errs=${Object.keys(errors).join(',')}`).catch(() => {})
    )
    return { response_action: 'errors', errors }
  }

  let id: number
  try {
    const res = await env.DB
      .prepare('INSERT INTO feedback (body, status, created_at) VALUES (?1, ?2, ?3)')
      .bind(body, 'pending', nowIso())
      .run()
    id = Number(res.meta.last_row_id)
  } catch (err) {
    console.error('insert feedback failed', String(err))
    await logDebug(env.DB, 'insert feedback failed', String(err)).catch(() => {})
    return { response_action: 'errors', errors: { block_feedback_body: M.errDbBusy } }
  }

  // From here on nothing that persists may carry the user id. It travels only
  // through this one in-memory call, so the sender can be thanked (or told
  // their copy was rejected) — that DM is to the one person who already knows
  // what they wrote.
  ctx.waitUntil(
    handleFeedback(env, id, body, userId)
      .then(() => logDebug(env.DB, 'submit feedback', `feedback=${id} ok=1 body=${body.length}`))
      .catch((err) => {
        console.error('feedback handling failed', String(err))
        return logDebug(env.DB, 'feedback handling failed', `feedback=${id} ${String(err).slice(0, 200)}`)
      })
  )
  return {}
}

async function handleFeedback(env: Env, id: number, body: string, userId: string): Promise<void> {
  const verdict = await reviewBody(env, body)
  const rejected = verdict?.decision === 'rejected'
  if (verdict) {
    await env.DB
      .prepare(
        'UPDATE feedback SET ai_score = ?1, ai_note = ?2, ai_decision = ?3, ai_model = ?4, status = ?5, review_ts = ?6 WHERE id = ?7'
      )
      .bind(
        verdict.score,
        verdict.note,
        verdict.decision,
        verdict.model,
        rejected ? 'rejected' : 'posted',
        nowIso(),
        id
      )
      .run()
  } else {
    // No AI (disabled, no key, or it failed): the card goes to the review
    // channel and a human decides, exactly like a note that missed its
    // first pass.
    await env.DB
      .prepare('UPDATE feedback SET status = ?1, review_ts = ?2 WHERE id = ?3')
      .bind('posted', nowIso(), id)
      .run()
  }

  if (rejected) {
    await writeAudit(env.DB, '', 'feedback_rejected', null, `feedback=${id}`)
    try {
      const dm = await openDm(env, userId)
      await postMessage(env, { channel: dm, text: M.feedbackRejected })
    } catch (err) {
      console.error('feedback reject dm failed', String(err))
    }
    return
  }

  const blocks: Block[] = [header(M.feedbackCardHeader)]
  blocks.push(section(escapeBody(body)))
  blocks.push(
    context(
      verdict
        ? fmt(M.feedbackCardVerdict, {
            decision: verdict.decision,
            score: verdict.score,
            note: verdict.note,
          })
        : M.feedbackCardNoAi
    )
  )
  try {
    await postMessage(env, { channel: env.REVIEW_CHANNEL_ID, blocks })
  } catch (err) {
    console.error('feedback card failed', String(err))
  }
  await writeAudit(env.DB, '', 'feedback_received', null, `feedback=${id} chars=${body.length}`)

  try {
    const dm = await openDm(env, userId)
    await postMessage(env, { channel: dm, text: M.feedbackThanks })
  } catch (err) {
    console.error('feedback thanks dm failed', String(err))
  }
}
