import { describe, expect, test } from 'bun:test'
import { buildDeliveryMessages } from '../src/delivery'
import { submitWrite } from '../src/flow-send'

const note = (over: Record<string, unknown>) =>
  ({ id: 1, sender_id: 'USENDER', recipient_id: 'UREC', body: '', anonymous: 0, kind: null, bulk: 0, ...over }) as any

const quoted = (n: any) => JSON.stringify(buildDeliveryMessages([n])[0]!.blocks)

describe('mentions in delivered notes', () => {
  const body = 'merry christmas <@UREC> <@UOTHER> <!channel>'

  test('a bulk note keeps the mention of its own recipient and nothing else', () => {
    const out = quoted(note({ bulk: 1, body }))
    expect(out).toContain('merry christmas <@UREC> &lt;@UOTHER> &lt;!channel>')
  })

  test('a hand-written note keeps every mention escaped', () => {
    expect(quoted(note({ body }))).toContain('&lt;@UREC>')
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
