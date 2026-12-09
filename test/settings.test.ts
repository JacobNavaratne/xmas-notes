import { describe, expect, test } from 'bun:test'
import { isOn, parseAllowList } from '../src/settings'
import { fmtUtc } from '../src/time'

describe('isOn', () => {
  test('only the string 1 counts as on', () => {
    expect(isOn('1')).toBe(true)
    expect(isOn('0')).toBe(false)
    expect(isOn('')).toBe(false)
    expect(isOn(undefined)).toBe(false)
    expect(isOn('true')).toBe(false)
  })
})

describe('parseAllowList', () => {
  test('an empty setting means everyone may send', () => {
    expect(parseAllowList('')).toEqual([])
    expect(parseAllowList(undefined)).toEqual([])
  })

  test('commas and spaces both separate ids', () => {
    expect(parseAllowList('U1 U2,U3')).toEqual(['U1', 'U2', 'U3'])
  })

  test('stray separators and blanks are dropped', () => {
    expect(parseAllowList('  U1 ,,  U2  ')).toEqual(['U1', 'U2'])
  })
})

describe('fmtUtc', () => {
  test('renders a UTC instant the way the status lines expect', () => {
    expect(fmtUtc(Date.parse('2026-12-25T00:00:00Z'))).toBe('25 Dec 00:00 UTC')
  })

  test('pads single digit hours and minutes', () => {
    expect(fmtUtc(Date.parse('2026-12-01T09:05:00Z'))).toBe('1 Dec 09:05 UTC')
  })
})
