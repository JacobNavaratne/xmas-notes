// Slack request verification: HMAC SHA-256 of v0:{timestamp}:{raw body}
// against X-Slack-Signature, 5 minute replay window, constant-time compare.
// Verified BEFORE any JSON parsing.

const WINDOW_SECONDS = 300

function toHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer)
  let out = ''
  for (const b of bytes) out += b.toString(16).padStart(2, '0')
  return out
}

// Constant-time string compare. Length is folded in so a mismatched length
// still walks the full loop.
export function timingSafeEqual(a: string, b: string): boolean {
  const len = Math.max(a.length, b.length)
  let diff = a.length ^ b.length
  for (let i = 0; i < len; i++) {
    const ca = i < a.length ? a.charCodeAt(i) : 0
    const cb = i < b.length ? b.charCodeAt(i) : 0
    diff |= ca ^ cb
  }
  return diff === 0
}

export async function verifySlackSignature(
  secret: string,
  signature: string | null,
  timestamp: string | null,
  rawBody: string
): Promise<boolean> {
  if (!signature || !timestamp) return false
  if (!/^\d{1,15}$/.test(timestamp)) return false
  const ts = Number.parseInt(timestamp, 10)
  if (Math.abs(Math.floor(Date.now() / 1000) - ts) > WINDOW_SECONDS) return false

  const enc = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  )
  const digest = await crypto.subtle.sign('HMAC', key, enc.encode(`v0:${timestamp}:${rawBody}`))
  const expected = `v0=${toHex(digest)}`
  return timingSafeEqual(expected, signature)
}
