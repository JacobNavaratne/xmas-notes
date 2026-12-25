// What an admin can change on the goodbye slideshow without a deploy: whether
// it is out at all, the headings and captions, and who is credited as a maker
// and as the host. Two settings hold it: wrapped_released ('1' once an admin
// releases it, off until then) and wrapped_copy (JSON, overrides only, so a
// default that changes later still reaches a deck nobody edited).
//
// The card design credit (Trulle123, CC BY-SA 4.0) is not in here on purpose:
// the licence asks for it, so it cannot be edited away.

import type { Env } from '../src/config'
import { getSetting, isOn, setSettings } from '../src/settings'
import { isSlackId } from './names'

export interface WrappedTextField {
  key: string
  slide: string
  label: string
  max: number
  fallback: string
  // Set in the card's serif face, which has no % & · " + @ # < ~.
  serif?: boolean
}

export const WRAPPED_TEXT_FIELDS = [
  { key: 'signature', slide: 'Every slide', label: 'Signature (cover kicker and every footer)', max: 60, fallback: 'christmas notes · Hack Club · 2026' },
  { key: 'wrapTitle', slide: "That's a wrap", label: 'Title', max: 28, fallback: "That's a wrap!", serif: true },
  { key: 'wrapLede', slide: "That's a wrap", label: 'Line under the title', max: 150, fallback: "every note is out for delivery. thank you for writing them — here's how it went." },
  { key: 'deliveredSub', slide: "That's a wrap", label: 'Under "delivered"', max: 60, fallback: 'at local midnight on 25 December.' },
  { key: 'numbersTitle', slide: 'The numbers', label: 'Title', max: 30, fallback: 'By the numbers', serif: true },
  { key: 'wordsSub', slide: 'The numbers', label: 'Under "words written"', max: 50, fallback: 'give or take a few.' },
  { key: 'thanksSub', slide: 'The numbers', label: 'Under "thank-yous sent back"', max: 50, fallback: 'one tap on the thank-you button.' },
  { key: 'tzSub', slide: 'The numbers', label: 'Under "timezones"', max: 40, fallback: 'midnight, over and over.' },
  { key: 'boardsTitle', slide: 'Leaderboards', label: 'Title', max: 44, fallback: 'The ones who went all in.', serif: true },
  { key: 'sendersLabel', slide: 'Leaderboards', label: 'First board heading', max: 24, fallback: 'top senders', serif: true },
  { key: 'recipientsLabel', slide: 'Leaderboards', label: 'Second board heading', max: 24, fallback: 'top recipients', serif: true },
  { key: 'waitSub', slide: 'Leaderboards', label: 'Under "average wait"', max: 40, fallback: 'from sent to checked.' },
  { key: 'aiSub', slide: 'Leaderboards', label: 'Under "first-pass checks"', max: 40, fallback: 'by Hack Club AI.' },
  { key: 'seasonTitle', slide: 'The extra slides', label: 'Title of "the season"', max: 40, fallback: 'A whole lot of christmas.', serif: true },
  { key: 'wordsTitle', slide: 'The extra slides', label: 'Title of "the words"', max: 30, fallback: 'How they were written.', serif: true },
  { key: 'kindnessTitle', slide: 'The extra slides', label: 'Title of "the love"', max: 40, fallback: 'What came back.', serif: true },
  { key: 'toptenTitle', slide: 'The extra slides', label: 'Title of the top ten boards', max: 44, fallback: 'The top ten.', serif: true },
  { key: 'creditsTitle', slide: 'Credits', label: 'Title', max: 32, fallback: 'Thank you, and goodbye!', serif: true },
  { key: 'creditsLede', slide: 'Credits', label: 'Line under the title', max: 110, fallback: 'christmas notes was made, checked and kept running by these people.' },
  { key: 'makersLabel', slide: 'Credits', label: 'Heading above the makers', max: 24, fallback: 'made by', serif: true },
  { key: 'hostLabel', slide: 'Credits', label: 'Heading above the host', max: 24, fallback: 'hosted on Orchard by', serif: true },
  { key: 'wallLabel', slide: 'Credits', label: 'Heading above the reviewers', max: 24, fallback: 'reviewed by', serif: true },
  { key: 'byeLine', slide: 'Credits', label: 'Sign-off', max: 48, fallback: 'Merry Christmas and Hacky Holidays!', serif: true },
] as const satisfies readonly WrappedTextField[]

export type WrappedTextKey = (typeof WRAPPED_TEXT_FIELDS)[number]['key']

export interface WrappedCredit {
  name: string
  role: string
  // An https link, or '' for a name that links nowhere.
  url: string
  // Whose Slack picture to show, or '' for the person's initial.
  slackId: string
}

export interface WrappedCopy {
  text: Record<WrappedTextKey, string>
  makers: WrappedCredit[]
  host: WrappedCredit
}

export const WRAPPED_MAX_MAKERS = 4
const NAME_MAX = 40
const URL_MAX = 200

export function defaultWrappedCopy(env: Env): WrappedCopy {
  const text = {} as Record<WrappedTextKey, string>
  for (const f of WRAPPED_TEXT_FIELDS) text[f.key] = f.fallback
  return {
    text,
    makers: [
      { name: 'Jacob Navaratne', role: 'made it', url: 'https://jacob.navaratne.uk/', slackId: env.OWNER_ID ?? '' },
      { name: 'Freddie Yershon', role: 'made it', url: 'https://yershon.dev/', slackId: 'U078VN0UU2K' },
    ],
    host: { name: 'Will Kitch', role: '@wkc', url: 'https://github.com/glimmercharger', slackId: 'U09A2B4JQ0G' },
  }
}

