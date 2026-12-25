// The goodbye slideshow at /wrapped: bento-grid slides of how the event went,
// drawn in the style of Trulle123's card. Four of them (the wrap, the numbers,
// the leaderboards, the credits) are the thank-you message an admin downloads
// from the dashboard; the rest carry every other stat wrapped.ts counts, and
// one is the viewer's own numbers once they sign in.
//
// The page is rendered whole on the server, so it reads without JavaScript;
// site/wrapped.js adds slide navigation, the "save as PNG" button, and swaps
// in a fresh deck when the numbers or words change.
//
// It stays hidden until an admin releases it, and its headings, captions and
// credits can be edited from the dashboard: see wrapped-copy.ts.
//
// Everything public here is an aggregate or a name on a public leaderboard:
// reviewers by decisions made, senders by named notes (anonymous notes never
// count towards a name), recipients by notes delivered to them.

import { createHash } from 'node:crypto'
import type { Env } from '../src/config'
import { senderTallies } from '../src/admin'
import { averageReviewSeconds, reviewerTallies } from '../src/notes'
import { waitedDuration } from '../src/reviewers'
import { bestName, isSlackId, lookupNames } from './names'
import {
  wrappedPersonalStats,
  wrappedPublicStats,
  type WrappedEmoji,
  type WrappedPersonalStats,
  type WrappedPublicStats,
} from './wrapped'
import { loadWrappedCopy, type WrappedCopy, type WrappedCredit } from './wrapped-copy'

// --- the numbers ---
// Nearly everything on the slides comes from wrapped.ts, the same stats
// /api/wrapped serves. These are the few it does not count.

export interface WrappedPerson {
  userId: string
  name: string
  total: number
}

export interface WrappedExtras {
  timezones: number
  humanReviews: number
  aiReviews: number
  avgReviewSeconds: number | null
  // Everyone who reviewed, most decisions first.
  reviewers: WrappedPerson[]
  namedSenders: number
}

export interface WrappedDeckInput {
  stats: WrappedPublicStats
  extras: WrappedExtras
  // The viewer's own numbers, when they are signed in.
  you: WrappedPersonalStats | null
}

// Short, so a page left open catches up within a refresh or two.
const EXTRAS_TTL_MS = 15_000
let extrasCache: { at: number; value: WrappedExtras } | null = null
let extrasInFlight: Promise<WrappedExtras> | null = null

export function clearWrappedDeckCache(): void {
  extrasCache = null
  extrasInFlight = null
  pictureCache.clear()
}

export async function wrappedExtras(env: Env): Promise<WrappedExtras> {
  if (extrasCache && Date.now() - extrasCache.at < EXTRAS_TTL_MS) return extrasCache.value
  // Everyone who arrives while the numbers are being counted shares that count.
  extrasInFlight ??= computeExtras(env)
    .then((value) => {
      extrasCache = { at: Date.now(), value }
      return value
    })
    .finally(() => {
      extrasInFlight = null
    })
  return extrasInFlight
}

export async function wrappedDeckInput(env: Env, viewerId: string | null): Promise<WrappedDeckInput> {
  const [stats, extras, you] = await Promise.all([
    wrappedPublicStats(env),
    wrappedExtras(env),
    viewerId ? wrappedPersonalStats(env, viewerId).catch(() => null) : Promise.resolve(null),
  ])
  return { stats, extras, you }
}

// A count that is allowed to be missing: a table an older database does not
// have yet should cost one tile its number, not the whole page.
async function count(env: Env, sql: string, key = 'n'): Promise<number> {
  try {
    const row = await env.DB.prepare(sql).first<Record<string, unknown>>()
    const n = Number(row?.[key] ?? 0)
    return Number.isFinite(n) ? n : 0
  } catch {
    return 0
  }
}

const LIVE = "demo = 0 AND status IN ('approved', 'sent')"

async function computeExtras(env: Env): Promise<WrappedExtras> {
  const db = env.DB
  const [timezones, aiReviews, tallies, senderBoard, reviewWait] = await Promise.all([
    count(
      env,
      `SELECT COUNT(DISTINCT tz) AS n FROM user_tz WHERE user_id IN (SELECT recipient_id FROM notes WHERE ${LIVE})`
    ),
    count(env, 'SELECT COUNT(*) AS n FROM notes WHERE demo = 0 AND ai_reviewed_at IS NOT NULL'),
    reviewerTallies(db),
    senderTallies(db),
    averageReviewSeconds(db, { excludeDemo: true }),
  ])
  const names = new Map<string, string>()
  const wanted = tallies.map((t) => t.user_id)
  try {
    const rows = await db
      .prepare('SELECT user_id, display, real, name FROM user_names')
      .all<{ user_id: string; display?: string; real?: string; name?: string }>()
    for (const row of rows.results ?? []) {
      const plain = row.display?.trim() || row.real?.trim() || row.name?.trim() || ''
      if (plain) names.set(row.user_id, plain)
    }
  } catch {
    // fall back to the Slack lookup below
  }
  const unnamed = wanted.filter((id) => !names.has(id))
  for (const [id, found] of await lookupNames(env, unnamed)) names.set(id, bestName(found))

  return {
    timezones,
    humanReviews: tallies.reduce((n, t) => n + Number(t.total), 0),
    aiReviews,
    avgReviewSeconds: reviewWait.seconds,
    reviewers: tallies.map((t) => ({
      userId: t.user_id,
      name: names.get(t.user_id) || 'a reviewer',
      total: Number(t.total),
    })),
    namedSenders: senderBoard.length,
  }
}

// --- credits ---

