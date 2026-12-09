import { describe, expect, test } from 'bun:test'
import { timingSafeEqual, verifySlackSignature } from '../src/verify'

const SECRET = '8f742231b10e8888abcd99yyyzzz85a5'

async function sign(secret: string, timestamp: string, body: string): Promise<string> {
  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const digest = await crypto.subtle.sign('HMAC', key, enc.encode(`v0:${timestamp}:${body}`))
  return `v0=${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')}`
}

const BODY = JSON.stringify({ type: 'url_verification', challenge: 'abc' })
const NOW = () => String(Math.floor(Date.now() / 1000))

describe('verifySlackSignature', () => {
  test('accepts a good signature', async () => {
    const ts = NOW()
    const sig = await sign(SECRET, ts, BODY)
    expect(await verifySlackSignature(SECRET, sig, ts, BODY)).toBe(true)
  })
  test('rejects a wrong secret', async () => {
    const ts = NOW()
    const sig = await sign('wrong-secret', ts, BODY)
    expect(await verifySlackSignature(SECRET, sig, ts, BODY)).toBe(false)
  })
  test('rejects a tampered body', async () => {
    const ts = NOW()
    const sig = await sign(SECRET, ts, BODY)
    expect(await verifySlackSignature(SECRET, sig, ts, BODY + 'x')).toBe(false)
  })
  test('rejects a timestamp outside the 5 minute replay window', async () => {
    const old = String(Math.floor(Date.now() / 1000) - 301)
    const sig = await sign(SECRET, old, BODY)
    expect(await verifySlackSignature(SECRET, sig, old, BODY)).toBe(false)
  })
  test('rejects a future timestamp too far out', async () => {
    const future = String(Math.floor(Date.now() / 1000) + 301)
    const sig = await sign(SECRET, future, BODY)
    expect(await verifySlackSignature(SECRET, sig, future, BODY)).toBe(false)
  })
  test('rejects missing headers', async () => {
    expect(await verifySlackSignature(SECRET, null, NOW(), BODY)).toBe(false)
    expect(await verifySlackSignature(SECRET, await sign(SECRET, NOW(), BODY), null, BODY)).toBe(
      false
    )
  })
  test('rejects a non-numeric timestamp', async () => {
    const sig = await sign(SECRET, 'abc', BODY)
    expect(await verifySlackSignature(SECRET, sig, 'abc', BODY)).toBe(false)
  })
})

describe('timingSafeEqual', () => {
  test('matches equal strings', () => {
    expect(timingSafeEqual('abc123', 'abc123')).toBe(true)
  })
  test('rejects different strings of the same length', () => {
    expect(timingSafeEqual('abc123', 'abc124')).toBe(false)
  })
  test('rejects different lengths', () => {
    expect(timingSafeEqual('abc', 'abcd')).toBe(false)
    expect(timingSafeEqual('', 'a')).toBe(false)
  })
})

describe('verifySlackSignature timestamp shape', () => {
  test('rejects a timestamp that only starts with digits', async () => {
    const { verifySlackSignature } = await import('../src/verify')
    // "1796844000abc" used to parse as a valid timestamp.
    expect(
      await verifySlackSignature('secret', 'v0=deadbeef', '1796844000abc', '{}')
    ).toBe(false)
  })
})
