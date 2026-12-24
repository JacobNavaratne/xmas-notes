// Admin channel ping: one announcement from the bot to the public channel
// (#xmas-notes), with a configurable @ping format. Shared by the App Home
// admin panel and the web dashboard, so both surfaces post exactly the same
// way and save the same settings.

import type { Env } from './config'
import { input, modal, plainTextInput, richTextInput, staticSelect, type Block } from './blocks'
import { M, fmt } from './messages'
import { escapeNames } from './escape'
import { ensurePerson } from './people'
import { isAdmin } from './roles'
import { allSettings, setSettings } from './settings'
import { apiGet, postMessage } from './slack'
import { writeAudit } from './audit'
import { richTextInputValue } from './richtext'
import { displayName, slackUser } from './users'

export type PingMention = '' | 'channel' | 'here'
export type PingStyle = 'inline' | 'separate'

export interface PingOptions {
  message: string
  mention: PingMention
  style: PingStyle
  threadEmoji: boolean
  // Optional web address to the message or thread this ping is about.
  link?: string
}

// Slack's plain text posts read fine far past this, but a cap keeps a ping
// from turning into a wall: the same ceiling notes carry.
export const PING_MAX_LENGTH = 2000

// Broadcast tokens (`<!channel>`, `<!here>`) do not work from apps in this
// workspace: Slack stores them as literal text and notifies nobody (verified
// against the live workspace in December 2026). A ping that should reach
// people is built from individual `<@user>` mentions of every channel
// member instead, which Slack delivers as real notifications.
//
// Members are read a page at a time; ten pages covers a 2000-member channel,
// far past anything this app will see.
const MEMBER_PAGES = 10
const MEMBERS_PER_PAGE = 200

// auth.test's user id, remembered for the life of the isolate: the bot has
// no reason to mention itself.
let selfUserIdCache: string | null | undefined

async function selfUserId(env: Env): Promise<string | null> {
  if (selfUserIdCache !== undefined) return selfUserIdCache
  try {
    const data = await apiGet(env, 'auth.test', {})
    selfUserIdCache = (data.user_id as string | undefined) ?? null
  } catch {
    selfUserIdCache = null
  }
  return selfUserIdCache
}

// Every member of the help channel, newest membership order, bot excluded.
export async function helpChannelMembers(env: Env): Promise<string[]> {
  const members: string[] = []
  let cursor: string | undefined
  for (let page = 0; page < MEMBER_PAGES; page++) {
    const data = await apiGet(env, 'conversations.members', {
      channel: env.HELP_CHANNEL_ID,
      limit: MEMBERS_PER_PAGE,
      cursor,
    })
    for (const id of (data.members as string[] | undefined) ?? []) members.push(id)
    cursor = data.response_metadata?.next_cursor
    if (!cursor) break
  }
  const self = await selfUserId(env)
  return self ? members.filter((id) => id !== self) : members
}

// The text to post for the chosen mention: one line of individual mentions,
// or nothing when there is no mention, the lookup failed, or the channel
// came back empty. A failed lookup must never block the ping.
async function resolveMentionLine(env: Env, mention: PingMention): Promise<string> {
  if (!mention) return ''
  try {
    const members = await helpChannelMembers(env)
    return members.map((id) => `<@${id}>`).join(' ')
  } catch (err) {
    console.error('ping mention lookup failed', String(err))
    return ''
  }
}

// The messages to post, in order. Inline puts the @ping at the end of the
// message text; separate posts it as its own message right after. The
// :thread: emoji, when on, comes last so the announcement visibly ends
// before thread replies start.
//
// The attribution, when given, is a small italic line directly under the
// message body (pings sign themselves with the sending admin's name). The
// message text is Slack mrkdwn and is passed through untouched — *bold*,
// _italic_ and <https://…|link> all render.
//
// The mention line is the resolved individual-mention text from
// resolveMentionLine; empty means the ping goes out without one. An optional
// link to the message this ping is about renders as its own line just under
// the body.
export function composePing(options: PingOptions, attribution?: string, mentionLine = ''): string[] {
  const linkLine = options.link ? `<${options.link}|${M.pingLinkText}>` : ''
  const parts = [options.message, linkLine, attribution ? `_${attribution}_` : ''].filter(Boolean)
  const body = parts.join('\n\n')
  const texts: string[] = []
  if (mentionLine && options.style === 'inline') {
    texts.push(`${body}\n\n${mentionLine}`)
  } else {
    texts.push(body)
  }
  if (mentionLine && options.style === 'separate') texts.push(mentionLine)
  if (options.threadEmoji) texts.push(':thread:')
  return texts
}

