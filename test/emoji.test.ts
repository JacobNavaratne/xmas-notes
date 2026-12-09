import { describe, expect, test } from 'bun:test'
import copy from '../copy.js'
import { emojify } from '../src/emoji'
import { M } from '../src/messages'

describe('emojify', () => {
  test('turns a known shortcode into a real emoji', () => {
    expect(emojify('Happy Christmas :santa:')).toBe('Happy Christmas 🎅')
  })

  test('replaces several codes in one string', () => {
    expect(emojify(':tree: :wrapped_gift: :snowflake:')).toBe('🎄 🎁 ❄️')
  })

  test('leaves unknown codes alone so Slack can still render them', () => {
    expect(emojify('look :not_an_emoji: here')).toBe('look :not_an_emoji: here')
  })

  test('leaves plain text and existing emoji untouched', () => {
    expect(emojify('no codes here 🎄')).toBe('no codes here 🎄')
  })

  test('a tone suffix falls back to the base emoji', () => {
    expect(emojify(':santa_tone2:')).toBe('🎅')
  })

  test('does not touch braces used by fmt', () => {
    expect(emojify('hi {recipient} :bell:')).toBe('hi {recipient} 🔔')
  })
})

describe('copy.js', () => {
  test('every key in copy.js is a real message slot', () => {
    for (const key of Object.keys(copy)) {
      expect(Object.prototype.hasOwnProperty.call(M, key)).toBe(true)
    }
  })

  test('copy.js values are strings', () => {
    for (const value of Object.values(copy)) {
      expect(typeof value).toBe('string')
    }
  })

  test('the built copy still carries every slot', () => {
    expect(Object.keys(M).length).toBeGreaterThanOrEqual(Object.keys(copy).length)
    // Every slot resolves to something, whether the owner wrote it or not.
    for (const [key, value] of Object.entries(M)) {
      expect(typeof value).toBe('string')
      expect(value.length).toBeGreaterThan(0)
      expect(key.length).toBeGreaterThan(0)
    }
  })

  test('copy.js wording wins over the built-in draft', () => {
    expect(M.health).toBe(emojify(copy.health))
  })
})
