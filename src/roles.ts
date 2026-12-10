// Roles. Owner is OWNER_ID and always admin. Admins live in people.is_admin.
// Reviewers are the live membership of REVIEW_CHANNEL_ID: inviting someone to
// that channel grants, kicking revokes. Nothing else stores reviewer state.

import type { Env } from './config'
import type { Person } from './people'
import { api } from './slack'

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

export function clearReviewerCache(): void {
  reviewerCache.clear()
}

export async function isReviewer(env: Env, userId: string): Promise<boolean> {
  const hit = reviewerCache.get(userId)
  if (hit && Date.now() - hit.at < REVIEWER_TTL_MS) return hit.ok
  let cursor = ''
  do {
    const data = await api(env, 'conversations.members', {
      channel: env.REVIEW_CHANNEL_ID,
      limit: 200,
      ...(cursor ? { cursor } : {}),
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