// The italic "sent from … by @name" credit. Both surfaces sign their pings
// so the channel can tell who sent what; a failed or empty name lookup drops
// the credit rather than blocking the ping.
export async function pingAttributionFor(
  env: Env,
  userId: string,
  template: string
): Promise<string | undefined> {
  try {
    const user = await slackUser(env, userId)
    const name = user ? displayName(user, userId) : ''
    if (name && !name.startsWith('<@')) return fmt(template, { name: escapeNames(name) })
  } catch {
    // Name lookup failed: the ping still sends, just unsigned.
  }
  return undefined
}

export type ParsedPing = { options: PingOptions } | { error: string }

// Accepts the raw field values from either surface (modal state or the
// dashboard's JSON body) and validates them in one place.
export function parsePing(raw: {
  message: unknown
  mention: unknown
  style: unknown
  threadEmoji: unknown
  link?: unknown
}): ParsedPing {
  const message = String(raw.message ?? '').trim()
  if (!message) return { error: M.pingErrEmpty }
  if (message.length > PING_MAX_LENGTH) {
    return { error: fmt(M.pingErrTooLong, { max: PING_MAX_LENGTH }) }
  }
  // 'none' is the App Home select's no-@ping choice; the dashboard's select
  // uses an empty value for the same choice. Missing values keep the
  // previous default of @channel.
  const mention = raw.mention === 'none' ? '' : String(raw.mention ?? 'channel')
  if (!['', 'channel', 'here'].includes(mention)) return { error: M.pingErrMention }
  const style = String(raw.style ?? 'inline')
  if (!['inline', 'separate'].includes(style)) return { error: M.pingErrStyle }
  const threadEmoji =
    raw.threadEmoji === true || raw.threadEmoji === '1' || raw.threadEmoji === 'on'
  const link = String(raw.link ?? '').trim()
  if (link && (!/^https?:\/\/\S+$/.test(link) || link.length > 500)) {
    return { error: M.pingErrLink }
  }
  return {
    options: {
      message,
      mention: mention as PingMention,
      style: style as PingStyle,
      threadEmoji,
      ...(link ? { link } : {}),
    },
  }
}

// Posts the ping to the public channel and records the chosen format as the
// new defaults, so the next ping (and the settings forms) start from it.
// When a mention was asked for but the member lookup failed, the ping still
// goes out (without one) and the audit line says so.
export async function sendAdminPing(
  env: Env,
  actorId: string,
  options: PingOptions,
  attribution?: string
) {
  const channel = env.HELP_CHANNEL_ID
  const mentionLine = await resolveMentionLine(env, options.mention)
  const texts = composePing(options, attribution, mentionLine)
  for (const text of texts) {
    await postMessage(env, { channel, text })
  }
  await setSettings(env.DB, {
    ping_mention: options.mention,
    ping_style: options.style,
    ping_thread_emoji: options.threadEmoji ? '1' : '0',
  })
  const count = texts.length === 1 ? 'one message' : `${texts.length} messages`
  const mentionMissed = options.mention && !mentionLine ? ', mention lookup failed' : ''
  await writeAudit(env.DB, actorId, 'ping', channel, `${count}${mentionMissed}`)
  return { channel, messages: texts }
}

