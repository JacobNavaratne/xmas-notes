import { describe, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { recipientTallies } from '../src/notes'

function setup() {
  const sqlite = new Database(':memory:')
  sqlite.run('CREATE TABLE people (user_id TEXT PRIMARY KEY, opted_out INTEGER NOT NULL DEFAULT 0)')
  sqlite.run(`CREATE TABLE notes (
    id INTEGER PRIMARY KEY,
    recipient_id TEXT NOT NULL,
    status TEXT NOT NULL,
    demo INTEGER NOT NULL DEFAULT 0,
    anonymous INTEGER NOT NULL DEFAULT 0,
    reply_to INTEGER
  )`)
  const db: any = {
    prepare: (sql: string) => ({
      bind: (...params: any[]) => ({
        all: async () => ({ results: sqlite.query(sql).all(...params) }),
      }),
    }),
  }
  const add = (recipient: string, status = 'sent', extra: { demo?: number; anonymous?: number; replyTo?: number } = {}) =>
    sqlite
      .prepare('INSERT INTO notes (recipient_id, status, demo, anonymous, reply_to) VALUES (?, ?, ?, ?, ?)')
      .run(recipient, status, extra.demo ?? 0, extra.anonymous ?? 0, extra.replyTo ?? null)
  return { sqlite, db, add }
}

describe('the recipient leaderboard', () => {
  test('ranks by delivered notes, anonymous ones included', async () => {
    const { db, add } = setup()
    add('UA')
    add('UB')
    add('UB', 'sent', { anonymous: 1 })
    expect(await recipientTallies(db)).toEqual([
      { user_id: 'UB', total: 2 },
      { user_id: 'UA', total: 1 },
    ])
  })

  test('never reveals notes that have not been delivered', async () => {
    const { db, add } = setup()
    add('UA')
    for (const status of ['pending', 'approved', 'held', 'rejected', 'withdrawn', 'cancelled']) {
      add('UA', status)
      add('UWAITING', status)
    }
    expect(await recipientTallies(db)).toEqual([{ user_id: 'UA', total: 1 }])
  })

  test('leaves out replies, which would unmask anonymous authors, and demo notes', async () => {
    const { db, add } = setup()
    add('UA')
    add('UANON', 'sent', { replyTo: 1 })
    add('UDEMO', 'sent', { demo: 1 })
    expect(await recipientTallies(db)).toEqual([{ user_id: 'UA', total: 1 }])
  })

  test('leaves out people who opted out and stops at the limit', async () => {
    const { sqlite, db, add } = setup()
    for (const id of ['UOUT', 'UA', 'UB', 'UC']) add(id)
    sqlite.run("INSERT INTO people (user_id, opted_out) VALUES ('UOUT', 1), ('UA', 0)")
    expect((await recipientTallies(db, 2)).map((r) => r.user_id)).toEqual(['UA', 'UB'])
  })
})
