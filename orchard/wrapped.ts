// The goodbye slideshow at /wrapped: four bento-grid slides of how the event
// went (the numbers, the leaderboards, the credits), drawn in the style of
// Trulle123's card. The page is rendered whole on the server, so it reads
// without JavaScript; site/wrapped.js only adds slide navigation and the
// "save as PNG" buttons.
//
// Everything here is an aggregate or already public on the Leaderboard tab:
// reviewers by decisions made, senders by named notes (anonymous notes never
// count towards a name), recipients by notes that reached them.

import type { Env } from '../src/config'
import { senderTallies } from '../src/admin'
import { averageReviewSeconds, reviewerTallies } from '../src/notes'
import { waitedDuration } from '../src/reviewers'
import { bestName, isSlackId, lookupNames } from './names'

// --- the numbers ---

export interface WrappedPerson {
  userId: string
  name: string
  total: number
}

export interface WrappedData {
  total: number
  delivered: number
  senders: number
  recipients: number
  fullestInbox: number
  // Of the notes that went out (approved or sent).
  live: number
  anonymous: number
  words: number
  thanks: number
  replies: number
  images: number
  cards: number
  cardPeople: number
  timezones: number
  daily: { day: string; n: number }[]
  busiest: { day: string; n: number } | null
  humanReviews: number
  aiReviews: number
  avgReviewSeconds: number | null
  reviewers: WrappedPerson[]
  topSenders: WrappedPerson[]
  namedSenders: number
  topRecipients: WrappedPerson[]
  generatedAt: string
}

const WRAPPED_TTL_MS = 60_000
const BOARD = 5
const MAX_DAILY = 40
let wrappedCache: { at: number; value: WrappedData } | null = null
let wrappedInFlight: Promise<WrappedData> | null = null

export function clearWrappedCache(): void {
  wrappedCache = null
  wrappedInFlight = null
  avatarCache.clear()
}

export async function wrappedData(env: Env): Promise<WrappedData> {
  if (wrappedCache && Date.now() - wrappedCache.at < WRAPPED_TTL_MS) return wrappedCache.value
  // Everyone who arrives while the numbers are being counted shares that count.
  wrappedInFlight ??= computeWrapped(env)
    .then((value) => {
      wrappedCache = { at: Date.now(), value }
      return value
    })
    .finally(() => {
      wrappedInFlight = null
    })
  return wrappedInFlight
}

// A count that is allowed to be missing: a table an older database does not
// have yet should cost one tile its number, not the whole page.
async function count(env: Env, sql: string, key = 'n'): Promise<number> {
  try {
    const row = await env.DB.prepare(sql).first<Record<string, number>>()
    return Number(row?.[key] ?? 0) || 0
  } catch {
    return 0
  }
}

const LIVE = "demo = 0 AND status IN ('approved', 'sent')"

