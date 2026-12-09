import { nowIso } from './config'

// One audit row per admin action. Reviewer decisions are deliberately NOT
// audited: reviewer identity never leaves the review channel, and the audit
// log lives in the App Home tab.

export interface AuditRow {
  id: number
  actor_id: string
  action: string
  target: string | null
  detail: string | null
  created_at: string
}

export async function writeAudit(
  db: D1Database,
  actorId: string,
  action: string,
  target: string | null = null,
  detail: string | null = null
): Promise<void> {
  await db
    .prepare(
      'INSERT INTO audit (actor_id, action, target, detail, created_at) VALUES (?1, ?2, ?3, ?4, ?5)'
    )
    .bind(actorId, action, target, detail, nowIso())
    .run()
}

export async function recentAudit(db: D1Database, limit = 50): Promise<AuditRow[]> {
  const rows = await db
    .prepare('SELECT * FROM audit ORDER BY id DESC LIMIT ?1')
    .bind(limit)
    .all<AuditRow>()
  return rows.results ?? []
}
