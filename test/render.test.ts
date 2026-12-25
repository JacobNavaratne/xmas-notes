import { describe, expect, test } from 'bun:test'
import { SECTION_MAX } from '../src/blocks'
import { chunkText, previewText, quotedSections, renderBody } from '../src/render'

describe('renderBody', () => {
  test('defanged by default: escapes mention injections only', () => {
    expect(renderBody('hey <@U123> *bold* <https://x>')).toBe('hey &lt;@U123> *bold* <https://x>')
  })
  test('live: complete entities render the way Slack renders a normal message', () => {
    expect(renderBody('hey <@U123> <#C1|x> <!here> *bold* <https://x>', true)).toBe(
      'hey <@U123> <#C1|x> <!here> *bold* <https://x>'
    )
  })
})

describe('chunkText', () => {
  test('short text is one chunk', () => {
    expect(chunkText('hello')).toEqual(['hello'])
  })
  test('splits on newlines and rejoins exactly', () => {
    const text = Array.from({ length: 500 }, (_, i) => `line ${i}`).join('\n')
    const chunks = chunkText(text)
    expect(chunks.length).toBeGreaterThan(1)
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(SECTION_MAX)
    expect(chunks.join('\n')).toBe(text)
  })
  test('hard-splits a single overlong line without losing characters', () => {
    const text = 'x'.repeat(SECTION_MAX * 2 + 123)
    const chunks = chunkText(text)
    for (const c of chunks) expect(c.length).toBeLessThanOrEqual(SECTION_MAX)
    expect(chunks.join('')).toBe(text)
  })
  test('never cuts through a newline', () => {
    const text = 'a\n'.repeat(3000)
    const chunks = chunkText(text)
    for (const c of chunks) expect(c.includes('\n\n')).toBe(false)
    expect(chunks.join('\n')).toBe(text)
  })
})


describe('quotedSections', () => {
  const texts = (body: string) => quotedSections(body).map((s) => s.text.text as string)

  test('quotes every line of a short body in one section', () => {
    expect(texts('hello\n\nfrom santa')).toEqual(['> hello\n> \n> from santa'])
  })
  test('the quote marks count towards the section limit', () => {
    // Escaped, each of these is over one section; the "> " has to fit too.
    for (const body of ['&'.repeat(2000), 'a\n'.repeat(1000), `${'x'.repeat(1990)}\n&&&&&&&&`]) {
      const parts = texts(body)
      for (const part of parts) {
        expect(part.length).toBeLessThanOrEqual(SECTION_MAX)
        for (const line of part.split('\n')) expect(line.startsWith('> ')).toBe(true)
      }
      const unquoted = parts
        .flatMap((part) => part.split('\n'))
        .map((line) => line.slice(2))
        .join('')
      expect(unquoted).toBe(renderBody(body).replace(/\n/g, ''))
    }
  })
})

describe('previewText', () => {
  test('truncates the raw body then renders it the same way as delivery', () => {
    expect(previewText('hello <@U1> world', 100)).toBe('hello &lt;@U1> world')
    const long = 'a'.repeat(600)
    const preview = previewText(long, 500)
    expect(preview).toHaveLength(500)
    expect(preview.endsWith('…')).toBe(true)
  })
})
