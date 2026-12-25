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
import { postMessage } from './slack'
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

// Broadcast tokens (`<!channel>`, `<!here>`) sent as top-level message text
// do not notify from apps in this workspace: Slack stores them as literal
// "@channel" text (verified against the live workspace, December 2026). The
// same token inside an attachment's text field survives as a live mention,
// so pings always post through an attachment. A ping is exactly ONE
// broadcast token in ONE message — never a roster of individual `<@user>`
// mentions, which would light up every member of the channel at once.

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
// The mention is the chosen broadcast token — `<!channel>` or `<!here>` —
// and nothing else. Inline puts it at the end of the message text; separate
// posts it as its own single-line message right after. No individual
// `<@user>` mentions, ever.
export function composePing(options: PingOptions, attribution?: string, mention: PingMention = ''): string[] {
  const mentionLine = mention === 'channel' ? '<!channel>' : mention === 'here' ? '<!here>' : ''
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
export async function sendAdminPing(
  env: Env,
  actorId: string,
  options: PingOptions,
  attribution?: string
) {
  const channel = env.HELP_CHANNEL_ID
  const texts = composePing(options, attribution, options.mention)
  for (const text of texts) {
    // The token only survives as a live mention inside attachment text (see
    // the note above), so every ping message rides in an attachment. Slack
    // needs `text` or `fallback` to render one, so both carry the message.
    await postMessage(env, {
      channel,
      attachments: [{ text, fallback: text }],
    })
  }
  await setSettings(env.DB, {
    ping_mention: options.mention,
    ping_style: options.style,
    ping_thread_emoji: options.threadEmoji ? '1' : '0',
  })
  const count = texts.length === 1 ? 'one message' : `${texts.length} messages`
  await writeAudit(env.DB, actorId, 'ping', channel, count)
  return { channel, messages: texts }
}

// The saved ping format, for prefilling both forms.
export async function pingDefaults(env: Env): Promise<PingOptions> {
  const s = await allSettings(env.DB)
  // The stored default is 'channel', so an empty value can only mean an
  // admin explicitly chose "no @ping" — restore it, or the next ping
  // silently widens back to @channel. 'none' is accepted for safety in case
  // a future writer stores the select's own value.
  const mention =
    s.ping_mention === 'channel' || s.ping_mention === 'here'
      ? (s.ping_mention as PingMention)
      : s.ping_mention === '' || s.ping_mention === 'none'
        ? ''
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
