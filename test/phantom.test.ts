import { describe, expect, test } from 'bun:test'
import { isPhantomReview, phantomExplainer } from '../src/phantom'

const base = {
  senderId: 'U0AEYDUCLKF',
  recipientId: 'U078VN0UU2K',
  body: 'hope you have a lovely christmas',
  helpChannel: 'C0CQAA62MSB',
}

describe('phantom review', () => {
  test('detects the words anywhere, in any case', () => {
    expect(isPhantomReview('phantom review')).toBe(true)
    expect(isPhantomReview('hello PHANTOM REVIEW!')).toBe(true)
    expect(isPhantomReview('phantoms reviewed')).toBe(false)
  })

  test('explains all three steps and the closing line', () => {
    const { blocks, text } = phantomExplainer({ ...base, anonymous: false })
    const all = JSON.stringify(blocks) + text
    expect(all).toContain('wants to send a note to')
    expect(all).toContain('sent a note to someone')
    expect(all).toContain('a christmas note for you')
    expect(all).toContain('say thanks')
    expect(all).toContain('christmas')
  })

  test('an anonymous rehearsal hides the sender in the feed example', () => {
    const { blocks } = phantomExplainer({ ...base, anonymous: true })
    const feedLine = (blocks[9] as any)?.text?.text ?? ''
    expect(feedLine).not.toContain('U0AEYDUCLKF')
  })

  test('never contains a live button', () => {
    const { blocks } = phantomExplainer({ ...base, anonymous: false })
    expect((blocks as any[]).some((b) => b.type === 'actions')).toBe(false)
  })
})
