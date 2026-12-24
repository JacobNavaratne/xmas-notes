// Slack events: app_home_opened publishes the home tab, message.im gets the
// intro (first contact) or the nudge with a write button.

import type { Env } from './config'
import { M, fmt } from './messages'
import { ensurePerson } from './people'
import { handleImpersonation } from './impersonation'
import { homeBlocks } from './home'
import { introBlocks } from './flow-send'
import { apiGet, openDm, postMessage, publishHome } from './slack'
import { countRateEvent } from './rate'
import { isOwner } from './roles'
import { slackUser } from './users'

// Slack retries an event it could not acknowledge within three seconds; doing
// the work twice would mean two intro DMs. The event id is the guard.
async function firstSighting(env: Env, eventId: string | undefined): Promise<boolean> {
  if (!eventId) return true
  try {
    const res = await env.DB
      .prepare('INSERT INTO events_seen (event_id, at) VALUES (?1, ?2) ON CONFLICT(event_id) DO NOTHING')
      .bind(eventId, new Date().toISOString())
      .run()
    return (res.meta?.changes ?? 0) > 0
  } catch {
    // Diagnostics must not drop an event.
    return true
  }
}

export async function handleEvent(env: Env, payload: any): Promise<void> {
  const event = payload?.event
  if (!event) return
  if (!(await firstSighting(env, payload?.event_id))) return

  if (event.type === 'app_home_opened') {
    const userId: string = event.user
    await publishHome(env, userId, await homeBlocks(env, userId)).catch((err) =>
      console.error('home publish failed', String(err))
    )
    return
  }

  if (event.type === 'message') {
    // Ignore edits, bot messages and anything without a user or channel.
    if (event.subtype || event.bot_id || !event.user || !event.channel) return
    if (String(event.channel).startsWith('D')) {
      // Safety net first: whatever someone DMs the bot — a fresh DM or a reply
      // in an existing bot thread — lands in the review channel, so nothing a
      // person says to the bot is invisible to the humans running the event.
      // The nudge reply then follows as usual.
      await relayDmToReviewChannel(env, event).catch((err) =>
        console.error('dm relay failed', String(err))
      )
      // An identity claim the user id does not back up gets the catboy and
      // nothing else: no nudge, no action, and a strike towards silence.
      const text = String(event.text ?? '').trim()
      const punished =
        text.length > 0 &&
        (await handleImpersonation(env, event.user, event.channel, text).catch((err) => {
          console.error('impersonation check failed', String(err))
          return false
        }))
      if (!punished) {
        await handleIncomingDm(env, event.user, event.channel).catch((err) =>
          console.error('dm reply failed', String(err))
        )
      }
      return
    }
    // A reply under a thread the bot started in the help channel pings the
    // owner: the bot only opens threads about published notes, so a question
    // under one is really a question about the event.
    if (event.channel === env.HELP_CHANNEL_ID && event.thread_ts && event.ts !== event.thread_ts) {
      await pingOwnerAboutThreadReply(env, event).catch((err) =>
        console.error('thread ping failed', String(err))
      )
    }
    return
  }

  if (event.type === 'member_joined_channel') {
    await handleMemberJoined(env, event).catch((err) =>
      console.error('member joined notice failed', String(err))
    )
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

// A very basic "someone joined" line in the review channel. If the bot itself
// added them (the first-note help-channel invite), reply in that note's review
// thread and also broadcast it to the channel instead.
async function handleMemberJoined(env: Env, event: any): Promise<void> {
  const userId = String(event.user ?? '').trim()
  const channel = String(event.channel ?? '').trim()
  if (!userId || !channel) return
  if (channel !== env.HELP_CHANNEL_ID && channel !== env.REVIEW_CHANNEL_ID && channel !== env.DEMO_CHANNEL_ID) {
    return
  }
  // Don't log bots (including our own app user) joining channels.
  try {
    const user = await slackUser(env, userId)
    if (user && (user.is_bot || user.is_app_user || user.deleted)) return
  } catch {
    // Fall through: a users.info hiccup should not hide a human joining.
  }

  let threadTs: string | null = null
  try {
    const since = new Date(Date.now() - 30 * 60_000).toISOString()
    const invite = await env.DB
      .prepare(
        `SELECT id, note_id FROM channel_invites
         WHERE user_id = ?1 AND channel_id = ?2 AND joined_at IS NULL AND invited_at >= ?3
         ORDER BY id DESC LIMIT 1`
      )
      .bind(userId, channel, since)
      .first<{ id: number; note_id: number | null }>()
    if (invite) {
      await env.DB
        .prepare('UPDATE channel_invites SET joined_at = ?2 WHERE id = ?1')
        .bind(invite.id, new Date().toISOString())
        .run()
      if (invite.note_id) {
        for (let attempt = 0; attempt < 4 && !threadTs; attempt++) {
          const note = await env.DB
            .prepare('SELECT review_ts, review_channel FROM notes WHERE id = ?1')
            .bind(invite.note_id)
            .first<{ review_ts: string | null; review_channel: string | null }>()
          const ts = String(note?.review_ts ?? '').trim()
          const channelId = note?.review_channel ?? ''
          if (ts && !ts.startsWith('posting:') && (!channelId || channelId === env.REVIEW_CHANNEL_ID)) {
            threadTs = ts
            break
          }
          await sleep(500)
        }
      }
    }
  } catch (err) {
    console.error('join invite lookup failed', String(err))
  }

  const text = `👋 <@${userId}> joined <#${channel}>`
  if (threadTs) {
    await postMessage(env, {
      channel: env.REVIEW_CHANNEL_ID,
      thread_ts: threadTs,
      reply_broadcast: true,
      text,
    })
  } else {
    await postMessage(env, { channel: env.REVIEW_CHANNEL_ID, text })
  }
}

async function handleIncomingDm(env: Env, userId: string, channel: string): Promise<void> {
  const { created } = await ensurePerson(env.DB, userId)
  const raw = created ? M.intro : M.dmNudge
  const text = fmt(raw, { help_channel: env.HELP_CHANNEL_ID })
  await postMessage(env, { channel, text, blocks: introBlocks(text) })
}

// Copy any human DM to the review channel, thread replies included. The raw
// text goes in as a quote: the review channel already renders sender-written
// text as Slack markdown, and a quote keeps the relay visually apart from the
// bot's own lines. Empty texts are skipped — files-only DMs carry nothing to
// read, and greetings from Slack itself have no text.
async function relayDmToReviewChannel(env: Env, event: any): Promise<void> {
  const userId = String(event.user ?? '')
  const text = String(event.text ?? '').trim()
  const files = Array.isArray(event.files) ? event.files.length : 0
  if (!text && files === 0) return
  const inThread = Boolean(event.thread_ts)
  const header = `📨 <@${userId}> ${inThread ? 'replied in a bot thread' : 'sent the bot a DM'}:`
  const lines: string[] = [header]
  if (text) for (const line of text.split('\n')) lines.push(`> ${line}`)
  if (files > 0) lines.push(`> _(${files} attachment${files === 1 ? '' : 's'} — visible only to the bot in DMs)_`)
  await postMessage(env, { channel: env.REVIEW_CHANNEL_ID, text: lines.join('\n') })
}

// The bot's own user id, from auth.test, cached per isolate. Slack does not
// put parent_user_id on every message event, and some payloads carry it while
// others only carry the parent message's bot_id, so both roads lead here.
let botUserIdCache: string | null = null
async function botUserId(env: Env): Promise<string | null> {
  if (botUserIdCache) return botUserIdCache
  try {
    const res = await apiGet(env, 'auth.test')
    if (res?.ok && res.user_id) botUserIdCache = String(res.user_id)
  } catch {
    // An unreachable Slack just means no ping this time.
  }
  return botUserIdCache
}

// One ping per person per thread per ten minutes: a back-and-forth under a
// note must not turn into a DM storm for the owner.
const THREAD_PING_WINDOW_MS = 10 * 60_000

async function pingOwnerAboutThreadReply(env: Env, event: any): Promise<void> {
  if (!env.OWNER_ID || isOwner(env, event.user)) return
  const parentId = event.parent_user_id ? String(event.parent_user_id) : null
  let botCreated = false
  if (parentId) {
    botCreated = parentId === (await botUserId(env))
  } else {
    // No parent_user_id: read the thread root once and trust its bot marker.
    try {
      const res = await apiGet(env, 'conversations.history', {
        channel: event.channel,
        latest: event.thread_ts,
        limit: 1,
        inclusive: true,
      })
      const parent = res?.messages?.[0]
      botCreated = Boolean(parent && (parent.bot_id || parent.user === (await botUserId(env))))
    } catch {
      return
    }
  }
  if (!botCreated) return
  const seen = await countRateEvent(
    env,
    'thread_ping',
    `${event.user}:${event.thread_ts}`,
    THREAD_PING_WINDOW_MS
  )
  if (seen > 1) return
  const link = `https://slack.com/archives/${event.channel}/p${String(event.ts).replace('.', '')}?thread_ts=${event.thread_ts}`
  const dm = await openDm(env, env.OWNER_ID)
  await postMessage(env, {
    channel: dm,
    text: fmt(M.threadReplyPing, {
      user: event.user,
      link,
      text: String(event.text ?? '').trim().slice(0, 300),
    }),
  })
}
