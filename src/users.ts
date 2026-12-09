// users.info lookups with a short cache, plus workspace-wide name resolution
// for the recipient field.

import type { Env } from './config'
import { api } from './slack'

export interface SlackUser {
  id: string
  name?: string
  real_name?: string
  deleted?: boolean
  is_bot?: boolean
  is_app_user?: boolean
  tz?: string
  profile?: { display_name?: string; real_name?: string }
}

const USER_TTL_MS = 5 * 60_000
const LIST_TTL_MS = 5 * 60_000

const userCache = new Map<string, { at: number; user: SlackUser | null }>()
let listCache: { at: number; users: SlackUser[] } | null = null

export async function slackUser(env: Env, userId: string): Promise<SlackUser | null> {
  const hit = userCache.get(userId)
  if (hit && Date.now() - hit.at < USER_TTL_MS) return hit.user
  try {
    const data = await api(env, 'users.info', { user: userId })
    const user = (data.user as SlackUser | undefined) ?? null
    userCache.set(userId, { at: Date.now(), user })
    return user
  } catch (err) {
    // Only cache the definitive misses, not transient failures.
    const slackError = (err as { slackError?: string }).slackError
    if (slackError === 'user_not_found' || slackError === 'cant_read_user') {
      userCache.set(userId, { at: Date.now(), user: null })
      return null
    }
    throw err
  }
}

export function displayName(user: SlackUser | null, fallbackId: string): string {
  if (!user) return fallbackId
  const name =
    user.profile?.display_name?.trim() ||
    user.real_name?.trim() ||
    user.name?.trim() ||
    fallbackId
  return name
}

export async function userDisplayName(env: Env, userId: string): Promise<string> {
  return displayName(await slackUser(env, userId), userId)
}

// Timezone from users.info (tz), fallback UTC.
export async function userTz(env: Env, userId: string): Promise<string> {
  try {
    const user = await slackUser(env, userId)
    return user?.tz || 'UTC'
  } catch {
    return 'UTC'
  }
}

async function workspaceUsers(env: Env): Promise<SlackUser[]> {
  if (listCache && Date.now() - listCache.at < LIST_TTL_MS) return listCache.users
  const users: SlackUser[] = []
  let cursor = ''
  do {
    const data = await api(env, 'users.list', { limit: 200, ...(cursor ? { cursor } : {}) })
    users.push(...((data.members as SlackUser[] | undefined) ?? []))
    cursor = data.response_metadata?.next_cursor || ''
  } while (cursor && users.length < 5000)
  listCache = { at: Date.now(), users }
  return users
}

function sendable(user: SlackUser): boolean {
  return !user.deleted && !user.is_bot && !user.is_app_user
}

// Resolve a modal recipient field: an <@U...> mention, a bare user id, or a
// display / real / user name (exact first, then a unique substring match).
export async function resolveRecipient(env: Env, raw: string): Promise<string | null> {
  const input = raw.trim()
  if (!input) return null

  const mention = input.match(/^<@([UW][A-Z0-9]+)(?:\|[^>]*?)?>$/)
  if (mention) {
    const user = await slackUser(env, mention[1] as string).catch(() => null)
    return user && sendable(user) ? user.id : null
  }

  if (/^[UW][A-Z0-9]{8,}$/.test(input)) {
    const user = await slackUser(env, input).catch(() => null)
    return user && sendable(user) ? user.id : null
  }

  const users = await workspaceUsers(env)
  const needle = input.replace(/^@/, '').toLowerCase()
  const candidates = users.filter(sendable)
  const exact = candidates.filter((u) =>
    [displayName(u, u.id), u.name, u.real_name].some(
      (n) => n && n.trim().toLowerCase() === needle
    )
  )
  if (exact.length > 0) return (exact[0] as SlackUser).id
  const loose = candidates.filter((u) => displayName(u, u.id).toLowerCase().includes(needle))
  return loose.length === 1 ? (loose[0] as SlackUser).id : null
}
