// Slack events: app_home_opened publishes the home tab, message.im gets the
// intro (first contact) or the nudge with a write button.

import type { Env } from './config'
import { M, fmt } from './messages'
import { ensurePerson } from './people'
import { homeBlocks } from './home'
import { introBlocks } from './flow-send'
import { postMessage, publishHome } from './slack'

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
    // Ignore edits, bot messages and anything that is not a plain DM.
    if (event.subtype || event.bot_id || !event.user || !event.channel) return
    if (!String(event.channel).startsWith('D')) return
    await handleIncomingDm(env, event.user, event.channel).catch((err) =>
      console.error('dm reply failed', String(err))
    )
  }
}

async function handleIncomingDm(env: Env, userId: string, channel: string): Promise<void> {
  const { created } = await ensurePerson(env.DB, userId)
  const raw = created ? M.intro : M.dmNudge
  const text = fmt(raw, { help_channel: env.HELP_CHANNEL_ID })
  await postMessage(env, { channel, text, blocks: introBlocks(text) })
}
