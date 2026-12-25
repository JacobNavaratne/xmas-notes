import { describe, expect, test } from 'bun:test'
import { escapeBody, escapeBodyLive, escapeNames, snippet } from '../src/escape'

describe('escapeNames', () => {
  test('escapes ampersand, angle brackets both ways', () => {
    expect(escapeNames('a & b <c> d')).toBe('a &amp; b &lt;c&gt; d')
  })
  test('escapes a mention so it cannot ping', () => {
    expect(escapeNames('<@U123ABC>')).toBe('&lt;@U123ABC&gt;')
  })
  test('escapes every ampersand, even entity-looking ones', () => {
    expect(escapeNames('&&amp;')).toBe('&amp;&amp;amp;')
  })
})

describe('escapeBody', () => {
  test('escapes & always', () => {
    expect(escapeBody('5 & 6')).toBe('5 &amp; 6')
  })
  test('kills <@U...> injections', () => {
    expect(escapeBody('hi <@U123ABC>')).toBe('hi &lt;@U123ABC>')
  })
  test('kills <!channel> and <#channel> injections', () => {
    expect(escapeBody('<!channel> <#C123>')).toBe('&lt;!channel> &lt;#C123>')
  })
  test('leaves links, formatting and code alone', () => {
    expect(escapeBody('<https://example.com|click> and *bold* and `code`')).toBe(
      '<https://example.com|click> and *bold* and `code`'
    )
  })
  test('leaves a < that is not followed by ! @ or #', () => {
    expect(escapeBody('3 < 5 and a<b')).toBe('3 < 5 and a<b')
  })
})

describe('escapeBodyLive', () => {
  test('escapes & always', () => {
    expect(escapeBodyLive('5 & 6')).toBe('5 &amp; 6')
  })
  test('leaves complete entities live: user, channel, usergroup, broadcast', () => {
    expect(escapeBodyLive('<@U123ABC> <#C123|general> <!subteam^S123|@inf> <!here>')).toBe(
      '<@U123ABC> <#C123|general> <!subteam^S123|@inf> <!here>'
    )
  })
  test('escapes a half-formed entity so nothing half-built renders', () => {
    expect(escapeBodyLive('<@U123ABC and <!subteam^S')).toBe('&lt;@U123ABC and &lt;!subteam^S')
  })
  test('leaves links, formatting, code and a plain < alone', () => {
    expect(escapeBodyLive('<https://example.com|click> and *bold* and `code` and 3 < 5')).toBe(
      '<https://example.com|click> and *bold* and `code` and 3 < 5'
    )
  })
})

describe('snippet', () => {
  test('returns trimmed text under the limit', () => {
    expect(snippet('  hello  ', 100)).toBe('hello')
  })
  test('truncates with an ellipsis', () => {
    expect(snippet('abcdefghij', 5)).toBe('abcd…')
  })
})
