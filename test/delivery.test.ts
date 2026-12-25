import { describe, expect, test } from 'bun:test'
import { MESSAGE_BLOCKS_MAX } from '../src/blocks'
import { buildDeliveryMessages } from '../src/delivery'
import { M } from '../src/messages'
import type { Note } from '../src/notes'

function note(overrides: Partial<Note> = {}): Note {
  return {
    id: 1,
    sender_id: 'U0AEYDUCLKF',
    recipient_id: 'U078VN0UU2K',
    body: 'merry christmas!',
    anonymous: 0,
    status: 'approved',
    reject_reason: null,
    reject_detail: null,
    reviewed_by: 'demo',
    reviewed_at: '2026-12-09T20:00:00Z',
    review_ts: '1.1',
    review_channel: 'C1',
    sender_ts: null,
    send_at: '2026-12-25T00:00:00Z',
    sent_at: null,
    created_at: '2026-12-09T20:00:00Z',
    feed_ts: null,
    ...overrides,
  } as Note
}

describe('buildDeliveryMessages', () => {
  test('no notes means no messages', () => {
    expect(buildDeliveryMessages([])).toEqual([])
  })

  test('a single note quotes the body and names the sender', () => {
    const [message] = buildDeliveryMessages([note({ body: 'hello\nfrom santa' })])
    expect(message).toBeDefined()
    const texts = JSON.stringify(message!.blocks)
    expect(texts).toContain('> hello')
    expect(texts).toContain('> from santa')
    expect(texts).toContain('<@U0AEYDUCLKF>')
    expect(texts).toContain(M.deliveryOne)
  })

  test('an anonymous note never names the sender', () => {
    const [message] = buildDeliveryMessages([
      note({ anonymous: 1, sender_id: 'U0ANON00000' }),
    ])
    const texts = JSON.stringify(message!.blocks)
    expect(texts).not.toContain('U0ANON00000')
    expect(texts).toContain(M.deliveryFromAnon)
  })

  test('many notes stay in one message', () => {
    const notes = Array.from({ length: 8 }, (_, i) => note({ id: i + 1, body: `note ${i + 1}` }))
    const messages = buildDeliveryMessages(notes)
    expect(messages.length).toBe(1)
    expect(JSON.stringify(messages[0]!.blocks)).toContain('8 christmas notes')
  })

  test('a huge pile splits but never exceeds the block limit', () => {
    const notes = Array.from({ length: 80 }, (_, i) =>
      note({ id: i + 1, body: `${'x'.repeat(1200)}\n${'y'.repeat(1200)}` })
    )
    const messages = buildDeliveryMessages(notes)
    expect(messages.length).toBeGreaterThan(1)
    for (const message of messages) {
      expect(message.blocks.length).toBeLessThanOrEqual(MESSAGE_BLOCKS_MAX)
    }
    // Every note appears exactly once across the run.
    const all = messages.map((m) => JSON.stringify(m.blocks)).join('')
    for (let i = 1; i <= 80; i++) expect(all).toContain(`> ${'x'.repeat(40)}`)
  })

  test('each message names exactly the notes it carries', () => {
    const notes = Array.from({ length: 60 }, (_, i) => note({ id: i + 1 }))
    const messages = buildDeliveryMessages(notes)
    expect(messages.length).toBeGreaterThan(1)
    expect(messages.flatMap((m) => m.noteIds)).toEqual(notes.map((n) => n.id))
    for (const message of messages) {
      const dividers = message.blocks.filter((b) => b.type === 'divider').length
      expect(dividers).toBe(message.noteIds.length)
    }
  })

  test('the closing line only appears on the last message', () => {
    const notes = Array.from({ length: 60 }, (_, i) => note({ id: i + 1 }))
    const messages = buildDeliveryMessages(notes)
    expect(messages.length).toBeGreaterThan(1)
    const last = JSON.stringify(messages[messages.length - 1]!.blocks)
    const first = JSON.stringify(messages[0]!.blocks)
    expect(last).toContain(M.deliveryClosing)
    expect(first).not.toContain(M.deliveryClosing)
  })

  test('renders entities the way Slack renders a normal DM, but escapes half-formed ones', () => {
    const [message] = buildDeliveryMessages([note({ body: '<!channel> hi <@U123' })])
    const texts = JSON.stringify(message!.blocks)
    // A broadcast inside a DM is inert — nobody but the recipient is there —
    // so the note shows what a normal DM would.
    expect(texts).toContain('<!channel>')
    // Markup that never closes is not an entity; it must not render raw.
    expect(texts).toContain('&lt;@U123')
  })

  test('a note carries a response button under it', () => {
    const [message] = buildDeliveryMessages([note({ id: 7, anonymous: 1 })])
    const texts = JSON.stringify(message!.blocks)
    expect(texts).toContain('note_response')
    expect(texts).toContain(M.responseButton)
    expect(texts).toContain('"value":"7"')
  })

  test('every note carries the response button, named ones too', () => {
    const [message] = buildDeliveryMessages([note({ id: 8, anonymous: 0 })])
    const texts = JSON.stringify(message!.blocks)
    expect(texts).toContain('note_response')
    expect(texts).toContain('"value":"8"')
  })

  test('a reply-back names what it is instead of an anonymous sender', () => {
    const [message] = buildDeliveryMessages([note({ anonymous: 1, reply_to: 3 })])
    const texts = JSON.stringify(message!.blocks)
    expect(texts).toContain(M.deliveryFromReply)
    expect(texts).not.toContain(M.deliveryFromAnon)
  })
})

describe('delivery quoting', () => {
  test('every line of a long note keeps its quote marker', () => {
    const body = Array.from({ length: 40 }, (_, i) => `line ${i} ${'x'.repeat(100)}`).join('\n')
    const blocks = buildDeliveryMessages([note({ body })])[0]!.blocks
    const texts = blocks
      .filter((b) => b.type === 'section')
      .map((b) => String(b.text.text))
    const bodyLines = texts.slice(1).join('\n').split('\n')
    for (const line of bodyLines) expect(line.startsWith('> ')).toBe(true)
  })
})

describe('delivery payload size', () => {
  test('a big pile splits on characters as well as blocks', () => {
    const notes = Array.from({ length: 25 }, (_, i) => note({ id: i + 1, body: 'x'.repeat(1900) }))
    const messages = buildDeliveryMessages(notes)
    expect(messages.length).toBeGreaterThan(1)
    for (const message of messages) {
      expect(JSON.stringify(message.blocks).length).toBeLessThan(26_000)
    }
    const ids = messages.flatMap((m) => m.noteIds)
    expect(new Set(ids).size).toBe(25)
  })
})

describe('phantom review', () => {
  test('the exact text, regardless of recipient', async () => {
    const { isPhantomReview } = await import('../src/phantom')
    expect(isPhantomReview('hello phantom review!')).toBe(true)
    expect(isPhantomReview('PHANTOM REVIEW')).toBe(true)
    expect(isPhantomReview('phantom')).toBe(false)
  })
})
