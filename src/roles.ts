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

// Live check, every time: membership of the review channel.
export async function isReviewer(env: Env, userId: string): Promise<boolean> {
  let cursor = ''
  do {
    const data = await api(env, 'conversations.members', {
      channel: env.REVIEW_CHANNEL_ID,
      limit: 200,
      ...(cursor ? { cursor } : {}),
    })
    const members = data.members as string[] | undefined
    if (members?.includes(userId)) return true
    cursor = data.response_metadata?.next_cursor || ''
  } while (cursor)
  return false
}

// Admins can do everything a reviewer can do.
export async function canReview(env: Env, person: Person): Promise<boolean> {
  if (isAdmin(env, person)) return true
  return isReviewer(env, person.user_id)
}