const TRULLE_URL = 'https://www.trulle123.se/en/home/'
const CC_URL = 'https://creativecommons.org/licenses/by-sa/4.0/'

// --- pictures ---
// The PNG export redraws a slide inside an SVG image, which may only use
// pictures it already holds as data. Cachet answers with a redirect to
// Slack's CDN, which the page cannot read across origins, so the faces and
// custom emoji on this page come through here instead. Only what is on the
// slides: this is not a general proxy.

const CACHET = 'https://cachet.hackclub.com/'
const PICTURE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const PICTURE_MAX_BYTES = 1_500_000
const PICTURE_HIT_TTL_MS = 6 * 60 * 60_000
const PICTURE_MISS_TTL_MS = 5 * 60_000
const PICTURE_CACHE_MAX = 240
const EMOJI_NAME_RE = /^[a-z0-9_+-]{1,80}$/

export interface Picture {
  type: string
  bytes: Uint8Array
}

const pictureCache = new Map<string, { at: number; picture: Picture | null }>()

async function cachetPicture(key: string, path: string): Promise<Picture | null> {
  const hit = pictureCache.get(key)
  if (hit && Date.now() - hit.at < (hit.picture ? PICTURE_HIT_TTL_MS : PICTURE_MISS_TTL_MS)) return hit.picture
  let picture: Picture | null = null
  try {
    const res = await fetch(`${CACHET}${path}`, { redirect: 'follow', signal: AbortSignal.timeout(6000) })
    const type = (res.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
    if (res.ok && PICTURE_TYPES.has(type)) {
      const bytes = new Uint8Array(await res.arrayBuffer())
      if (bytes.length > 0 && bytes.length <= PICTURE_MAX_BYTES) picture = { type, bytes }
    }
  } catch {
    // no picture: the page shows the initial, or the emoji's name, instead
  }
  pictureCache.delete(key)
  pictureCache.set(key, { at: Date.now(), picture })
  if (pictureCache.size > PICTURE_CACHE_MAX) {
    const oldest = pictureCache.keys().next().value
    if (oldest) pictureCache.delete(oldest)
  }
  return picture
}

async function faceOnTheSlides(env: Env, id: string): Promise<boolean> {
  const copy = await loadWrappedCopy(env)
  if ([...copy.makers, copy.host].some((c) => c.slackId === id)) return true
  const [stats, extras] = await Promise.all([wrappedPublicStats(env), wrappedExtras(env)])
  return [...extras.reviewers, ...stats.topSenders, ...stats.topRecipients, ...stats.topReviewers].some(
    (p) => p.userId === id
  )
}

export async function wrappedAvatar(env: Env, id: string): Promise<Picture | null> {
  if (!isSlackId(id) || !(await faceOnTheSlides(env, id))) return null
  return cachetPicture(`u:${id}`, `users/${encodeURIComponent(id)}/r`)
}

// A custom Slack emoji, by name, if it is one of the season's top emojis.
export async function wrappedEmoji(env: Env, name: string, viewerId: string | null = null): Promise<Picture | null> {
  if (!EMOJI_NAME_RE.test(name)) return null
  const custom = (e: WrappedEmoji) => e.kind === 'custom' && e.name === name
  const stats = await wrappedPublicStats(env)
  // On the wall for everyone, or among the viewer's own on their slide.
  let shown = stats.writing.topEmojis.some(custom)
  if (!shown && viewerId) shown = (await wrappedPersonalStats(env, viewerId)).topEmojis.some(custom)
  if (!shown) return null
  return cachetPicture(`e:${name}`, `emojis/${encodeURIComponent(name)}/r`)
}

// --- the page ---

function esc(value: unknown): string {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string
  )
}

function num(n: number): string {
  return new Intl.NumberFormat('en-GB').format(Number(n || 0))
}

function plural(n: number, one: string, many: string): string {
  return n === 1 ? one : many
}

function dayLabel(day: string): string {
  const d = new Date(`${day}T00:00:00Z`)
  if (Number.isNaN(d.getTime())) return day
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' })
}

// A big number sized to fit its tile: the widest it may be, in slide pixels,
// against roughly how wide the serif's figures run.
// The card's serif has no % sign, so a unit is set in the sans beside it.
function big(text: string, base: number, width: number, unit = ''): string {
  const chars = Math.max(1, text.length) + (unit ? 0.6 : 0)
  const size = Math.max(40, Math.min(base, Math.floor(width / (chars * 0.56))))
  return `<div class="num" style="--fs:${size}">${esc(text)}${unit ? `<span class="unit">${esc(unit)}</span>` : ''}</div>`
}

function avatar(person: { name: string; slackId?: string }): string {
  const initial = esc((person.name.trim()[0] || '?').toUpperCase())
  const img =
    person.slackId && isSlackId(person.slackId)
      ? `<img src="/api/public/avatar/${esc(person.slackId)}" alt="" decoding="async">`
      : ''
  return `<span class="av"><span class="av-i">${initial}</span>${img}</span>`
}

function boardRows<P extends WrappedPerson>(people: P[], label: string, meta?: (p: P) => string): string {
  if (people.length === 0) return `<p class="board-empty">nobody yet.</p>`
  return people
    .map((p, i) => {
      const name = meta
        ? `<span class="board-name"><span class="board-who">${esc(p.name)}</span><span class="board-meta">${esc(meta(p))}</span></span>`
        : `<span class="board-name">${esc(p.name)}</span>`
      return `<li class="board-row"><span class="board-rank">${i + 1}</span>${avatar({ name: p.name, slackId: p.userId })}${name}<span class="board-total"><b>${num(p.total)}</b><i>${label}</i></span></li>`
    })
    .join('')
}

