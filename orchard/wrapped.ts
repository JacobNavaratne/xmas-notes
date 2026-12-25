// Christmas Notes Wrapped: aggregate, public, live-updating stats plus
// personal stats for whoever is signed in. No note bodies or private content
// ever leaves this module — only counts, names on the public leaderboards,
// aggregate emoji usage and a signed-in person's own numbers.

import type { Env } from '../src/config'
import { reviewerTallies } from '../src/notes'
import { bestName, lookupNames } from './names'

export interface WrappedEmoji {
  key: string
  kind: 'custom' | 'unicode'
  name?: string
  char?: string
  count: number
}

export interface WrappedPublicStats {
  generatedAt: string
  totals: {
    notesWritten: number
    notesDelivered: number
    notesPending: number
    notesRejected: number
    notesWithdrawn: number
    notesHeld: number
    notesCancelled: number
    deliveredToday: number
    senders: number
    recipients: number
    deliveredRecipients: number
    anonymousWritten: number
    anonymousDelivered: number
    anonymousPercent: number
    bulkWritten: number
    bulkDelivered: number
    repliesWritten: number
    repliesDelivered: number
    thankYous: number
    wishBacks: number
    notesWithImages: number
    images: number
    cardsGenerated: number
    cardMakers: number
  }
  writing: {
    countedNotes: number
    averageCharacters: number
    averageWords: number
    longestNote: number
    totalCharacters: number
    notesWithEmoji: number
    emojiPercent: number
    totalEmojis: number
    averageEmojis: number
    topEmojis: WrappedEmoji[]
    topUnicode: WrappedEmoji[]
  }
  cards: {
    generated: number
    makers: number
    topStyles: { style: string; count: number }[]
  }
  moments: {
    busiestDay: { day: string; count: number } | null
    busiestHourUtc: { hour: string; count: number } | null
    timeline: { day: string; count: number }[]
  }
  topRecipients: { userId: string; name: string; total: number }[]
  topSenders: { userId: string; name: string; total: number }[]
  topReviewers: {
    userId: string
    name: string
    total: number
    approved: number
    rejected: number
  }[]
}

export interface WrappedPersonalStats {
  userId: string
  name: string
  notesWritten: number
  notesDelivered: number
  notesReceived: number
  anonymousSent: number
  anonymousReceived: number
  peopleWrittenTo: number
  peopleReceivedFrom: number
  thankYousReceived: number
  thankYousGiven: number
  wishBacksReceived: number
  wishBacksGiven: number
  repliesSent: number
  repliesReceived: number
  cardsGenerated: number
  waitingNotes: number
  charactersWritten: number
  averageCharacters: number
  emojisUsed: number
  averageEmojis: number
  topEmojis: WrappedEmoji[]
}

const number = (value: unknown): number => {
  const n = Number(value ?? 0)
  return Number.isFinite(n) ? n : 0
}

const SHORTCODE_RE = /:([a-zA-Z0-9_+-]+):/g
const UNICODE_EMOJI_RE =
  /\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*/gu

