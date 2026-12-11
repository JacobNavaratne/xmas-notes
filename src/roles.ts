// Roles. Owner is OWNER_ID and always admin. Admins live in people.is_admin.
// Reviewers are the live membership of REVIEW_CHANNEL_ID: inviting someone to
// that channel grants, kicking revokes. Nothing else stores reviewer state.

import type { Env } from './config'
import type { Person } from './people'
import { apiGet } from './slack'

export function isOwner(env: Env, userId: string): boolean {
  return userId === env.OWNER_ID
}

export function isAdmin(env: Env, person: Person): boolean {
  return person.is_admin === 1 || isOwner(env, person.user_id)
}

// Membership is checked against the channel, cached for a minute so a busy
// review session does not paginate the member list on every click.
const reviewerCache = new Map<string, { at: number; ok: boolean }>()
const REVIEWER_TTL_MS = 60_000

let listCache: { at: number; ids: string[] } | null = null
const REVIEWER_LIST_TTL_MS = 60_000

export function clearReviewerCache(): void {
  reviewerCache.clear()
  listCache = null
}

// Everyone who can review: the live channel membership plus every admin.
export async function listReviewers(env: Env, db: D1Database): Promise<string[]> {
  if (listCache && Date.now() - listCache.at < REVIEWER_LIST_TTL_MS) return listCache.ids
  const ids = new Set<string>()
  let cursor = ''
  do {
    const data = await apiGet(env, 'conversations.members', {
      channel: env.REVIEW_CHANNEL_ID,
      limit: 200,
      cursor: cursor || undefined,
    })
    for (const id of (data.members as string[] | undefined) ?? []) ids.add(id)
    cursor = data.response_metadata?.next_cursor || ''
  } while (cursor)
  const admins = await db
    .prepare('SELECT user_id FROM people WHERE is_admin = 1')
    .all<{ user_id: string }>()
  for (const row of admins.results ?? []) ids.add(row.user_id)
  ids.add(env.OWNER_ID)
  const list = [...ids]
  listCache = { at: Date.now(), ids: list }
  return list
}

export async function isReviewer(env: Env, userId: string): Promise<boolean> {
  const hit = reviewerCache.get(userId)
  if (hit && Date.now() - hit.at < REVIEWER_TTL_MS) return hit.ok
  let cursor = ''
  do {
    const data = await apiGet(env, 'conversations.members', {
      channel: env.REVIEW_CHANNEL_ID,
      limit: 200,
      cursor: cursor || undefined,
    })
    const members = data.members as string[] | undefined
    if (members?.includes(userId)) {
      reviewerCache.set(userId, { at: Date.now(), ok: true })
      return true
    }
    cursor = data.response_metadata?.next_cursor || ''
  } while (cursor)
  reviewerCache.set(userId, { at: Date.now(), ok: false })
  return false
}

// Admins can do everything a reviewer can do.
export async function canReview(env: Env, person: Person): Promise<boolean> {
  if (isAdmin(env, person)) return true
  return isReviewer(env, person.user_id)
}
