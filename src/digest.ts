// The review channel keeps one pinned digest message. Slack has no message
// that sticks to the bottom, so we delete the previous digest, post a new one
// with the pending count and a link button to the oldest pending card, pin it,
// and store the new ts. Refreshed whenever the queue changes, and bootstrapped
// once by the cron when no digest exists yet (an empty queue never changes).
//
// Refreshes are chained on a module-level promise so two queue changes in the
// same isolate cannot interleave into two pinned digests.

import type { Env } from './config'
import { actions, button, section, type Block } from './blocks'
import { M, fmt } from './messages'
import { listPendingNotes } from './notes'
import { allSettings, clearSettingsCache, setSettings } from './settings'
import { addPin, deleteMessage, postMessage } from './slack'

export function permalink(channel: string, ts: string): string {
  return `https://slack.com/archives/${channel}/p${ts.replace('.', '')}`
}

function digestText(count: number): string {
  if (count === 0) return M.digestZero
  if (count === 1) return M.digestOne
  return fmt(M.digestN, { n: count })
}

async function buildDigest(env: Env): Promise<void> {
  const pending = await listPendingNotes(env.DB)
  const blocks: Block[] = [section(digestText(pending.length))]
  // The oldest one that has a card: a note whose card never posted must not
  // take the button away from everything queued behind it.
  const oldest = pending.find((note) => note.review_ts)
  if (oldest?.review_ts) {
    blocks.push(
      actions(
        button({
          action_id: 'digest_open',
          text: M.digestButton,
          url: permalink(env.REVIEW_CHANNEL_ID, oldest.review_ts),
        })
      )
    )
  }

  // Read past the cache: another isolate may have replaced the digest since
  // this one last looked, and deleting a stale ts leaves two pinned.
  clearSettingsCache()
  const settings = await allSettings(env.DB)
  const oldTs = settings.digest_ts
  const oldChannel = settings.digest_channel

  // Spec order: delete the previous digest, then post and pin the new one.
  if (oldTs && oldChannel) {
    await deleteMessage(env, oldChannel, oldTs).catch(() => {
      // Already gone: nothing to clean up.
    })
  }
  const text = digestText(pending.length)
  let ts: string
  try {
    ts = await postMessage(env, { channel: env.REVIEW_CHANNEL_ID, text, blocks })
  } catch (err) {
    // The old one is already gone: forget it, or ensureDigest would think a
    // digest exists and never rebuild one.
    await setSettings(env.DB, { digest_ts: '', digest_channel: '', digest_pinned: '' }).catch(
      () => {}
    )
    throw err
  }
  // A failed pin (missing pins:write, say) must not abort: the digest is
  // already posted, digest_pinned stays '' and the cron retries the pin.
  const pinned = await addPin(env, env.REVIEW_CHANNEL_ID, ts)
    .then(() => true)
    .catch((err) => {
      console.error('digest pin failed', String(err))
      return false
    })
  await setSettings(env.DB, {
    digest_ts: ts,
    digest_channel: env.REVIEW_CHANNEL_ID,
    digest_pinned: pinned ? '1' : '',
  })
}

let chain: Promise<void> = Promise.resolve()

export function refreshDigest(env: Env): Promise<void> {
  chain = chain.then(() => buildDigest(env)).catch((err) => {
    console.error('digest refresh failed', String(err))
  })
  return chain
}