function tallyEmojis(bodies: string[]): {
  totalEmojis: number
  notesWithEmoji: number
  topEmojis: WrappedEmoji[]
  topUnicode: WrappedEmoji[]
} {
  const custom = new Map<string, number>()
  const unicode = new Map<string, number>()
  let totalEmojis = 0
  let notesWithEmoji = 0
  for (const body of bodies) {
    let inNote = 0
    for (const match of String(body ?? '').matchAll(SHORTCODE_RE)) {
      const name = String(match[1] ?? '').toLowerCase()
      if (!name) continue
      custom.set(name, (custom.get(name) ?? 0) + 1)
      inNote++
    }
    for (const match of String(body ?? '').matchAll(UNICODE_EMOJI_RE)) {
      const char = match[0]
      unicode.set(char, (unicode.get(char) ?? 0) + 1)
      inNote++
    }
    if (inNote > 0) notesWithEmoji++
    totalEmojis += inNote
  }
  const combined: WrappedEmoji[] = [
    ...[...custom.entries()].map(([name, count]) => ({
      key: `:${name}:`,
      kind: 'custom' as const,
      name,
      count,
    })),
    ...[...unicode.entries()].map(([char, count]) => ({
      key: char,
      kind: 'unicode' as const,
      char,
      count,
    })),
  ].sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
  const topUnicode = [...unicode.entries()]
    .map(([char, count]) => ({
      key: char,
      kind: 'unicode' as const,
      char,
      count,
    }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
    .slice(0, 6)
  return { totalEmojis, notesWithEmoji, topEmojis: combined.slice(0, 12), topUnicode }
}

async function resolveNames(env: Env, ids: string[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter(Boolean))]
  const out = new Map<string, string>()
  if (wanted.length === 0) return out
  try {
    const rows = await env.DB
      .prepare(
        `SELECT user_id, name, display, real FROM user_names
         WHERE user_id IN (${wanted.map((_, i) => `?${i + 1}`).join(', ')})`
      )
      .bind(...wanted)
      .all<{ user_id: string; name?: string; display?: string; real?: string }>()
    for (const row of rows.results ?? []) {
      const name = row.display?.trim() || row.real?.trim() || row.name?.trim() || ''
      if (name) out.set(row.user_id, name)
    }
  } catch {
    // fall through to users.info lookup
  }
  const missing = wanted.filter((id) => !out.has(id))
  if (missing.length > 0 && env.SLACK_BOT_TOKEN) {
    const found = await lookupNames(env, missing, { urgent: false, budgetMs: 1500 }).catch(
      () => new Map()
    )
    for (const [id, names] of found) {
      const name = bestName(names)
      if (name) out.set(id, name)
    }
  }
  for (const id of wanted) {
    if (!out.has(id)) out.set(id, 'someone')
  }
  return out
}

const WRAPPED_TTL_MS = 15_000
let wrappedCache: { at: number; value: WrappedPublicStats } | null = null
let wrappedInFlight: Promise<WrappedPublicStats> | null = null

export function clearWrappedCache(): void {
  wrappedCache = null
  wrappedInFlight = null
}

export async function wrappedPublicStats(env: Env): Promise<WrappedPublicStats> {
  if (wrappedCache && Date.now() - wrappedCache.at < WRAPPED_TTL_MS) return wrappedCache.value
  wrappedInFlight ??= computeWrappedPublicStats(env)
    .then((value) => {
      wrappedCache = { at: Date.now(), value }
      return value
    })
    .finally(() => {
      wrappedInFlight = null
    })
  return wrappedInFlight
}

async function computeWrappedPublicStats(env: Env): Promise<WrappedPublicStats> {
  const db = env.DB
  const todayStart = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`
  const [
    statusRows,
    aggregate,
    delivered,
    deliveredToday,
    imageRow,
    cardTotals,
    cardOptions,
    topRecipientsRows,
    topSendersRows,
    dayRows,
    hourRows,
    bodyRows,
    reviewerRows,
  ] = await Promise.all([
    db
      .prepare('SELECT status, COUNT(*) AS n FROM notes WHERE demo = 0 GROUP BY status')
      .all<{ status: string; n: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS notes_written,
                COUNT(DISTINCT sender_id) AS senders,
                COUNT(DISTINCT recipient_id) AS recipients,
                SUM(CASE WHEN anonymous = 1 THEN 1 ELSE 0 END) AS anonymous_written,
                SUM(CASE WHEN bulk_group IS NOT NULL THEN 1 ELSE 0 END) AS bulk_written,
                SUM(CASE WHEN reply_to IS NOT NULL THEN 1 ELSE 0 END) AS replies_written
         FROM notes WHERE demo = 0`
      )
      .first<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT COUNT(*) AS n,
                COUNT(DISTINCT recipient_id) AS recipients,
                SUM(CASE WHEN anonymous = 1 THEN 1 ELSE 0 END) AS anonymous,
                SUM(CASE WHEN bulk_group IS NOT NULL THEN 1 ELSE 0 END) AS bulk,
                SUM(CASE WHEN reply_to IS NOT NULL THEN 1 ELSE 0 END) AS replies,
                SUM(CASE WHEN thanked_at IS NOT NULL THEN 1 ELSE 0 END) AS thanks,
                SUM(CASE WHEN wish_back_at IS NOT NULL THEN 1 ELSE 0 END) AS wishes
         FROM notes WHERE demo = 0 AND status = 'sent'`
      )
      .first<Record<string, unknown>>(),
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM notes WHERE demo = 0 AND status = 'sent' AND sent_at >= ?1"
      )
      .bind(todayStart)
      .first<{ n: number }>(),
    db
      .prepare(
        `SELECT COUNT(*) AS images, COUNT(DISTINCT i.note_id) AS notes
         FROM note_images i JOIN notes n ON n.id = i.note_id WHERE n.demo = 0`
      )
      .first<Record<string, unknown>>(),
    db
      .prepare('SELECT COUNT(*) AS n, COUNT(DISTINCT user_id) AS makers FROM card_generations')
      .first<{ n: number; makers: number }>(),
    db
      .prepare('SELECT options_json FROM card_generations ORDER BY id DESC LIMIT 1000')
      .all<{ options_json: string }>(),
    db
      .prepare(
        `SELECT n.recipient_id AS user_id, COUNT(*) AS total
         FROM notes n LEFT JOIN people p ON p.user_id = n.recipient_id
         WHERE n.demo = 0 AND n.status = 'sent' AND n.reply_to IS NULL
           AND COALESCE(p.opted_out, 0) = 0
         GROUP BY n.recipient_id
         ORDER BY total DESC, n.recipient_id
         LIMIT 10`
      )
      .all<{ user_id: string; total: number }>(),
    db
      .prepare(
        `SELECT sender_id AS user_id, COUNT(*) AS total
         FROM notes
         WHERE demo = 0 AND anonymous = 0 AND reply_to IS NULL
           AND status IN ('pending', 'approved', 'sent')
         GROUP BY sender_id
         ORDER BY total DESC, sender_id
         LIMIT 10`
      )
      .all<{ user_id: string; total: number }>(),
    db
      .prepare(
        `SELECT substr(created_at, 1, 10) AS day, COUNT(*) AS n
         FROM notes WHERE demo = 0
         GROUP BY substr(created_at, 1, 10)
         ORDER BY day ASC`
      )
      .all<{ day: string; n: number }>(),
    db
      .prepare(
        `SELECT substr(created_at, 12, 2) AS hour, COUNT(*) AS n
         FROM notes WHERE demo = 0
         GROUP BY substr(created_at, 12, 2)
         ORDER BY n DESC, hour ASC
         LIMIT 1`
      )
      .all<{ hour: string; n: number }>(),
    db
      .prepare("SELECT body FROM notes WHERE demo = 0 AND status = 'sent' AND body <> ''")
      .all<{ body: string }>(),
    reviewerTallies(db),
  ])

  const statusCounts: Record<string, number> = {}
  for (const row of statusRows.results ?? []) statusCounts[row.status] = number(row.n)
  const totals = aggregate ?? {}
  const deliveredRow = delivered ?? {}

  const bodies = (bodyRows.results ?? []).map((r) => String(r.body ?? ''))
  let totalCharacters = 0
  let totalWords = 0
  let longestNote = 0
  for (const body of bodies) {
    totalCharacters += body.length
    const trimmed = body.trim()
    totalWords += trimmed ? trimmed.split(/\s+/).length : 0
    if (body.length > longestNote) longestNote = body.length
  }
  const countedNotes = bodies.length
  const emoji = tallyEmojis(bodies)
  const styleCounts = new Map<string, number>()
  for (const row of cardOptions.results ?? []) {
    try {
      const opts = JSON.parse(row.options_json || '{}') as Record<string, unknown>
      const style = String(opts.style || 'classic')
      styleCounts.set(style, (styleCounts.get(style) ?? 0) + 1)
    } catch {
      // ignore malformed legacy options
    }
  }
  const topStyles = [...styleCounts.entries()]
    .map(([style, count]) => ({ style, count }))
    .sort((a, b) => b.count - a.count || a.style.localeCompare(b.style))
    .slice(0, 3)

  const topRecipientsRaw = (topRecipientsRows.results ?? []).map((r) => ({
    userId: String(r.user_id ?? ''),
    total: number(r.total),
  }))
  const topSendersRaw = (topSendersRows.results ?? []).map((r) => ({
    userId: String(r.user_id ?? ''),
    total: number(r.total),
  }))
  const topReviewersRaw = reviewerRows.slice(0, 10).map((r) => ({
    userId: r.user_id,
    total: number(r.total),
    approved: number(r.approved),
    rejected: number(r.rejected),
  }))
  const names = await resolveNames(env, [
    ...topRecipientsRaw.map((r) => r.userId),
    ...topSendersRaw.map((r) => r.userId),
    ...topReviewersRaw.map((r) => r.userId),
  ])
  const topRecipients = topRecipientsRaw.map((r) => ({
    ...r,
    name: names.get(r.userId) || 'someone',
  }))
  const topSenders = topSendersRaw.map((r) => ({
    ...r,
    name: names.get(r.userId) || 'someone',
  }))
  const topReviewers = topReviewersRaw.map((r) => ({
    ...r,
    name: names.get(r.userId) || 'someone',
  }))

  const timelineRaw = (dayRows.results ?? []).map((r) => ({
    day: String(r.day ?? ''),
    count: number(r.n),
  }))
  const busiestDayRun = [...timelineRaw].sort(
    (a, b) => b.count - a.count || a.day.localeCompare(b.day)
  )[0]
  const busiestDay = busiestDayRun ? { day: busiestDayRun.day, count: busiestDayRun.count } : null
  const hourRun = (hourRows.results ?? [])[0]
  const busiestHourUtc = hourRun
    ? { hour: String(hourRun.hour ?? ''), count: number(hourRun.n) }
    : null

  const notesDelivered = number(deliveredRow.n)
  const anonymousDelivered = number(deliveredRow.anonymous)
  const totalNotes = number(totals.notes_written)

  return {
    generatedAt: new Date().toISOString(),
    totals: {
      notesWritten: totalNotes,
      notesDelivered,
      notesPending: (statusCounts.pending ?? 0) + (statusCounts.approved ?? 0),
      notesRejected: statusCounts.rejected ?? 0,
      notesWithdrawn: statusCounts.withdrawn ?? 0,
      notesHeld: statusCounts.held ?? 0,
      notesCancelled: statusCounts.cancelled ?? 0,
      deliveredToday: number(deliveredToday?.n),
      senders: number(totals.senders),
      recipients: number(totals.recipients),
      deliveredRecipients: number(deliveredRow.recipients),
      anonymousWritten: number(totals.anonymous_written),
      anonymousDelivered,
      anonymousPercent: notesDelivered > 0 ? (anonymousDelivered / notesDelivered) * 100 : 0,
      bulkWritten: number(totals.bulk_written),
      bulkDelivered: number(deliveredRow.bulk),
      repliesWritten: number(totals.replies_written),
      repliesDelivered: number(deliveredRow.replies),
      thankYous: number(deliveredRow.thanks),
      wishBacks: number(deliveredRow.wishes),
      notesWithImages: number(imageRow?.notes),
      images: number(imageRow?.images),
      cardsGenerated: number(cardTotals?.n),
      cardMakers: number(cardTotals?.makers),
    },
    writing: {
      countedNotes,
      averageCharacters: countedNotes > 0 ? totalCharacters / countedNotes : 0,
      averageWords: countedNotes > 0 ? totalWords / countedNotes : 0,
      longestNote,
      totalCharacters,
      notesWithEmoji: emoji.notesWithEmoji,
      emojiPercent: countedNotes > 0 ? (emoji.notesWithEmoji / countedNotes) * 100 : 0,
      totalEmojis: emoji.totalEmojis,
      averageEmojis: countedNotes > 0 ? emoji.totalEmojis / countedNotes : 0,
      topEmojis: emoji.topEmojis,
      topUnicode: emoji.topUnicode,
    },
    cards: {
      generated: number(cardTotals?.n),
      makers: number(cardTotals?.makers),
      topStyles,
    },
    moments: {
      busiestDay,
      busiestHourUtc,
      timeline: timelineRaw,
    },
    topRecipients,
    topSenders,
    topReviewers,
  }
}

export async function wrappedPersonalStats(
  env: Env,
  userId: string
): Promise<WrappedPersonalStats> {
  const db = env.DB
  const [sent, received, waiting, cards, bodyRows, userName] = await Promise.all([
    db
      .prepare(
        // A reply is an answer to a note, not a note: it has its own count
        // and stays out of every "notes" number, the same as on the public
        // leaderboards, so the two can never disagree.
        `SELECT SUM(CASE WHEN reply_to IS NULL THEN 1 ELSE 0 END) AS total,
                SUM(CASE WHEN reply_to IS NULL AND status = 'sent' THEN 1 ELSE 0 END) AS delivered,
                SUM(CASE WHEN reply_to IS NULL AND anonymous = 1 THEN 1 ELSE 0 END) AS anonymous,
                SUM(CASE WHEN thanked_at IS NOT NULL THEN 1 ELSE 0 END) AS thanks_received,
                SUM(CASE WHEN wish_back_at IS NOT NULL THEN 1 ELSE 0 END) AS wishes_received,
                SUM(CASE WHEN reply_to IS NOT NULL THEN 1 ELSE 0 END) AS replies_sent,
                COALESCE(SUM(CASE WHEN reply_to IS NULL THEN length(body) ELSE 0 END), 0) AS total_chars,
                COUNT(DISTINCT CASE WHEN reply_to IS NULL THEN recipient_id END) AS people_written_to
         FROM notes
         WHERE sender_id = ?1 AND demo = 0 AND status IN ('pending', 'approved', 'sent')`
      )
      .bind(userId)
      .first<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT SUM(CASE WHEN reply_to IS NULL THEN 1 ELSE 0 END) AS total,
                SUM(CASE WHEN reply_to IS NULL AND anonymous = 1 THEN 1 ELSE 0 END) AS anonymous,
                SUM(CASE WHEN thanked_at IS NOT NULL THEN 1 ELSE 0 END) AS thanks_given,
                SUM(CASE WHEN wish_back_at IS NOT NULL THEN 1 ELSE 0 END) AS wishes_given,
                SUM(CASE WHEN reply_to IS NOT NULL THEN 1 ELSE 0 END) AS replies_received,
                COUNT(DISTINCT CASE WHEN reply_to IS NULL THEN sender_id END) AS people_from
         FROM notes
         WHERE recipient_id = ?1 AND demo = 0 AND status = 'sent'`
      )
      .bind(userId)
      .first<Record<string, unknown>>(),
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM notes WHERE recipient_id = ?1 AND demo = 0 AND status = 'approved' AND reply_to IS NULL"
      )
      .bind(userId)
      .first<{ n: number }>(),
    db
      .prepare('SELECT COUNT(*) AS n FROM card_generations WHERE user_id = ?1')
      .bind(userId)
      .first<{ n: number }>(),
    db
      .prepare(
        `SELECT body FROM notes
         WHERE sender_id = ?1 AND demo = 0 AND reply_to IS NULL
           AND status IN ('pending', 'approved', 'sent') AND body <> ''`
      )
      .bind(userId)
      .all<{ body: string }>(),
    db
      .prepare('SELECT name, display, real FROM user_names WHERE user_id = ?1')
      .bind(userId)
      .first<{ name?: string; display?: string; real?: string }>()
      .catch(() => null),
  ])

  const sentRow = sent ?? {}
  const receivedRow = received ?? {}
  const bodies = (bodyRows.results ?? []).map((r) => String(r.body ?? ''))
  const emoji = tallyEmojis(bodies)
  const notesWritten = number(sentRow.total)
  const notesReceived = number(receivedRow.total)

  let name =
    String(userName?.display ?? '').trim() ||
    String(userName?.real ?? '').trim() ||
    String(userName?.name ?? '').trim()
  if (!name) {
    const found = await lookupNames(env, [userId], { urgent: true, budgetMs: 1500 }).catch(
      () => new Map()
    )
    name = bestName(found.get(userId)) || 'you'
  }

  return {
    userId,
    name,
    notesWritten,
    notesDelivered: number(sentRow.delivered),
    notesReceived,
    anonymousSent: number(sentRow.anonymous),
    anonymousReceived: number(receivedRow.anonymous),
    peopleWrittenTo: number(sentRow.people_written_to),
    peopleReceivedFrom: number(receivedRow.people_from),
    thankYousReceived: number(sentRow.thanks_received),
    thankYousGiven: number(receivedRow.thanks_given),
    wishBacksReceived: number(sentRow.wishes_received),
    wishBacksGiven: number(receivedRow.wishes_given),
    repliesSent: number(sentRow.replies_sent),
    repliesReceived: number(receivedRow.replies_received),
    cardsGenerated: number(cards?.n),
    waitingNotes: number(waiting?.n),
    charactersWritten: number(sentRow.total_chars),
    averageCharacters: notesWritten > 0 ? number(sentRow.total_chars) / notesWritten : 0,
    emojisUsed: emoji.totalEmojis,
    averageEmojis: bodies.length > 0 ? emoji.totalEmojis / bodies.length : 0,
    topEmojis: emoji.topEmojis.slice(0, 6),
  }
}
