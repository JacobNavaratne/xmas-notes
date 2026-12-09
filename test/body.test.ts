import { describe, expect, test } from 'bun:test'
import { parseSlackBody } from '../src/body'

describe('parseSlackBody', () => {
  test('events arrive as json and parse as-is', () => {
    const raw = JSON.stringify({ type: 'url_verification', challenge: 'abc' })
    expect(parseSlackBody(raw, 'application/json')).toEqual({
      type: 'url_verification',
      challenge: 'abc',
    })
  })

  test('interactivity arrives form encoded with one payload field', () => {
    const payload = { type: 'block_actions', actions: [{ action_id: 'write_note' }] }
    const raw = new URLSearchParams({ payload: JSON.stringify(payload) }).toString()
    const parsed = parseSlackBody(raw, 'application/x-www-form-urlencoded; charset=UTF-8')
    expect(parsed).toEqual(payload)
  })

  test('a payload containing encoded braces and plus signs survives', () => {
    const payload = { type: 'view_submission', view: { id: 'V0', private_metadata: 'a+b c' } }
    const raw = new URLSearchParams({ payload: JSON.stringify(payload) }).toString()
    expect(parseSlackBody(raw, 'application/x-www-form-urlencoded')).toEqual(payload)
  })

  test('a missing payload field throws', () => {
    expect(() => parseSlackBody('not-a-payload=1', 'application/x-www-form-urlencoded')).toThrow()
  })

  test('broken json throws', () => {
    expect(() => parseSlackBody('{oops', 'application/json')).toThrow()
  })
})