function dec(n: number, digits: number): string {
  return n.toLocaleString('en-GB', { minimumFractionDigits: digits, maximumFractionDigits: digits })
}

function facts(rows: [string, string][]): string {
  return `<ul class="facts">${rows.map(([k, v]) => `<li><span>${esc(k)}</span><b>${esc(v)}</b></li>`).join('')}</ul>`
}

// One emoji: the character itself, or a custom Slack emoji's picture with its
// initial underneath for when the picture is missing. Only the season's top
// emojis have a picture to ask for.
function emoji(e: WrappedEmoji, withPicture: Set<string>): string {
  if (e.kind !== 'custom' || !e.name) return `<span class="em em-u">${esc(e.char || e.key)}</span>`
  const img =
    EMOJI_NAME_RE.test(e.name) && withPicture.has(e.name)
      ? `<img src="/api/public/emoji/${encodeURIComponent(e.name)}" alt="" decoding="async">`
      : ''
  return `<span class="em">${img}<span class="em-t">${esc((e.name[0] || '?').toUpperCase())}</span></span>`
}

function emojiName(e: WrappedEmoji): string {
  return e.kind === 'custom' && e.name ? `:${e.name}:` : e.char || e.key
}

// Every day from the first note to the last, gaps included.
const MAX_DAILY = 40
function fillDays(timeline: { day: string; count: number }[]): { day: string; n: number }[] {
  const perDay = new Map<string, number>()
  for (const row of timeline) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(row.day)) perDay.set(row.day, Number(row.count))
  }
  const days = [...perDay.keys()].sort()
  if (days.length === 0) return []
  const out: { day: string; n: number }[] = []
  const first = Date.parse(`${days[0]}T00:00:00Z`)
  const last = Date.parse(`${days[days.length - 1]}T00:00:00Z`)
  for (let at = first; at <= last; at += 86_400_000) {
    const day = new Date(at).toISOString().slice(0, 10)
    out.push({ day, n: perDay.get(day) ?? 0 })
  }
  return out.slice(-MAX_DAILY)
}

const WALL_MAX = 20

function reviewerWall(reviewers: WrappedPerson[]): string {
  if (reviewers.length === 0) return `<p class="board-empty">nobody yet.</p>`
  const shown = reviewers.slice(0, WALL_MAX)
  const more = reviewers.length - shown.length
  const density = shown.length <= 4 ? 'few' : shown.length <= 6 ? 'some' : shown.length <= 12 ? 'many' : 'lots'
  const chips = shown
    .map(
      (p) =>
        `<li class="chip">${avatar({ name: p.name, slackId: p.userId })}<span class="chip-text"><span class="chip-name">${esc(p.name)}</span><span class="chip-n">${num(p.total)} ${plural(p.total, 'note', 'notes')}</span></span></li>`
    )
    .join('')
  return `<ul class="wall wall-${density}">${chips}</ul>${more > 0 ? `<p class="wall-more">and ${num(more)} more.</p>` : ''}`
}

function dailyChart(d: { daily: { day: string; n: number }[]; busiest: { day: string; n: number } | null }): string {
  if (d.daily.length === 0) return `<p class="board-empty">no notes yet.</p>`
  const max = Math.max(1, ...d.daily.map((x) => x.n))
  const bars = d.daily
    .map((x) => {
      const pct = x.n === 0 ? 0 : Math.max(3, Math.round((x.n / max) * 100))
      const peak = d.busiest && x.day === d.busiest.day ? ' peak' : ''
      return `<span class="bar${peak}" style="height:${pct}%" title="${esc(dayLabel(x.day))}: ${num(x.n)}"></span>`
    })
    .join('')
  const first = d.daily[0] as { day: string }
  const last = d.daily[d.daily.length - 1] as { day: string }
  return `<div class="chart" role="img" aria-label="Notes written per day, ${esc(dayLabel(first.day))} to ${esc(dayLabel(last.day))}">${bars}</div>
        <div class="chart-axis"><span>${esc(dayLabel(first.day))}</span><span>${esc(dayLabel(last.day))}</span></div>`
}

function credit(c: WrappedCredit): string {
  const name = c.url
    ? `<a class="maker-name" href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.name)}</a>`
    : `<span class="maker-name">${esc(c.name)}</span>`
  return `${avatar(c)}<span>${name}${c.role ? `<span class="maker-role">${esc(c.role)}</span>` : ''}</span>`
}

function slideFoot(signature: string): string {
  return `<footer class="slide-foot"><span><img src="/site/emoji/xmas-notes.png" alt="">${esc(signature)}</span><span>card design by <a href="${TRULLE_URL}" target="_blank" rel="noopener">Trulle123</a> · <a href="${CC_URL}" target="_blank" rel="noopener">CC BY-SA 4.0</a></span></footer>`
}

const SLIDES = [
  ['wrap', "That's a wrap"],
  ['numbers', 'The numbers'],
  ['boards', 'Leaderboards'],
  ['season', 'The season'],
  ['words', 'Words and emoji'],
  ['kindness', 'What came back'],
  ['topten', 'The top ten'],
  ['you', 'Your wrapped'],
  ['credits', 'Credits'],
] as const

// The four that make up the thank-you message, in the order they are sent.
export const WRAPPED_THANK_YOU_SLIDES = ['wrap', 'numbers', 'boards', 'credits'] as const

const SIGN_IN_URL = '/oauth/start?flow=card&next=%2Fwrapped'

