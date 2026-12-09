// A tiny ring buffer of diagnostics in D1, for the paths where Cloudflare's
// own telemetry has been slow to show anything. Never throws: logging must
// not be able to break the request it is describing.

import { nowIso } from './config'

const KEEP = 300

export async function logDebug(db: D1Database, what: string, detail: string): Promise<void> {
  try {
    await db
      .prepare('INSERT INTO debug_log (at, what, detail) VALUES (?1, ?2, ?3)')
      .bind(nowIso(), what, detail)
      .run()
    await db
      .prepare(
        'DELETE FROM debug_log WHERE id NOT IN (SELECT id FROM debug_log ORDER BY id DESC LIMIT ?1)'
      )
      .bind(KEEP)
      .run()
  } catch {
    // diagnostics are best effort
  }
}