// The saved ping format, for prefilling both forms.
export async function pingDefaults(env: Env): Promise<PingOptions> {
  const s = await allSettings(env.DB)
  const mention = ['channel', 'here'].includes(s.ping_mention ?? '')
    ? (s.ping_mention as PingMention)
    : 'channel'
  const style = s.ping_style === 'separate' ? 'separate' : 'inline'
  return {
    message: '',
    mention,
    style,
    threadEmoji: s.ping_thread_emoji === '1',
  }
}

// The App Home admin panel's ping form: the message in the same rich
// composer notes use, an optional link to the message the ping is about,
// then the three format choices, prefilled from the saved settings.
export async function adminPingModal(env: Env): Promise<Record<string, unknown>> {
  const d = await pingDefaults(env)
  return modal({
    callback_id: 'admin_ping',
    title: M.pingModalTitle,
    submit: M.pingSend,
    close: M.cancel,
    blocks: [
      input({
        block_id: 'block_ping_message',
        label: M.pingMessageLabel,
        hint: M.pingIntro,
        element: richTextInput({
          action_id: 'message',
          placeholder: M.pingMessagePlaceholder,
          min_lines: 3,
          max_lines: 12,
        }),
      }),
      input({
        block_id: 'block_ping_link',
        label: M.pingLinkLabel,
        hint: M.pingLinkHint,
        optional: true,
        element: plainTextInput({ action_id: 'link', max_length: 500 }),
      }),
      input({
        block_id: 'block_ping_mention',
        label: M.pingMentionLabel,
        hint: M.pingMentionHint,
        element: selectBlock('mention', [
          { text: M.pingMentionNone, value: 'none' },
          { text: M.pingMentionChannel, value: 'channel' },
          { text: M.pingMentionHere, value: 'here' },
        ], d.mention),
      }),
      input({
        block_id: 'block_ping_style',
        label: M.pingStyleLabel,
        element: selectBlock('style', [
          { text: M.pingStyleInline, value: 'inline' },
          { text: M.pingStyleSeparate, value: 'separate' },
        ], d.style),
      }),
      input({
        block_id: 'block_ping_emoji',
        label: M.pingEmojiLabel,
        element: selectBlock('emoji', [
          { text: M.pingEmojiOff, value: '0' },
          { text: M.pingEmojiOn, value: '1' },
        ], d.threadEmoji ? '1' : '0'),
      }),
    ],
  })
}

function selectBlock(
  actionId: string,
  options: { text: string; value: string }[],
  initial: string
): Block {
  return staticSelect({ action_id: actionId, options, initial })
}

// A view submission from the App Home modal. Posts synchronously so a Slack
// failure comes back as an inline error instead of a silent nothing.
export async function submitAdminPing(
  env: Env,
  payload: any
): Promise<{ response_action: 'errors'; errors: Record<string, string> } | Record<string, never>> {
  // View submissions bypass the action-id guard, so admins only, again here.
  const { person } = await ensurePerson(env.DB, payload.user.id)
  if (!isAdmin(env, person)) return {}
  const values = payload.view?.state?.values ?? {}
  const pick = (block: string, action: string) => values[block]?.[action]
  const parsed = parsePing({
    // The rich composer's value is a rich text object; richTextInputValue
    // reads it as mrkdwn (and still accepts a plain string).
    message: richTextInputValue(pick('block_ping_message', 'message')),
    link: pick('block_ping_link', 'link')?.value,
    mention: pick('block_ping_mention', 'mention')?.selected_option?.value,
    style: pick('block_ping_style', 'style')?.selected_option?.value,
    threadEmoji: pick('block_ping_emoji', 'emoji')?.selected_option?.value === '1',
  })
  if ('error' in parsed) {
    return { response_action: 'errors', errors: { block_ping_message: parsed.error } }
  }
  try {
    // App Home pings sign themselves too, so the channel can always tell
    // who sent a ping and from where.
    const attribution = await pingAttributionFor(env, payload.user.id, M.pingAttributionAppHome)
    await sendAdminPing(env, payload.user.id, parsed.options, attribution)
  } catch (err) {
    console.error('admin ping failed', String(err))
    return { response_action: 'errors', errors: { block_ping_message: M.errActionFailed } }
  }
  return {}
}
