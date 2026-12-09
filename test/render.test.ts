import { describe, expect, test } from 'bun:test'
import { SECTION_MAX } from '../src/blocks'
import { chunkText, noteSections, previewText, quotedSections, renderBody } from '../src/render'

describe('renderBody', () => {
  test('is the delivery path: escapes mention injections only', () => {
    expect(renderBody('hey <@U123> *bold* <https://x>')).toBe('hey &lt;@U123> *bold* <https://x>')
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

describe('noteSections', () => {
  test('is body sections plus one context line with both lines', () => {
    const sections = noteSections({
      body: 'line1\nline2',
      fromLine: 'from <@U1>',
      moreLine: 'Only 2 more to go.',
    })
    expect(sections).toHaveLength(2)
    expect(sections[0]).toEqual({ type: 'section', text: { type: 'mrkdwn', text: 'line1\nline2' } })
    expect(sections[1]?.type).toBe('context')
    expect(sections[1]?.elements).toEqual([
      { type: 'mrkdwn', text: 'from <@U1>' },
      { type: 'mrkdwn', text: 'Only 2 more to go.' },
    ])
  })
  test('a body of 2000 ampersands still fits the section limit', () => {
    const sections = noteSections({
      body: '&'.repeat(2000),
      fromLine: 'from <@U1>',
      moreLine: 'Only 1 more to go.',
    })
    const bodySections = sections.filter((s) => s.type === 'section')
    for (const s of bodySections) expect(s.text.text.length).toBeLessThanOrEqual(SECTION_MAX)
    expect(bodySections.map((s) => s.text.text).join('')).toBe('&amp;'.repeat(2000))
    expect(sections.at(-1)?.type).toBe('context')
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