// One line of plain text: no line breaks, no control characters.
function line(value: unknown): string {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function readCredit(raw: unknown, what: string): WrappedCredit | { error: string } {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const name = line(o.name)
  const role = line(o.role)
  const url = line(o.url)
  const slackId = line(o.slackId)
  if (!name) return { error: `${what} needs a name.` }
  if (name.length > NAME_MAX) return { error: `${what}: the name is too long (${NAME_MAX} characters at most).` }
  if (role.length > NAME_MAX) return { error: `${what}: the role is too long (${NAME_MAX} characters at most).` }
  if (url) {
    let ok = url.length <= URL_MAX
    try {
      ok = ok && new URL(url).protocol === 'https:'
    } catch {
      ok = false
    }
    if (!ok) return { error: `${what}: the link must be a full https:// address.` }
  }
  if (slackId && !isSlackId(slackId)) return { error: `${what}: ${slackId} is not a Slack member ID.` }
  return { name, role, url, slackId }
}

// Reads a whole copy from the dashboard form (or from what was stored). Text
// left empty falls back to its default, which is also how a field is reset.
export function parseWrappedCopy(env: Env, raw: unknown): { copy: WrappedCopy } | { error: string } {
  const base = defaultWrappedCopy(env)
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const textIn = (o.text && typeof o.text === 'object' ? o.text : {}) as Record<string, unknown>
  const text = { ...base.text }
  for (const f of WRAPPED_TEXT_FIELDS) {
    if (!(f.key in textIn)) continue
    const value = line(textIn[f.key])
    if (value.length > f.max) {
      return { error: `${f.slide}, ${f.label.toLowerCase()}: ${f.max} characters at most.` }
    }
    if (value) text[f.key] = value
  }
  let makers = base.makers
  if ('makers' in o) {
    if (!Array.isArray(o.makers) || o.makers.length === 0) return { error: 'Credit at least one maker.' }
    if (o.makers.length > WRAPPED_MAX_MAKERS) {
      return { error: `The makers tile fits ${WRAPPED_MAX_MAKERS} people at most.` }
    }
    makers = []
    for (const [i, m] of o.makers.entries()) {
      const credit = readCredit(m, `Maker ${i + 1}`)
      if ('error' in credit) return credit
      makers.push(credit)
    }
  }
  let host = base.host
  if ('host' in o) {
    const credit = readCredit(o.host, 'The host')
    if ('error' in credit) return credit
    host = credit
  }
  return { copy: { text, makers, host } }
}

// Only what differs from the defaults is kept.
function overridesOf(env: Env, copy: WrappedCopy): string {
  const base = defaultWrappedCopy(env)
  const out: Record<string, unknown> = {}
  const text: Record<string, string> = {}
  for (const f of WRAPPED_TEXT_FIELDS) {
    if (copy.text[f.key] !== base.text[f.key]) text[f.key] = copy.text[f.key]
  }
  if (Object.keys(text).length > 0) out.text = text
  if (JSON.stringify(copy.makers) !== JSON.stringify(base.makers)) out.makers = copy.makers
  if (JSON.stringify(copy.host) !== JSON.stringify(base.host)) out.host = copy.host
  return Object.keys(out).length > 0 ? JSON.stringify(out) : ''
}

export async function loadWrappedCopy(env: Env): Promise<WrappedCopy> {
  const stored = await getSetting(env.DB, 'wrapped_copy').catch(() => '')
  if (!stored) return defaultWrappedCopy(env)
  try {
    const parsed = parseWrappedCopy(env, JSON.parse(stored))
    if ('copy' in parsed) return parsed.copy
  } catch {
    // unreadable: the defaults are still a whole deck
  }
  return defaultWrappedCopy(env)
}

export async function saveWrappedCopy(env: Env, raw: unknown): Promise<{ copy: WrappedCopy } | { error: string }> {
  const parsed = parseWrappedCopy(env, raw)
  if ('error' in parsed) return parsed
  await setSettings(env.DB, { wrapped_copy: overridesOf(env, parsed.copy) })
  return parsed
}

export async function resetWrappedCopy(env: Env): Promise<void> {
  await setSettings(env.DB, { wrapped_copy: '' })
}

export async function wrappedReleased(env: Env): Promise<boolean> {
  return isOn(await getSetting(env.DB, 'wrapped_released').catch(() => '0'))
}

export async function setWrappedReleased(env: Env, released: boolean): Promise<void> {
  await setSettings(env.DB, { wrapped_released: released ? '1' : '0' })
}

// Everything the dashboard needs to draw its Wrapped section.
export async function wrappedAdminState(env: Env): Promise<Record<string, unknown>> {
  const [released, copy, stored] = await Promise.all([
    wrappedReleased(env),
    loadWrappedCopy(env),
    getSetting(env.DB, 'wrapped_copy').catch(() => ''),
  ])
  return {
    released,
    copy,
    customised: stored !== '',
    fields: WRAPPED_TEXT_FIELDS,
    maxMakers: WRAPPED_MAX_MAKERS,
  }
}