// The slides and their save buttons: everything inside #w-deck. The page asks
// for this again while it is open, and swaps it in when it has changed.
export function renderWrappedDeck(input: WrappedDeckInput, copy: WrappedCopy): string {
  const t = copy.text
  const { stats: s, extras: x, you } = input
  const T = s.totals
  const W = s.writing
  const busiestDay = s.moments.busiestDay
  // The first four slides, in the terms they were written in.
  const d = {
    total: T.notesWritten,
    senders: T.senders,
    delivered: T.notesDelivered,
    recipients: T.deliveredRecipients,
    fullestInbox: s.topRecipients[0]?.total ?? 0,
    daily: fillDays(s.moments.timeline),
    busiest: busiestDay ? { day: busiestDay.day, n: busiestDay.count } : null,
    words: Math.round(W.averageWords * W.countedNotes),
    anonymous: T.anonymousDelivered,
    thanks: T.thankYous,
    replies: T.repliesDelivered,
    images: T.images,
    cards: T.cardsGenerated,
    cardPeople: T.cardMakers,
    timezones: x.timezones,
    namedSenders: x.namedSenders,
    humanReviews: x.humanReviews,
    aiReviews: x.aiReviews,
    reviewers: x.reviewers,
    topSenders: s.topSenders.slice(0, 5),
    topRecipients: s.topRecipients.slice(0, 5),
  }
  const anonPct = Math.round(T.anonymousPercent)
  const wait = x.avgReviewSeconds != null ? waitedDuration(x.avgReviewSeconds * 1000) : '—'
  const withPicture = new Set(
    [...W.topEmojis, ...(you?.topEmojis ?? [])].filter((e) => e.kind === 'custom' && e.name).map((e) => e.name as string)
  )
  const slide = (id: string, label: string, tiles: string): string =>
    `<section class="slide" id="slide-${id}" data-slide="${id}" aria-roledescription="slide" aria-label="${esc(label)}">
      <div class="bento bento-${id}">${tiles}</div>
      ${slideFoot(t.signature)}
    </section>`

  const wrap = slide(
    'wrap',
    "That's a wrap",
    `
        <div class="tile art t-cover">
          <img src="/site/card/template-page1-300.jpg" alt="The christmas notes card cover by Trulle123: Merry Christmas and Hacky Holidays, Hack Club 2026, with a cat in a santa hat">
        </div>
        <div class="tile paper t-title">
          <p class="kicker">${esc(t.signature)}</p>
          <h1>${esc(t.wrapTitle)}</h1>
          <p class="lede">${esc(t.wrapLede)}</p>
        </div>
        <div class="tile cover t-notes">
          <p class="label">notes written</p>
          ${big(num(d.total), 220, 420)}
          <p class="sub">by ${num(d.senders)} ${plural(d.senders, 'person', 'people')}, one message at a time.</p>
        </div>
        <div class="tile ink t-delivered">
          <p class="label">delivered</p>
          ${big(num(d.delivered), 120, 290)}
          <p class="sub">${esc(t.deliveredSub)}</p>
        </div>
        <div class="tile paper t-people">
          <p class="label">people got a note</p>
          ${big(num(d.recipients), 120, 290)}
          <p class="sub">${d.fullestInbox > 1 ? `the fullest inbox held ${num(d.fullestInbox)}.` : 'each one opened on christmas day.'}</p>
        </div>`
  )

  const numbers = slide(
    'numbers',
    'The numbers',
    `
        <div class="tile paper t-title">
          <p class="kicker">christmas notes</p>
          <h2>${esc(t.numbersTitle)}</h2>
        </div>
        <div class="tile ink t-daily">
          <div class="tile-head">
            <p class="label">notes written per day</p>
            ${d.busiest ? `<p class="aside">busiest day: <b>${esc(dayLabel(d.busiest.day))}</b> · ${num(d.busiest.n)} ${plural(d.busiest.n, 'note', 'notes')}</p>` : ''}
          </div>
          ${dailyChart(d)}
        </div>
        <div class="tile cover t-words">
          <p class="label">words written</p>
          ${big(num(d.words), 120, 400)}
          <p class="sub">${esc(t.wordsSub)}</p>
        </div>
        <div class="tile paper t-anon">
          <p class="label">sent anonymously</p>
          ${big(String(anonPct), 130, 290, '%')}
          <div class="meter"><span style="width:${anonPct}%"></span></div>
          <p class="sub">${num(d.anonymous)} secret ${plural(d.anonymous, 'santa', 'santas')}.</p>
        </div>
        <div class="tile cover t-thanks">
          <p class="label">thank-yous sent back</p>
          ${big(num(d.thanks), 110, 290)}
          <p class="sub">${esc(t.thanksSub)}</p>
        </div>
        <div class="tile ink strip t-replies">
          <p><b>${num(d.replies)}</b> ${plural(d.replies, 'reply', 'replies')} written back</p>
        </div>
        <div class="tile paper t-cards">
          <img src="/site/card/card-3d.png" alt="" class="cards-art">
          <p class="label">cards made</p>
          ${big(num(d.cards), 90, 290)}
          <p class="sub">printed and folded by ${num(d.cardPeople)} ${plural(d.cardPeople, 'person', 'people')}.</p>
        </div>
        <div class="tile cover t-tz">
          <p class="label">timezones</p>
          ${big(num(d.timezones), 110, 290)}
          <p class="sub">${esc(t.tzSub)}</p>
        </div>
        <div class="tile ink strip t-images">
          <p><b>${num(d.images)}</b> ${plural(d.images, 'picture', 'pictures')} attached</p>
        </div>`
  )

  const boards = slide(
    'boards',
    'Leaderboards',
    `
        <div class="tile paper t-title">
          <p class="kicker">leaderboards</p>
          <h2>${esc(t.boardsTitle)}</h2>
        </div>
        <div class="tile paper t-senders">
          <div class="tile-head">
            <p class="label">${esc(t.sendersLabel)}</p>
            <p class="aside">named notes only · ${num(d.namedSenders)} ${plural(d.namedSenders, 'sender', 'senders')}</p>
          </div>
          <ol class="board">${boardRows(d.topSenders, 'notes')}</ol>
        </div>
        <div class="tile ink t-recipients">
          <div class="tile-head">
            <p class="label">${esc(t.recipientsLabel)}</p>
            <p class="aside">most notes received</p>
          </div>
          <ol class="board">${boardRows(d.topRecipients, 'notes')}</ol>
        </div>
        <div class="tile cover t-reviews">
          <p class="label">human reviews</p>
          ${big(num(d.humanReviews), 84, 200)}
          <p class="sub">by ${num(d.reviewers.length)} ${plural(d.reviewers.length, 'reviewer', 'reviewers')}.</p>
        </div>
        <div class="tile cover t-wait">
          <p class="label">average wait</p>
          ${big(wait, 84, 200)}
          <p class="sub">${esc(t.waitSub)}</p>
        </div>
        <div class="tile paper t-ai">
          <p class="label">first-pass checks</p>
          ${big(num(d.aiReviews), 84, 190)}
          <p class="sub">${esc(t.aiSub)}</p>
        </div>`
  )

  const makerRows = copy.makers.map((m) => `<li class="maker">${credit(m)}</li>`).join('')

  const credits = slide(
    'credits',
    'Credits',
    `
        <div class="tile paper t-title">
          <p class="kicker">credits</p>
          <h2>${esc(t.creditsTitle)}</h2>
          <p class="lede">${esc(t.creditsLede)}</p>
        </div>
        <div class="tile ink t-makers">
          <p class="label">${esc(t.makersLabel)}</p>
          <ul class="makers makers-${copy.makers.length}">${makerRows}</ul>
        </div>
        <div class="tile cover t-host">
          <p class="label">${esc(t.hostLabel)}</p>
          <div class="maker">${credit(copy.host)}</div>
        </div>
        <div class="tile paper t-wall">
          <div class="tile-head">
            <p class="label">${esc(t.wallLabel)}</p>
            <p class="aside">${num(d.humanReviews)} ${plural(d.humanReviews, 'note', 'notes')} read</p>
          </div>
          ${reviewerWall(d.reviewers)}
        </div>
        <div class="tile cover t-trulle">
          <img src="/site/card/card-3d.png" alt="The christmas notes card by Trulle123, open beside its red cover" class="trulle-art">
          <div class="trulle-text">
            <p class="label">card design by</p>
            <p class="trulle-name"><a href="${TRULLE_URL}" target="_blank" rel="noopener">Trulle123</a></p>
            <p class="sub">the card, the pattern and this whole look. licensed under <a href="${CC_URL}" target="_blank" rel="noopener">CC BY-SA 4.0</a>.</p>
          </div>
        </div>
        <div class="tile ink t-bye">
          <img src="/site/emoji/xmas-notes.png" alt="" class="bye-cat">
          <p class="bye-line">${esc(t.byeLine)}</p>
          <p class="sub">inspired by <a href="https://github.com/heygideon/hugs-bot/" target="_blank" rel="noopener">hugs bot</a> by Gideon · faces by Cachet · for the <a href="https://hackclub.com/slack/" target="_blank" rel="noopener">Hack Club Slack</a>.</p>
        </div>`
  )


  // --- the rest of the stats ---

  const flow: [string, number][] = [
    ['delivered', T.notesDelivered],
    ['still waiting', T.notesPending],
    ['withdrawn', T.notesWithdrawn],
    ['rejected', T.notesRejected],
    ['held', T.notesHeld],
  ]
  if (T.notesCancelled > 0) flow.push(['cancelled', T.notesCancelled])
  const flowMax = Math.max(1, T.notesWritten)
  const flowRows = flow
    .map(([k, n]) => {
      const pct = n === 0 ? 0 : Math.max(2, Math.round((n / flowMax) * 100))
      return `<li><span class="flow-k">${k}</span><span class="flow-track"><span style="width:${pct}%"></span></span><b>${num(n)}</b></li>`
    })
    .join('')
  const peak = s.moments.busiestHourUtc
  const thankRate = T.notesDelivered > 0 ? (T.thankYous / T.notesDelivered) * 100 : 0

  const season = slide(
    'season',
    'The season',
    `
        <div class="tile paper t-title t-title-row">
          <p class="kicker">the season</p>
          <h2>${esc(t.seasonTitle)}</h2>
        </div>
        <div class="tile ink t-flow">
          <div class="tile-head">
            <p class="label">where every note ended up</p>
            <p class="aside">${num(T.notesWritten)} written by ${num(T.senders)} ${plural(T.senders, 'person', 'people')}</p>
          </div>
          <ul class="flow">${flowRows}</ul>
        </div>
        <div class="tile cover t-today">
          <p class="label">delivered today</p>
          ${big(num(T.deliveredToday), 100, 290)}
          <p class="sub">since midnight UTC.</p>
        </div>
        <div class="tile paper t-who">
          <p class="label">who was here</p>
          ${big(num(T.senders), 96, 380)}
          <p class="sub">${plural(T.senders, 'person', 'people')} wrote notes.</p>
          ${facts([
            ['people got notes', num(T.deliveredRecipients)],
            ['people in the mix', num(T.recipients)],
            ['anonymous notes written', num(T.anonymousWritten)],
          ])}
        </div>
        <div class="tile cover t-peak">
          <p class="label">peak hour</p>
          ${big(peak ? `${peak.hour}:00` : '—', 96, 250, peak ? 'UTC' : '')}
          <p class="sub">${peak ? `${num(peak.count)} ${plural(peak.count, 'note', 'notes')} written in that hour.` : 'no notes yet.'}</p>
        </div>
        <div class="tile ink t-busy">
          <p class="label">busiest day</p>
          ${big(busiestDay ? num(busiestDay.count) : '—', 100, 380)}
          <p class="sub">${busiestDay ? `notes written on ${esc(dayLabel(busiestDay.day))}.` : 'no notes yet.'}</p>
        </div>
        <div class="tile paper t-rate">
          <p class="label">thank-you rate</p>
          ${big(dec(thankRate, 1), 96, 250, '%')}
          <p class="sub">of delivered notes got a thank-you.</p>
        </div>`
  )

  const wallEmojis = W.topEmojis.slice(0, 12)
  const emojiWall =
    wallEmojis.length === 0
      ? `<p class="board-empty">not a single emoji yet.</p>`
      : `<ol class="emo-wall">${wallEmojis
          .map(
            (e) =>
              `<li class="emo">${emoji(e, withPicture)}${e.kind === 'custom' ? `<span class="emo-name">${esc(emojiName(e))}</span>` : ''}<span class="emo-n">× ${num(e.count)}</span></li>`
          )
          .join('')}</ol>`
  const podium =
    W.topUnicode.length === 0
      ? `<p class="board-empty">none yet.</p>`
      : `<ol class="podium">${W.topUnicode
          .map((e) => `<li>${emoji(e, withPicture)}<b>${num(e.count)}</b></li>`)
          .join('')}</ol>`

  const words = slide(
    'words',
    'Words and emoji',
    `
        <div class="tile paper t-title t-title-row">
          <p class="kicker">the words</p>
          <h2>${esc(t.wordsTitle)}</h2>
        </div>
        <div class="tile cover t-avgnote">
          <p class="label">the average note</p>
          ${big(dec(W.averageCharacters, 1), 110, 290)}
          <p class="sub">characters, or about ${dec(W.averageWords, 1)} words.</p>
        </div>
        <div class="tile ink t-longest">
          <p class="label">longest note</p>
          ${big(num(W.longestNote), 100, 290)}
          <p class="sub">characters.</p>
        </div>
        <div class="tile paper t-chars">
          <p class="label">characters in total</p>
          ${big(num(W.totalCharacters), 84, 290)}
          <p class="sub">across ${num(W.countedNotes)} delivered ${plural(W.countedNotes, 'note', 'notes')}.</p>
        </div>
        <div class="tile cover t-emojis">
          <p class="label">emojis used</p>
          ${big(num(W.totalEmojis), 110, 290)}
          <p class="sub">${dec(W.averageEmojis, 2)} per note. ${dec(W.emojiPercent, 1)}% of notes had one (${num(W.notesWithEmoji)} ${plural(W.notesWithEmoji, 'note', 'notes')}).</p>
        </div>
        <div class="tile ink t-emojiwall">
          <div class="tile-head">
            <p class="label">the emojis of the season</p>
            <p class="aside">top ${wallEmojis.length || 12} in delivered notes</p>
          </div>
          ${emojiWall}
        </div>
        <div class="tile paper t-podium">
          <p class="label">standard emoji podium</p>
          ${podium}
        </div>`
  )

  const styles =
    s.cards.topStyles.length === 0
      ? `<p class="board-empty">no styles yet.</p>`
      : `<ol class="styles">${s.cards.topStyles
          .map((st, i) => `<li><span class="board-rank">${i + 1}</span><span class="style-name">${esc(st.style)}</span><b>× ${num(st.count)}</b></li>`)
          .join('')}</ol>`

  const kindness = slide(
    'kindness',
    'What came back',
    `
        <div class="tile paper t-title t-title-row">
          <p class="kicker">the love</p>
          <h2>${esc(t.kindnessTitle)}</h2>
        </div>
        <div class="tile cover t-ty">
          <p class="label">thank-yous</p>
          ${big(num(T.thankYous), 150, 400)}
          <p class="sub">sent back with one tap.</p>
        </div>
        <div class="tile ink t-wish">
          <p class="label">wish-backs</p>
          ${big(num(T.wishBacks), 100, 400)}
          <p class="sub">a merry christmas, returned.</p>
        </div>
        <div class="tile paper t-also">
          <p class="label">also delivered</p>
          ${facts([
            ['replies', num(T.repliesDelivered)],
            ['bulk notes', num(T.bulkDelivered)],
            ['anonymous notes', `${num(T.anonymousDelivered)} (${dec(T.anonymousPercent, 1)}%)`],
          ])}
        </div>
        <div class="tile paper t-pics">
          <p class="label">pictures attached</p>
          ${big(num(T.images), 90, 400)}
          <p class="sub">on ${num(T.notesWithImages)} ${plural(T.notesWithImages, 'note', 'notes')}.</p>
        </div>
        <div class="tile cover t-cardsmade">
          <p class="label">cards generated</p>
          ${big(num(s.cards.generated), 120, 400)}
          <p class="sub">by ${num(s.cards.makers)} ${plural(s.cards.makers, 'person', 'people')}, for printing and keeping.</p>
        </div>
        <div class="tile ink t-styles">
          <p class="label">favourite card styles</p>
          ${styles}
        </div>`
  )

  // A short reviewers board leaves room underneath to say thank you.
  const fewReviewers = s.topReviewers.length <= 5
  const topten = slide(
    'topten',
    'The top ten',
    `
        <div class="tile paper t-title t-title-row">
          <p class="kicker">leaderboards</p>
          <h2>${esc(t.toptenTitle)}</h2>
        </div>
        <div class="tile paper t-top-got">
          <div class="tile-head">
            <p class="label">most notes received</p>
            <p class="aside">delivered · no replies</p>
          </div>
          <ol class="board board-ten">${boardRows(s.topRecipients, 'notes')}</ol>
        </div>
        <div class="tile ink t-top-sent">
          <div class="tile-head">
            <p class="label">most notes sent</p>
            <p class="aside">named notes · no replies</p>
          </div>
          <ol class="board board-ten">${boardRows(s.topSenders, 'notes')}</ol>
        </div>
        <div class="tile paper t-top-rev${fewReviewers ? ' t-top-rev-few' : ''}">
          <div class="tile-head">
            <p class="label">most active reviewers</p>
            <p class="aside">human decisions</p>
          </div>
          <ol class="board board-ten">${boardRows(s.topReviewers, 'reviews', (r) => `${num(r.approved)} approved · ${num(r.rejected)} rejected`)}</ol>
        </div>${
          fewReviewers
            ? `
        <div class="tile cover t-top-read">
          <p class="label">read by a person</p>
          ${big(num(x.humanReviews), 96, 400)}
          <p class="sub">${plural(x.humanReviews, 'decision', 'decisions')} made by hand. thank you, reviewers.</p>
        </div>`
            : ''
        }`
  )

  let yours: string
  let yourCopy = ''
  if (you) {
    const top = you.topEmojis[0]
    const quiet = you.notesWritten === 0 && you.notesReceived === 0
    const waiting =
      you.waitingNotes > 0
        ? ` ${num(you.waitingNotes)} ${plural(you.waitingNotes, 'is', 'are')} still on ${plural(you.waitingNotes, 'its', 'their')} way.`
        : ''
    // Replies are not notes, so they are named beside the count they used to
    // be folded into rather than vanishing from the slide.
    const repliesGot =
      you.repliesReceived > 0
        ? ` plus ${num(you.repliesReceived)} ${plural(you.repliesReceived, 'reply', 'replies')}.`
        : ''
    yourCopy = [
      `my christmas notes wrapped`,
      `notes written: ${num(you.notesWritten)} (${num(you.notesDelivered)} delivered, to ${num(you.peopleWrittenTo)} people)`,
      `notes received: ${num(you.notesReceived)} (from ${num(you.peopleReceivedFrom)} people)`,
      `thank-yous: ${num(you.thankYousReceived)} received, ${num(you.thankYousGiven)} given`,
      `wish-backs: ${num(you.wishBacksReceived)} received, ${num(you.wishBacksGiven)} given`,
      `replies: ${num(you.repliesSent)} sent, ${num(you.repliesReceived)} received · cards generated: ${num(you.cardsGenerated)}`,
      `characters written: ${num(you.charactersWritten)} (${dec(you.averageCharacters, 1)} per note)`,
      `emojis used: ${num(you.emojisUsed)} (${dec(you.averageEmojis, 2)} per note)${top ? ` · top emoji ${emojiName(top)}` : ''}`,
    ].join('\n')
    yours = `
        <div class="tile paper t-title t-title-row">
          <p class="kicker">your wrapped</p>
          <h2>Nice one, ${esc(you.name)}.</h2>
          <p class="aside">${quiet ? 'you were quiet this year. maybe next christmas.' : 'only you can see this slide.'}</p>
        </div>
        <div class="tile cover t-ywrote">
          <p class="label">notes you wrote</p>
          ${big(num(you.notesWritten), 130, 290)}
          <p class="sub">${num(you.notesDelivered)} delivered, to ${num(you.peopleWrittenTo)} ${plural(you.peopleWrittenTo, 'person', 'people')}. ${num(you.anonymousSent)} anonymous.</p>
        </div>
        <div class="tile ink t-ygot">
          <p class="label">notes you received</p>
          ${big(num(you.notesReceived), 100, 290)}
          <p class="sub">from ${num(you.peopleReceivedFrom)} ${plural(you.peopleReceivedFrom, 'person', 'people')}. ${num(you.anonymousReceived)} anonymous.${repliesGot}${waiting}</p>
        </div>
        <div class="tile paper t-ythanks">
          <p class="label">thank-yous</p>
          <div class="pair"><p><b>${num(you.thankYousReceived)}</b> received</p><p><b>${num(you.thankYousGiven)}</b> given</p></div>
        </div>
        <div class="tile paper t-ywish">
          <p class="label">wish-backs</p>
          <div class="pair"><p><b>${num(you.wishBacksReceived)}</b> received</p><p><b>${num(you.wishBacksGiven)}</b> given</p></div>
        </div>
        <div class="tile ink strip t-ymisc">
          <p><b>${num(you.repliesSent)}</b> ${plural(you.repliesSent, 'reply', 'replies')} sent · <b>${num(you.cardsGenerated)}</b> ${plural(you.cardsGenerated, 'card', 'cards')} made</p>
        </div>
        <div class="tile cover t-ychars">
          <p class="label">characters you wrote</p>
          ${big(num(you.charactersWritten), 96, 400)}
          <p class="sub">about ${dec(you.averageCharacters, 1)} per note.</p>
        </div>
        <div class="tile paper t-yemoji">
          <div class="tile-head">
            <p class="label">your emojis</p>
            <p class="aside">${dec(you.averageEmojis, 2)} per note</p>
          </div>
          ${big(num(you.emojisUsed), 96, 400)}
          ${
            you.topEmojis.length === 0
              ? `<p class="sub">none this year.</p>`
              : `<ol class="podium">${you.topEmojis
                  .map((e) => `<li title="${esc(emojiName(e))}">${emoji(e, withPicture)}<b>${num(e.count)}</b></li>`)
                  .join('')}</ol><p class="sub">your top emoji: ${esc(emojiName(top as WrappedEmoji))}</p>`
          }
        </div>`
  } else {
    yours = `
        <div class="tile paper t-title t-title-row">
          <p class="kicker">your wrapped</p>
          <h2>Want to see your own numbers?</h2>
        </div>
        <div class="tile paper t-signin">
          <p class="lede">sign in to see the notes you sent and received, your thank-yous and your emoji habits. only you see them. the other slides are here either way.</p>
          <div class="signin-actions">
            <a class="slide-btn" href="${SIGN_IN_URL}" data-signin>sign in with Hack Club Auth</a>
            <button type="button" class="slide-link" data-slack-code>use a Slack code instead</button>
          </div>
        </div>
        <div class="tile cover t-signin-art">
          <img src="/site/emoji/xmas-notes.png" alt="">
        </div>`
  }
  const yourSlide = slide('you', 'Your wrapped', yours)

  const saveRow = (id: string, extra = '') =>
    `<div class="w-save-row"><button type="button" class="w-btn" data-save="${id}">save this slide as a png</button>${extra}</div>`
  const copyButton = yourCopy
    ? `<button type="button" class="w-btn w-btn-quiet" data-copy="${esc(yourCopy)}">copy my stats</button>`
    : ''
  return `${wrap}
    ${saveRow('wrap')}
    ${numbers}
    ${saveRow('numbers')}
    ${boards}
    ${saveRow('boards')}
    ${season}
    ${saveRow('season')}
    ${words}
    ${saveRow('words')}
    ${kindness}
    ${saveRow('kindness')}
    ${topten}
    ${saveRow('topten')}
    ${yourSlide}
    ${you ? saveRow('you', copyButton) : ''}
    ${credits}
    ${saveRow('credits')}`
}

