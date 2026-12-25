// Slack names for the website. The user_names table is only ever partly filled,
// so ids it does not know are looked up with users.info and remembered there.
//
// Lookups are deliberately paced: delivery uses users.info too (timezones), so
// the website must never eat the whole rate limit. A caller waits a short
// budget at most; whatever is not back by then finishes in the background and
// shows up on the next load.

import type { Env } from '../src/config'
import { displayName, slackUser } from '../src/users'

export interface Names {
  name: string
  display: string
  real: string
}

const PER_MINUTE = 40
// Tokens background lookups leave behind for someone waiting on their card.
const URGENT_RESERVE = 10
const CONCURRENCY = 4
const MISS_TTL_MS = 5 * 60_000
const HIT_TTL_MS = 60 * 60_000
const MAX_CACHE = 20_000
const MAX_QUEUE = 5_000

// Requires a digit so an all-caps display name is not mistaken for an id.
const SLACK_ID_RE = /^[UW](?=[A-Z0-9]*\d)[A-Z0-9]{8,}$/

interface Job {
  env: Env
  id: string
  urgent: boolean
  promise: Promise<void>
  done: () => void
}

const cache = new Map<string, { at: number; names: Names | null }>()
const jobs = new Map<string, Job>()
const queue: Job[] = []
let active = 0
let tokens = PER_MINUTE
let refilledAt = Date.now()
let pausedUntil = 0
let timer: ReturnType<typeof setTimeout> | null = null

export function clearNameCache(): void {
  cache.clear()
  for (const job of jobs.values()) job.done()
  jobs.clear()
  queue.length = 0
  tokens = PER_MINUTE
  refilledAt = Date.now()
  pausedUntil = 0
  if (timer) clearTimeout(timer)
  timer = null
}

export function isSlackId(value: string): boolean {
  return SLACK_ID_RE.test(value)
}

export function bestName(n: Names | null | undefined): string {
  return n?.display?.trim() || n?.real?.trim() || n?.name?.trim() || ''
}

function remember(id: string, names: Names | null): void {
  cache.delete(id)
  cache.set(id, { at: Date.now(), names })
  if (cache.size > MAX_CACHE) {
    const oldest = cache.keys().next().value
    if (oldest) cache.delete(oldest)
  }
}

function fresh(id: string): { names: Names | null } | null {
  const hit = cache.get(id)
  if (!hit) return null
  return Date.now() - hit.at < (hit.names ? HIT_TTL_MS : MISS_TTL_MS) ? hit : null
}

async function fetchOne(env: Env, id: string): Promise<void> {
  try {
    const user = await slackUser(env, id)
    const shown = user ? displayName(user, id) : ''
    if (!user || shown.startsWith('<@')) {
      remember(id, null)
      return
    }
    const names: Names = {
      name: user.name?.trim() ?? '',
      display: user.profile?.display_name?.trim() ?? '',
      real: (user.real_name || user.profile?.real_name || '').trim(),
    }
    remember(id, names)
    // bot = 2 marks a row cached by the website. The bot's recipient matcher
    // only reads bot = 0 rows and treats a lone partial match as the answer,
    // which would be wrong against this partial set of people.
    await env.DB
      .prepare(
        `INSERT INTO user_names (user_id, name, display, real, bot, deleted) VALUES (?1, ?2, ?3, ?4, 2, ?5)
         ON CONFLICT(user_id) DO UPDATE SET name = excluded.name, display = excluded.display, real = excluded.real`
      )
      .bind(id, names.name, names.display, names.real, user.deleted ? 1 : 0)
      .run()
      .catch(() => {})
  } catch (err) {
    const { retryAfter, slackError } = err as { retryAfter?: number; slackError?: string }
    if (slackError === 'http_429' || slackError === 'ratelimited') {
      pausedUntil = Date.now() + (retryAfter ?? 30) * 1000
    }
    remember(id, null)
  }
}

function pump(): void {
  const now = Date.now()
  // Never a negative refill: a wall clock that steps backwards must not drain
  // the bucket and stall every lookup behind it.
  const elapsed = Math.max(0, now - refilledAt)
  tokens = Math.min(PER_MINUTE, tokens + (elapsed / 60_000) * PER_MINUTE)
  refilledAt = now
  while (queue.length > 0 && active < CONCURRENCY) {
    const job = queue[0] as Job
    if (now < pausedUntil || tokens < (job.urgent ? 1 : 1 + URGENT_RESERVE)) {
      if (!timer) {
        timer = setTimeout(
          () => {
            timer = null
            pump()
          },
          Math.max(pausedUntil - now, 60_000 / PER_MINUTE)
        )
        // A pending refill must not keep the process alive on shutdown.
        ;(timer as { unref?: () => void }).unref?.()
      }
      return
    }
    queue.shift()
    tokens -= 1
    active++
    void fetchOne(job.env, job.id).finally(() => {
      active--
      jobs.delete(job.id)
      job.done()
      pump()
    })
  }
}

function enqueue(env: Env, id: string, urgent: boolean): Promise<void> | null {
  const existing = jobs.get(id)
  if (existing) {
    if (urgent && !existing.urgent) {
      existing.urgent = true
      const at = queue.indexOf(existing)
      if (at > 0) {
        queue.splice(at, 1)
        queue.unshift(existing)
      }
    }
    return existing.promise
  }
  if (!urgent && queue.length >= MAX_QUEUE) return null
  let done = () => {}
  const promise = new Promise<void>((resolve) => {
    done = resolve
  })
  const job: Job = { env, id, urgent, promise, done }
  jobs.set(id, job)
  if (urgent) queue.unshift(job)
  else queue.push(job)
  return promise
}

async function readStored(env: Env, ids: string[]): Promise<void> {
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500)
    try {
      const rows = await env.DB
        .prepare(
          `SELECT user_id, name, display, real FROM user_names WHERE user_id IN (${chunk.map((_, n) => `?${n + 1}`).join(', ')})`
        )
        .bind(...chunk)
        .all<Names & { user_id: string }>()
      for (const row of rows.results ?? []) {
        if (row.user_id && bestName(row)) remember(row.user_id, row)
      }
    } catch {
      // the Slack lookup below still works without the table
    }
  }
}

/** Names for whichever of these Slack ids can be resolved within the budget. */
export async function lookupNames(
  env: Env,
  ids: Iterable<string>,
  opts: { budgetMs?: number; urgent?: boolean } = {}
): Promise<Map<string, Names>> {
  const wanted = [...new Set(ids)].filter(isSlackId)
  const out = new Map<string, Names>()
  if (wanted.length === 0) return out
  const unknown = wanted.filter((id) => !fresh(id)?.names)
  if (unknown.length > 0) await readStored(env, unknown)
  if (env.SLACK_BOT_TOKEN) {
    const waits: Promise<void>[] = []
    // Urgent jobs go to the front one by one, so add them last-first.
    const missing = wanted.filter((id) => !fresh(id))
    if (opts.urgent) missing.reverse()
    for (const id of missing) {
      const wait = enqueue(env, id, Boolean(opts.urgent))
      if (wait) waits.push(wait)
    }
    if (waits.length > 0) {
      pump()
      let stop: ReturnType<typeof setTimeout> | undefined
      await Promise.race([
        Promise.all(waits),
        new Promise<void>((resolve) => {
          stop = setTimeout(resolve, opts.budgetMs ?? 1500)
        }),
      ])
      clearTimeout(stop)
    }
  }
  for (const id of wanted) {
    const names = cache.get(id)?.names
    if (names) out.set(id, names)
  }
  return out
}