async function computeWrapped(env: Env): Promise<WrappedData> {
  const db = env.DB
  const statusRows = await db
    .prepare('SELECT status, COUNT(*) AS n FROM notes WHERE demo = 0 GROUP BY status')
    .all<{ status: string; n: number }>()
  const by: Record<string, number> = {}
  let total = 0
  for (const row of statusRows.results ?? []) {
    by[row.status] = Number(row.n)
    total += Number(row.n)
  }
  const [senders, recipients, anonymous, words, thanks, replies, images, cards, cardPeople, timezones, aiReviews] =
    await Promise.all([
      count(env, 'SELECT COUNT(DISTINCT sender_id) AS n FROM notes WHERE demo = 0'),
      count(env, `SELECT COUNT(DISTINCT recipient_id) AS n FROM notes WHERE ${LIVE}`),
      count(env, `SELECT COUNT(*) AS n FROM notes WHERE ${LIVE} AND anonymous = 1`),
      // Spaces + 1 is close enough to a word count, and it runs in the database.
      count(
        env,
        `SELECT SUM(LENGTH(body) - LENGTH(REPLACE(body, ' ', '')) + 1) AS n FROM notes WHERE ${LIVE} AND body <> ''`
      ),
      count(env, 'SELECT COUNT(*) AS n FROM notes WHERE demo = 0 AND thanked_at IS NOT NULL'),
      count(env, `SELECT COUNT(*) AS n FROM notes WHERE ${LIVE} AND reply_to IS NOT NULL`),
      count(env, `SELECT COUNT(*) AS n FROM note_images WHERE note_id IN (SELECT id FROM notes WHERE ${LIVE})`),
      count(env, 'SELECT COUNT(*) AS n FROM card_generations'),
      count(env, 'SELECT COUNT(DISTINCT user_id) AS n FROM card_generations'),
      count(
        env,
        `SELECT COUNT(DISTINCT tz) AS n FROM user_tz WHERE user_id IN (SELECT recipient_id FROM notes WHERE ${LIVE})`
      ),
      count(env, 'SELECT COUNT(*) AS n FROM notes WHERE demo = 0 AND ai_reviewed_at IS NOT NULL'),
    ])
  const fullestInbox = await count(
    env,
    `SELECT COUNT(*) AS n FROM notes WHERE ${LIVE} GROUP BY recipient_id ORDER BY n DESC LIMIT 1`
  )

  // Every day from the first note to the last, gaps included.
  const dailyRows = await db
    .prepare(
      'SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n FROM notes WHERE demo = 0 GROUP BY substr(created_at, 1, 10)'
    )
    .all<{ day: string; n: number }>()
  const perDay = new Map<string, number>()
  for (const row of dailyRows.results ?? []) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(row.day)) perDay.set(row.day, Number(row.n))
  }
  const days = [...perDay.keys()].sort()
  let daily: { day: string; n: number }[] = []
  if (days.length > 0) {
    const first = Date.parse(`${days[0]}T00:00:00Z`)
    const last = Date.parse(`${days[days.length - 1]}T00:00:00Z`)
    for (let t = first; t <= last; t += 86_400_000) {
      const day = new Date(t).toISOString().slice(0, 10)
      daily.push({ day, n: perDay.get(day) ?? 0 })
    }
    daily = daily.slice(-MAX_DAILY)
  }
  let busiest: { day: string; n: number } | null = null
  for (const d of daily) if (d.n > 0 && (!busiest || d.n > busiest.n)) busiest = d

  const [tallies, senderBoard, reviewWait] = await Promise.all([
    reviewerTallies(db),
    senderTallies(db),
    averageReviewSeconds(db, { excludeDemo: true }),
  ])
  const top = senderBoard.slice(0, BOARD)
  // Who got the most notes. Anonymous ones count: a count names no sender.
  // Anyone who has since opted out stays off the board.
  let inboxes: { user_id: string; total: number }[] = []
  try {
    const rows = await db
      .prepare(
        `SELECT recipient_id AS user_id, COUNT(*) AS total, MAX(created_at) AS last_at
         FROM notes
         WHERE ${LIVE} AND recipient_id NOT IN (SELECT user_id FROM people WHERE opted_out = 1)
         GROUP BY recipient_id
         ORDER BY total DESC, last_at DESC
         LIMIT ${BOARD}`
      )
      .all<{ user_id: string; total: number }>()
    inboxes = rows.results ?? []
  } catch {
    // the board shows as empty
  }
  const names = new Map<string, string>()
  const wanted = [...tallies, ...top, ...inboxes].map((t) => t.user_id)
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
    total,
    delivered: by.sent ?? 0,
    senders,
    recipients,
    fullestInbox,
    live: (by.approved ?? 0) + (by.sent ?? 0),
    anonymous,
    words,
    thanks,
    replies,
    images,
    cards,
    cardPeople,
    timezones,
    daily,
    busiest,
    humanReviews: tallies.reduce((n, t) => n + Number(t.total), 0),
    aiReviews,
    avgReviewSeconds: reviewWait.seconds,
    reviewers: tallies.map((t) => ({
      userId: t.user_id,
      name: names.get(t.user_id) || 'a reviewer',
      total: Number(t.total),
    })),
    topSenders: top.map((t) => ({
      userId: t.user_id,
      name: names.get(t.user_id) || 'a sender',
      total: Number(t.total),
    })),
    namedSenders: senderBoard.length,
    topRecipients: inboxes.map((t) => ({
      userId: t.user_id,
      name: names.get(t.user_id) || 'a friend',
      total: Number(t.total),
    })),
    generatedAt: new Date().toISOString(),
  }
}

// --- credits ---

const HOST_SLACK_ID = 'U09A2B4JQ0G'
const FREDDIE_SLACK_ID = 'U078VN0UU2K'
const TRULLE_URL = 'https://www.trulle123.se/en/home/'
const CC_URL = 'https://creativecommons.org/licenses/by-sa/4.0/'

interface Credit {
  name: string
  role: string
  url: string
  slackId?: string
}

function makers(env: Env): Credit[] {
  return [
    { name: 'Jacob Navaratne', role: 'made it', url: 'https://jacob.navaratne.uk/', slackId: env.OWNER_ID },
    { name: 'Freddie Yershon', role: 'made it', url: 'https://yershon.dev/', slackId: FREDDIE_SLACK_ID },
  ]
}

