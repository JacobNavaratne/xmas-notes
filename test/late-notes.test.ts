import { afterEach, beforeEach, describe, expect, setSystemTime, test } from 'bun:test'
import { submissionsGate } from '../src/home'
import { M, fmt } from '../src/messages'
import { clearSettingsCache } from '../src/settings'
import type { Person } from '../src/people'

// Settings plus the user_tz cache, which is all the gate reads.
function makeEnv(overrides: Record<string, string> = {}, tz = 'Europe/London') {
  const values: Record<string, string> = {
    submissions_open: '2026-12-01T00:00:00Z',
    submissions_close: '2026-12-23T12:00:00Z',
    allow_late: '1',
    ...overrides,
  }
  return {
    OWNER_ID: 'U_OWNER000',
    DB: {
      prepare(sql: string) {
        const statement = {
          bind: () => statement,
          async all() {
            return { results: Object.entries(values).map(([key, value]) => ({ key, value })) }
          },
          async first() {
            return sql.includes('user_tz') ? { tz, at: new Date().toISOString() } : null
          },
          async run() {
            return {}
          },
        }
        return statement
      },
    },
  }
}

const sender = { user_id: 'U_SENDER01', is_admin: 0, demo: 0 } as Person
const to = { recipientId: 'U_RECIP001' }

const gate = (env: ReturnType<typeof makeEnv>, late?: { recipientId?: string }) =>
  submissionsGate(env as any, sender, late)

describe('late notes', () => {
  beforeEach(() => {
    clearSettingsCache()
    setSystemTime(new Date('2026-12-24T18:00:00Z'))
  })
  afterEach(() => setSystemTime())

  test('off by default: the close still closes', async () => {
    expect((await gate(makeEnv({ allow_late: '0' }), to)).open).toBe(false)
  })

  test('taken while it is still Christmas Eve for the recipient', async () => {
    expect((await gate(makeEnv(), to)).open).toBe(true)
  })

  test("refused once it is Christmas Day in the recipient's timezone", async () => {
    const result = await gate(makeEnv({}, 'Pacific/Auckland'), to)
    expect(result.open).toBe(false)
    expect(result.reason).toContain(fmt(M.errLateChristmas, { recipient: '' }).slice(0, 20))
  })

  test('Boxing Day is not a way back in', async () => {
    setSystemTime(new Date('2026-12-26T12:00:00Z'))
    expect((await gate(makeEnv(), to)).open).toBe(false)
    expect((await gate(makeEnv(), {})).open).toBe(false)
  })

  test('before a recipient is picked, open until Christmas everywhere', async () => {
    expect((await gate(makeEnv(), {})).open).toBe(true)
  })

  test('callers that cannot take late notes stay closed', async () => {
    expect((await gate(makeEnv())).open).toBe(false)
  })

  test('a pause and the allow-list still apply', async () => {
    expect((await gate(makeEnv({ submissions_paused: '1' }), to)).open).toBe(false)
    clearSettingsCache()
    expect((await gate(makeEnv({ sender_allowlist: 'U_OTHER001' }), to)).open).toBe(false)
  })
})
