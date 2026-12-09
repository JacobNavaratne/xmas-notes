import { nowIso } from './config'

export interface Person {
  user_id: string
  first_seen: string
  opted_out: number
  opted_out_at: string | null
  banned: number
  banned_at: string | null
  banned_by: string | null
  banned_reason: string | null
  is_admin: number
}

export async function getPerson(db: D1Database, userId: string): Promise<Person | null> {
  return db.prepare('SELECT * FROM people WHERE user_id = ?1').bind(userId).first<Person>()
}

// First contact: insert if missing, report whether this was their first sighting.
export async function ensurePerson(
  db: D1Database,
  userId: string
): Promise<{ person: Person; created: boolean }> {
  const existing = await getPerson(db, userId)
  if (existing) return { person: existing, created: false }
  await db
    .prepare('INSERT INTO people (user_id, first_seen) VALUES (?1, ?2) ON CONFLICT(user_id) DO NOTHING')
    .bind(userId, nowIso())
    .run()
  const person = await getPerson(db, userId)
  if (!person) throw new Error(`could not create person ${userId}`)
  return { person, created: true }
}

export async function setOptedOut(
  db: D1Database,
  userId: string,
  on: boolean
): Promise<void> {
  await db
    .prepare('UPDATE people SET opted_out = ?2, opted_out_at = ?3 WHERE user_id = ?1')
    .bind(userId, on ? 1 : 0, on ? nowIso() : null)
    .run()
}

export async function setBanned(
  db: D1Database,
  userId: string,
  bannedBy: string,
  reason: string
): Promise<void> {
  await db
    .prepare(
      'UPDATE people SET banned = 1, banned_at = ?2, banned_by = ?3, banned_reason = ?4 WHERE user_id = ?1'
    )
    .bind(userId, nowIso(), bannedBy, reason)
    .run()
}

export async function clearBan(db: D1Database, userId: string): Promise<void> {
  await db
    .prepare(
      'UPDATE people SET banned = 0, banned_at = NULL, banned_by = NULL, banned_reason = NULL WHERE user_id = ?1'
    )
    .bind(userId)
    .run()
}

export async function setIsAdmin(db: D1Database, userId: string, on: boolean): Promise<void> {
  await db
    .prepare('UPDATE people SET is_admin = ?2 WHERE user_id = ?1')
    .bind(userId, on ? 1 : 0)
    .run()
}

export async function listBanned(db: D1Database): Promise<Person[]> {
  const rows = await db
    .prepare('SELECT * FROM people WHERE banned = 1 ORDER BY banned_at DESC')
    .all<Person>()
  return rows.results ?? []
}

export async function countOptedOut(db: D1Database): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS n FROM people WHERE opted_out = 1')
    .first<{ n: number }>()
  return row?.n ?? 0
}

export async function countAdmins(db: D1Database): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS n FROM people WHERE is_admin = 1')
    .first<{ n: number }>()
  return row?.n ?? 0
}
