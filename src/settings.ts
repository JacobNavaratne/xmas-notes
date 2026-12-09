// Settings with a 60s cache. Cleared on every write so the admin modal and
// the cron never disagree for longer than a minute.

const DEFAULTS: Record<string, string> = {
  submissions_close: '2026-12-23T12:00:00Z',
  review_close: '2026-12-23T12:00:00Z',
  heads_up_at: '2026-12-23T18:00:00Z',
  cap_pair: '3',
  cap_sender: '10',
  cap_recipient: '25',
  digest_ts: '',
  digest_channel: '',
  digest_pinned: '',
}

const TTL_MS = 60_000
let cache: { at: number; values: Record<string, string> } | null = null

export function clearSettingsCache(): void {
  cache = null
}

export async function allSettings(db: D1Database): Promise<Record<string, string>> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.values
  const rows = await db
    .prepare('SELECT key, value FROM settings')
    .all<{ key: string; value: string }>()
  const values: Record<string, string> = { ...DEFAULTS }
  for (const row of rows.results ?? []) values[row.key] = row.value
  cache = { at: Date.now(), values }
  return values
}

export async function getSetting(db: D1Database, key: string): Promise<string> {
  const values = await allSettings(db)
  return values[key] ?? DEFAULTS[key] ?? ''
}

export async function getNumberSetting(db: D1Database, key: string): Promise<number> {
  const raw = await getSetting(db, key)
  const n = Number.parseInt(raw, 10)
  return Number.isFinite(n) ? n : Number.parseInt(DEFAULTS[key] ?? '0', 10)
}

export async function getIsoSetting(db: D1Database, key: string): Promise<Date | null> {
  const raw = await getSetting(db, key)
  const t = Date.parse(raw)
  return Number.isNaN(t) ? null : new Date(t)
}

export async function setSettings(db: D1Database, updates: Record<string, string>): Promise<void> {
  const entries = Object.entries(updates)
  if (entries.length === 0) return
  const statements = entries.map(([key, value]) =>
    db
      .prepare(
        'INSERT INTO settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value'
      )
      .bind(key, value)
  )
  await db.batch(statements)
  clearSettingsCache()
}
