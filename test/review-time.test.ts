import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { statsMarkdown } from '../src/admin'
import { waitedDuration } from '../src/reviewers'
import { averageReviewSeconds } from '../src/notes'
import { publicStats } from '../orchard/site'
import { clearSettingsCache } from '../src/settings'

// Same shim the stats-canvas tests use: real migrations in bun:sqlite behind
// a D1-shaped object, so the SQL itself is what runs.
function d1Shim(sqlite: Database): any {
  const make = (sql: string, params: unknown[] = []): any => ({
    bind(...p: unknown[]) {
      return make(sql, p)
    },
    async all() {
      return { results: sqlite.query(sql).all(...(params as any[])) }
    },
    async first() {
      return sqlite.query(sql).get(...(params as any[])) ?? null
    },
    async run() {
      const r = sqlite.query(sql).run(...(params as any[])) as any
      return { meta: { changes: r?.changes ?? 0, last_row_id: Number(r?.lastInsertRowid ?? 0) } }
    },
  })
  return {
    prepare: (sql: string) => make(sql),
    async batch(stmts: any[]) {
      const out = []
      for (const s of stmts) out.push(await s.run())
      return out
    },
  }
}

function migratedDb(): { sqlite: Database; db: any } {
  const sqlite = new Database(':memory:')
  const dir = path.join(import.meta.dir, '..', 'migrations')
  for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.sql')).sort()) {
    sqlite.exec(fs.readFileSync(path.join(dir, file), 'utf8'))
  }
  return { sqlite, db: d1Shim(sqlite) }
}

function insertNote(sqlite: Database, note: Record<string, unknown>): void {
  const cols = Object.keys(note)
  const sql = `INSERT INTO notes (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
  sqlite.prepare(sql).run(...(cols.map((c) => note[c]) as any))
}

describe('waitedDuration', () => {
  test('minutes, hours with minutes, then days', () => {
    expect(waitedDuration(30_000)).toBe('<1m')
    expect(waitedDuration(45 * 60_000)).toBe('45m')
    expect(waitedDuration(9 * 3_600_000 + 5 * 60_000)).toBe('9h 5m')
    expect(waitedDuration(9 * 3_600_000)).toBe('9h')
    expect(waitedDuration(76 * 3_600_000)).toBe('3d 4h')
  })

  test('never negative', () => {
    expect(waitedDuration(-5)).toBe('<1m')
  })
})

describe('averageReviewSeconds', () => {
  test('averages decided notes, skipping undecided and impossible waits', async () => {
    const { sqlite, db } = migratedDb()
    insertNote(sqlite, {
      sender_id: 'S1', recipient_id: 'R1', body: 'a', status: 'approved',
      created_at: '2026-12-20T10:00:00.000Z', reviewed_at: '2026-12-20T12:30:00.000Z',
    })
    insertNote(sqlite, {
      sender_id: 'S2', recipient_id: 'R2', body: 'b', status: 'sent',
      created_at: '2026-12-20T09:00:00.000Z', reviewed_at: '2026-12-20T10:00:00.000Z',
    })
    // Decided demo note: out when excluded, in when not.
    insertNote(sqlite, {
      sender_id: 'S3', recipient_id: 'R3', body: 'c', status: 'rejected', demo: 1,
      created_at: '2026-12-20T10:00:00.000Z', reviewed_at: '2026-12-20T10:30:00.000Z',
    })
    // No decision yet, and a wait that would be negative.
    insertNote(sqlite, {
      sender_id: 'S4', recipient_id: 'R4', body: 'd', status: 'pending',
      created_at: '2026-12-20T10:00:00.000Z',
    })
    insertNote(sqlite, {
      sender_id: 'S5', recipient_id: 'R5', body: 'e', status: 'approved',
      created_at: '2026-12-20T18:00:00.000Z', reviewed_at: '2026-12-20T10:00:00.000Z',
    })

    const withDemo = await averageReviewSeconds(db)
    // (9000 + 3600 + 1800) / 3
    expect(withDemo.n).toBe(3)
    expect(withDemo.seconds).toBe(4800)

    const withoutDemo = await averageReviewSeconds(db, { excludeDemo: true })
    // (9000 + 3600) / 2
    expect(withoutDemo.n).toBe(2)
    expect(withoutDemo.seconds).toBe(6300)
  })

  test('null while nothing has been decided', async () => {
    const { db } = migratedDb()
    const out = await averageReviewSeconds(db)
    expect(out.seconds).toBeNull()
    expect(out.n).toBe(0)
  })
})

describe('the average on the stats canvas and public stats', () => {
  test('canvas shows the average, or no reviews yet', async () => {
    const { sqlite, db } = migratedDb()
    const env = { DB: db, OWNER_ID: 'UOWNER' } as any
    clearSettingsCache()
    const empty = await statsMarkdown(env)
    expect(empty).toContain('*average review time* — no reviews yet')

    insertNote(sqlite, {
      sender_id: 'S1', recipient_id: 'R1', body: 'a', status: 'approved',
      created_at: '2026-12-20T10:00:00.000Z', reviewed_at: '2026-12-20T11:45:00.000Z',
    })
    const md = await statsMarkdown(env)
    expect(md).toContain('*average review time* — 1h 45m')
    clearSettingsCache()
  })

  test('public stats carry the average and its sample size, demo notes excluded', async () => {
    const { sqlite, db } = migratedDb()
    insertNote(sqlite, {
      sender_id: 'S1', recipient_id: 'R1', body: 'a', status: 'approved',
      created_at: '2026-12-20T10:00:00.000Z', reviewed_at: '2026-12-20T12:30:00.000Z',
    })
    insertNote(sqlite, {
      sender_id: 'S2', recipient_id: 'R2', body: 'b', status: 'sent', demo: 1,
      created_at: '2026-12-20T10:00:00.000Z', reviewed_at: '2026-12-20T11:00:00.000Z',
    })
    const stats = await publicStats({ DB: db } as any)
    expect(stats.avgReviewCount).toBe(1)
    expect(stats.avgReviewSeconds).toBe(9000)
  })
})