// Changes whenever anything a visitor can see on the slides does.
export function wrappedDeckVersion(deck: string): string {
  return createHash('sha256').update(deck).digest('hex').slice(0, 16)
}

export function renderWrappedPage(
  input: WrappedDeckInput,
  copy: WrappedCopy,
  assetUrl: (rel: string) => string,
  opts: { preview?: boolean } = {}
): string {
  const deck = renderWrappedDeck(input, copy)
  const written = input.stats.totals.notesWritten
  const dots = SLIDES
    .map(
      ([id, label], i) =>
        `<button type="button" class="w-dot" data-go="${i}" aria-label="Slide ${i + 1}: ${esc(label)}"></button>`
    )
    .join('')
  const description = `${num(written)} christmas notes written in the Hack Club Slack. the numbers, the emojis, the leaderboards and the credits.`

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>that's a wrap · christmas notes</title>
<meta name="description" content="${esc(description)}">
<link rel="icon" type="image/png" href="/site/emoji/xmas-notes.png">
<link rel="stylesheet" href="${assetUrl('wrapped.css')}" id="wrapped-css">
</head>
<body class="wrapped-page">
<header class="w-top">
  <a class="w-back" href="/">← christmas notes</a>
  ${opts.preview ? '<p class="w-preview">preview · only admins see this until it is released from the dashboard</p>' : ''}
  <div class="w-actions">
    <div class="w-music" role="group" aria-label="Background music">
      <button type="button" class="w-music-toggle" id="w-music-toggle" aria-label="Play music" aria-pressed="false">▶</button>
      <span class="w-music-note" aria-hidden="true">♪</span>
      <input type="range" class="w-music-slider" id="w-music-volume" min="0" max="100" step="1" value="50" aria-label="Music volume">
      <span class="w-music-pct" id="w-music-pct">50%</span>
    </div>
    <button type="button" class="w-btn" id="w-save">save slide as png</button>
  </div>
</header>
<audio id="w-music" src="${assetUrl('music/gr0za-christmas-christmas-music-639246.mp3')}" loop preload="auto"></audio>
<main class="w-stage" id="w-stage">
  <div class="w-deck" id="w-deck" data-version="${wrappedDeckVersion(deck)}">
    ${deck}
  </div>
</main>
<nav class="w-nav" aria-label="Slides">
  <button type="button" class="w-arrow" id="w-prev" aria-label="Previous slide">←</button>
  <div class="w-dots">${dots}</div>
  <button type="button" class="w-arrow" id="w-next" aria-label="Next slide">→</button>
</nav>
<p class="w-status" id="w-status" role="status" aria-live="polite"></p>
<section class="w-signin" id="w-signin" hidden aria-label="Sign in with a Slack code">
  <form id="w-code-start" autocomplete="off">
    <label><span>Slack member ID</span>
      <input id="w-slack-id" name="slack_id" placeholder="U0123456789" required>
      <small>in Slack: click your profile → ••• → Copy member ID.</small>
    </label>
    <button class="w-btn" type="submit">send code in Slack</button>
  </form>
  <form id="w-code-verify" autocomplete="off" hidden>
    <p>if that's a Hack Club member, a code is in your Slack DMs now.</p>
    <label><span>6-digit code</span>
      <input id="w-code" name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" placeholder="123456" required>
    </label>
    <button class="w-btn" type="submit">show my wrapped</button>
    <button class="w-btn w-btn-quiet" type="button" id="w-code-back">use a different Slack ID</button>
  </form>
  <p class="w-signin-error" id="w-signin-error" role="alert" hidden></p>
  <button class="w-btn w-btn-quiet" type="button" id="w-signin-close">close</button>
</section>
<script src="${assetUrl('wrapped-export.js')}"></script>
<script src="${assetUrl('wrapped.js')}"></script>
</body>
</html>`
}
