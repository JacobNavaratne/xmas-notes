import { describe, expect, test } from 'bun:test'
import { buildDeliveryMessages } from '../src/delivery'
import { submitWrite } from '../src/flow-send'
import { pendingCard } from '../src/cards'

const note = (over: Record<string, unknown>) =>
  ({ id: 1, sender_id: 'USENDER', recipient_id: 'UREC', body: '', anonymous: 0, kind: null, bulk: 0, ...over }) as any

const quoted = (n: any) => JSON.stringify(buildDeliveryMessages([n])[0]!.blocks)

describe('mentions in delivered notes', () => {
  const body = 'merry christmas <@UREC> <@UOTHER> <!channel>'

  test('a delivered note renders every mention live, like a normal DM', () => {
    const out = quoted(note({ bulk: 1, body }))
    expect(out).toContain('merry christmas <@UREC> <@UOTHER> <!channel>')
  })

  test('a review card keeps every mention escaped, so nothing pings there', () => {
    const card = JSON.stringify(pendingCard(note({ body }), { n: 1, cap: 5, recipientName: 'someone', images: [] }))
    expect(card).toContain('&lt;@UREC>')
    expect(card).toContain('&lt;!channel>')
  })
})

describe('a resubmitted note modal', () => {
  test('shares the first answer instead of running again', async () => {
    let reads = 0
    const env = {
      DB: {
        prepare() {
          reads++
          throw new Error('stop')
        },
      },
    } as any
    const payload = { user: { id: 'U1' }, view: { id: 'V1', state: { values: {} } } }
    const first = submitWrite(env, payload, { waitUntil() {} } as any)
    const second = submitWrite(env, payload, { waitUntil() {} } as any)
    expect(second).toBe(first as any)
    await Promise.allSettled([first, second])
  })
})