// --- avatars ---
// The PNG export redraws a slide inside an SVG image, which may only use
// pictures it already holds as data. Cachet answers with a redirect to
// Slack's CDN, which the page cannot read across origins, so the avatars on
// this page come through here instead. Only people who are on the page.

const CACHET_AVATAR = 'https://cachet.hackclub.com/users/'
const AVATAR_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const AVATAR_MAX_BYTES = 1_500_000
const AVATAR_HIT_TTL_MS = 6 * 60 * 60_000
const AVATAR_MISS_TTL_MS = 5 * 60_000
const AVATAR_CACHE_MAX = 200

export interface Avatar {
  type: string
  bytes: Uint8Array
}

const avatarCache = new Map<string, { at: number; avatar: Avatar | null }>()

async function onThePage(env: Env, id: string): Promise<boolean> {
  if (id === HOST_SLACK_ID || id === FREDDIE_SLACK_ID || id === env.OWNER_ID) return true
  const data = await wrappedData(env)
  return [...data.reviewers, ...data.topSenders, ...data.topRecipients].some((p) => p.userId === id)
}

export async function wrappedAvatar(env: Env, id: string): Promise<Avatar | null> {
  if (!isSlackId(id) || !(await onThePage(env, id))) return null
  const hit = avatarCache.get(id)
  if (hit && Date.now() - hit.at < (hit.avatar ? AVATAR_HIT_TTL_MS : AVATAR_MISS_TTL_MS)) return hit.avatar
  let avatar: Avatar | null = null
  try {
    const res = await fetch(`${CACHET_AVATAR}${encodeURIComponent(id)}/r`, {
      redirect: 'follow',
      signal: AbortSignal.timeout(6000),
    })
    const type = (res.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
    if (res.ok && AVATAR_TYPES.has(type)) {
      const bytes = new Uint8Array(await res.arrayBuffer())
      if (bytes.length > 0 && bytes.length <= AVATAR_MAX_BYTES) avatar = { type, bytes }
    }
  } catch {
    // no picture: the page shows the person's initial instead
  }
  avatarCache.delete(id)
  avatarCache.set(id, { at: Date.now(), avatar })
  if (avatarCache.size > AVATAR_CACHE_MAX) {
    const oldest = avatarCache.keys().next().value
    if (oldest) avatarCache.delete(oldest)
  }
  return avatar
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

function boardRows(people: WrappedPerson[], label: string): string {
  if (people.length === 0) return `<p class="board-empty">nobody yet.</p>`
  return people
    .map(
      (p, i) =>
        `<li class="board-row"><span class="board-rank">${i + 1}</span>${avatar({ name: p.name, slackId: p.userId })}<span class="board-name">${esc(p.name)}</span><span class="board-total"><b>${num(p.total)}</b><i>${label}</i></span></li>`
    )
    .join('')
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

function dailyChart(d: WrappedData): string {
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

function slideFoot(): string {
  return `<footer class="slide-foot"><span><img src="/site/emoji/xmas-notes.png" alt="">christmas notes · Hack Club · 2026</span><span>card design by <a href="${TRULLE_URL}" target="_blank" rel="noopener">Trulle123</a> · <a href="${CC_URL}" target="_blank" rel="noopener">CC BY-SA 4.0</a></span></footer>`
}

function slide(id: string, label: string, tiles: string): string {
  return `<section class="slide" id="slide-${id}" data-slide="${id}" aria-roledescription="slide" aria-label="${esc(label)}">
      <div class="bento bento-${id}">${tiles}</div>
      ${slideFoot()}
    </section>`
}

export function renderWrappedPage(env: Env, d: WrappedData, assetUrl: (rel: string) => string): string {
  const anonPct = d.live > 0 ? Math.round((d.anonymous / d.live) * 100) : 0
  const wait = d.avgReviewSeconds != null ? waitedDuration(d.avgReviewSeconds * 1000) : '—'
  const host: Credit = {
    name: 'Will Kitch',
    role: '@wkc',
    url: 'https://github.com/glimmercharger',
    slackId: HOST_SLACK_ID,
  }

  const wrap = slide(
    'wrap',
    "That's a wrap",
    `
        <div class="tile art t-cover">
          <img src="/site/card/template-page1-300.jpg" alt="The christmas notes card cover by Trulle123: Merry Christmas and Hacky Holidays, Hack Club 2026, with a cat in a santa hat">
        </div>
        <div class="tile paper t-title">
          <p class="kicker">christmas notes · Hack Club · 2026</p>
          <h1>That&rsquo;s a wrap!</h1>
          <p class="lede">every note is out for delivery. thank you for writing them &mdash; here&rsquo;s how it went.</p>
        </div>
        <div class="tile cover t-notes">
          <p class="label">notes written</p>
          ${big(num(d.total), 220, 420)}
          <p class="sub">by ${num(d.senders)} ${plural(d.senders, 'person', 'people')}, one message at a time.</p>
        </div>
        <div class="tile ink t-delivered">
          <p class="label">delivered</p>
          ${big(num(d.delivered), 120, 290)}
          <p class="sub">at local midnight on 25 December.</p>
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
          <h2>By the numbers</h2>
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
          <p class="sub">give or take a few.</p>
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
          <p class="sub">one tap on the thank-you button.</p>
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
          <p class="sub">midnight, over and over.</p>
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
          <h2>The ones who went all in.</h2>
        </div>
        <div class="tile paper t-senders">
          <div class="tile-head">
            <p class="label">top senders</p>
            <p class="aside">named notes only · ${num(d.namedSenders)} ${plural(d.namedSenders, 'sender', 'senders')}</p>
          </div>
          <ol class="board">${boardRows(d.topSenders, 'notes')}</ol>
        </div>
        <div class="tile ink t-recipients">
          <div class="tile-head">
            <p class="label">top recipients</p>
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
          <p class="sub">from sent to checked.</p>
        </div>
        <div class="tile paper t-ai">
          <p class="label">first-pass checks</p>
          ${big(num(d.aiReviews), 84, 190)}
          <p class="sub">by Hack Club AI.</p>
        </div>`
  )

  const makerRows = makers(env)
    .map(
      (m) =>
        `<li class="maker">${avatar(m)}<span><a class="maker-name" href="${esc(m.url)}" target="_blank" rel="noopener">${esc(m.name)}</a><span class="maker-role">${esc(m.role)}</span></span></li>`
    )
    .join('')

  const credits = slide(
    'credits',
    'Credits',
    `
        <div class="tile paper t-title">
          <p class="kicker">credits</p>
          <h2>Thank you, and goodbye!</h2>
          <p class="lede">christmas notes was made, checked and kept running by these people.</p>
        </div>
        <div class="tile ink t-makers">
          <p class="label">made by</p>
          <ul class="makers">${makerRows}</ul>
        </div>
        <div class="tile cover t-host">
          <p class="label">hosted on Orchard by</p>
          <div class="maker">${avatar(host)}<span><a class="maker-name" href="${esc(host.url)}" target="_blank" rel="noopener">${esc(host.name)}</a><span class="maker-role">${esc(host.role)}</span></span></div>
        </div>
        <div class="tile paper t-wall">
          <div class="tile-head">
            <p class="label">reviewed by</p>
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
          <p class="bye-line">Merry Christmas and Hacky Holidays!</p>
          <p class="sub">inspired by <a href="https://github.com/heygideon/hugs-bot/" target="_blank" rel="noopener">hugs bot</a> by Gideon · faces by Cachet · for the <a href="https://hackclub.com/slack/" target="_blank" rel="noopener">Hack Club Slack</a>.</p>
        </div>`
  )

  const slides = [
    ['wrap', "That's a wrap"],
    ['numbers', 'The numbers'],
    ['boards', 'Leaderboards'],
    ['credits', 'Credits'],
  ] as const
  const dots = slides
    .map(
      ([id, label], i) =>
        `<button type="button" class="w-dot" data-go="${i}" aria-label="Slide ${i + 1}: ${esc(label)}"></button>`
    )
    .join('')
  const saveRow = (id: string) =>
    `<div class="w-save-row"><button type="button" class="w-btn" data-save="${id}">save this slide as a png</button></div>`
  const description = `${num(d.total)} christmas notes written in the Hack Club Slack. the numbers, the leaderboards and the credits.`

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
  <div class="w-actions">
    <button type="button" class="w-btn" id="w-save">save slide as png</button>
    <button type="button" class="w-btn w-btn-quiet" id="w-save-all">save all four</button>
  </div>
</header>
<main class="w-stage" id="w-stage">
  <div class="w-deck" id="w-deck">
    ${wrap}
    ${saveRow('wrap')}
    ${numbers}
    ${saveRow('numbers')}
    ${boards}
    ${saveRow('boards')}
    ${credits}
    ${saveRow('credits')}
  </div>
</main>
<nav class="w-nav" aria-label="Slides">
  <button type="button" class="w-arrow" id="w-prev" aria-label="Previous slide">←</button>
  <div class="w-dots">${dots}</div>
  <button type="button" class="w-arrow" id="w-next" aria-label="Next slide">→</button>
</nav>
<p class="w-status" id="w-status" role="status" aria-live="polite"></p>
<script src="${assetUrl('wrapped.js')}"></script>
</body>
</html>`
}
