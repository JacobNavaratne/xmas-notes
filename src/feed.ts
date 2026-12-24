// The help-channel feed. One line per approved note that says only "someone
// got a note", edited to reveal the pair once the note has actually been
// delivered, and deleted if it never makes it (withdrawal, or the recipient
// opting out). Notes that are rejected never post at all.

import type { Env } from './config'
import { M, fmt } from './messages'
import { setFeedTs, type Note } from './notes'
import { deleteMessage, postMessage, updateMessage } from './slack'

function guard(note: Note): boolean {
  return note.feed_ts !== null && note.feed_ts !== undefined
}

export async function postFeedNote(env: Env, note: Note): Promise<void> {
  if (!env.HELP_CHANNEL_ID) return
  // Bulk sends post nothing here: one approval is dozens of notes, and each
  // line pinged the sender once (and flooded the channel). Delivery day has
  // nothing to reveal for them either — recipients get their note directly.
  if (note.bulk_group != null) return
  // A reply's recipient is the anonymous author of the original note. A
  // public reveal naming them would tell the replier who sent the note they
  // answered, so replies stay out of the public feed entirely.
  if (note.reply_to) return
  try {
    // No names, no sender... unless it is not anonymous: then the sender is
    // named and the wording is picked from a few interchangeable variants,
    // each of them still recipient-free. The reveal on christmas morning
    // replaces the whole line, so any variant survives it.
    const variants = [M.feedSent, M.feedSent2, M.feedSent3]
    const line = variants[Math.floor(Math.random() * variants.length)] ?? M.feedSent
    const text = note.anonymous ? M.feedAnonSent : fmt(line, { sender: note.sender_id })
    const ts = await postMessage(env, { channel: env.HELP_CHANNEL_ID, text })
    if (ts) await setFeedTs(env.DB, note.id, ts)
  } catch (err) {
    console.error('feed post failed', String(err))
  }
}

// Spacing for bursts. Slack throttles a channel to roughly one message a
// second, and one approved bulk group can want a dozen feed lines at once,
// which is also about the speed a human reading along can absorb. The queue
// posts one line at a time and waits between them, but only when a line
// really went out recently: a single approval posts instantly.
export const FEED_GAP_MS = 1500
let feedTail: Promise<void> = Promise.resolve()
// Monotonic, on purpose: the wall clock can be frozen or rewound (Slack event
// replays, test suites calling setSystemTime), and a rewound clock would make
// the wait below balloon. performance.now() exists in Workers and bun alike.
let lastFeedPostAt = -Infinity

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// The gap only exists when production configures it: an unset FEED_GAP_MS
// posts every queued line immediately, which is what tests want and what a
// misconfigured deployment would silently fall back to. Production
// entrypoints (orchard/env.ts, wrangler.toml [vars]) always set it.
function feedGapMs(env: Env): number {
  const configured = Number(env.FEED_GAP_MS)
  return Number.isFinite(configured) && configured > 0 ? configured : 0
}

export function queueFeedNote(env: Env, note: Note): Promise<void> {
  // Nothing is posted for bulk notes, so they take no turn in the queue.
  if (note.bulk_group != null) return Promise.resolve()
  const gap = feedGapMs(env)
  const run = feedTail.then(async () => {
    const wait = gap - (performance.now() - lastFeedPostAt)
    if (wait > 0) await sleep(wait)
    await postFeedNote(env, note)
    lastFeedPostAt = performance.now()
  })
  feedTail = run.catch(() => {})
  return run
}

// Delivery day: the line now names both ends.
// True when there is nothing left to do: revealed, or the line is gone for
// good (deleted by hand). False only for a failure worth retrying.
export async function revealFeedNote(env: Env, note: Note): Promise<boolean> {
  if (!env.HELP_CHANNEL_ID || !guard(note) || note.reply_to) return true
  try {
    const text = note.anonymous
      ? fmt(M.feedAnonRevealed, { recipient: note.recipient_id })
      : fmt(M.feedRevealed, { sender: note.sender_id, recipient: note.recipient_id })
    await updateMessage(env, env.HELP_CHANNEL_ID, note.feed_ts as string, { text })
    return true
  } catch (err) {
    console.error('feed reveal failed', String(err))
    const code = (err as { slackError?: string }).slackError ?? ''
    return ['message_not_found', 'cant_update_message', 'channel_not_found', 'is_archived'].includes(code)
  }
}

// The note never arrives: take the line away rather than leave a stray claim.
export async function dropFeedNote(env: Env, note: Note): Promise<void> {
  if (!env.HELP_CHANNEL_ID || !guard(note)) return
  try {
    await deleteMessage(env, env.HELP_CHANNEL_ID, note.feed_ts as string)
    await setFeedTs(env.DB, note.id, null)
  } catch (err) {
    console.error('feed delete failed', String(err))
  }
}
