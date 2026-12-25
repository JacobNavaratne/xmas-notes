import { describe, expect, test } from 'bun:test'
import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef } from 'pdf-lib'
import {
  CARD_OPTION_DEFAULTS,
  cleanCardBody,
  normalizeCardOptions,
  renderCardPdf,
} from '../orchard/card-pdf'

// Byte length of the cover page's embedded template image, so a test can
// tell which cover art a PDF actually carries.
function page1ImageLength(doc: PDFDocument): number {
  const xobjects = doc.getPage(0).node.Resources()?.lookup(PDFName.of('XObject'), PDFDict)
  if (!xobjects) return -1
  let total = 0
  let seen = false
  for (const [, value] of xobjects.entries()) {
    const stream =
      value instanceof PDFRawStream ? value : (doc.context.lookup(value as PDFRef) as PDFRawStream)
    if (stream) {
      seen = true
      total += stream.contents.length
    }
  }
  return seen ? total : -1
}

describe('card pdf generator', () => {
  test('normalises card options and defaults safely', () => {
    expect(normalizeCardOptions(undefined)).toEqual(CARD_OPTION_DEFAULTS)
    expect(
      normalizeCardOptions({
        paper: 'a5',
        style: 'midnight',
        noteStyle: 'compact',
        textSize: 'large',
        showSenders: false,
        showCat: false,
        foldMarks: true,
        resolution: 600,
      })
    ).toEqual({
      paper: 'a5',
      style: 'midnight',
      noteStyle: 'compact',
      textSize: 'large',
      showSenders: false,
      showCat: false,
      foldMarks: true,
      resolution: 600,
    })
    expect(normalizeCardOptions({ paper: 'letter', style: 'wat', resolution: 42 })).toMatchObject({
      paper: 'a4',
      style: 'classic',
      resolution: 300,
    })
    // The cat stays on unless the card maker clearly asked otherwise.
    expect(normalizeCardOptions({ showCat: 'false' }).showCat).toBe(false)
    expect(normalizeCardOptions({ showCat: 'yes' }).showCat).toBe(true)
  })

  test('cleans Slack markup into plain card text while keeping emoji shortcodes', () => {
    expect(cleanCardBody('hi <@U01234567|Alex>, see <#C01234567|#general> and *bold* :yay:')).toBe(
      'hi @Alex, see #general and bold :yay:'
    )
  })

  test('turns usergroup and broadcast mentions into readable card text', () => {
    expect(cleanCardBody('props to <!subteam^S01234567|@inf> — <!here> <!subteam^S0999> <@U01234567>')).toBe(
      'props to @inf — @here @group @someone'
    )
  })

  test('keeps indentation and repeated spaces for ASCII art', () => {
    const tree = '    *\n   / \\\n  /   \\\n /  *  \\\n/__/ \\__\\'
    expect(cleanCardBody(tree)).toBe(tree)
  })

  test('does not read ASCII art drawn with * _ ~ as Slack markup', () => {
    // Stars with spaces between them used to pair up as *bold* and vanish.
    const baubles = '     *\n    * *\n   * * *\n  * * * *\n    _|_'
    expect(cleanCardBody(baubles)).toBe(baubles)
    const waves = '~ ~ ~\n (`- 7. ~ <3 ~\n ***\n*****'
    expect(cleanCardBody(waves)).toBe(waves)
    // snake_case and file_names are words, not italics.
    expect(cleanCardBody('see my_file_name and _private_thing')).toBe('see my_file_name and _private_thing')
  })

  test('still strips real Slack bold, italic and strikethrough', () => {
    expect(cleanCardBody('*merry christmas* _to you_, ~grinch~!')).toBe('merry christmas to you, grinch!')
    expect(cleanCardBody('(*bold*) and *two words* and *:yay:*')).toBe('(bold) and two words and :yay:')
    expect(cleanCardBody('*🎄* and a line\n*starting bold*')).toBe('🎄 and a line\nstarting bold')
  })

  test('embeds custom emoji images inside notes', async () => {
    // 1x1 transparent PNG; enough to prove the emoji path embeds and draws.
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64'
    )
    const emojiAssets = new Map([
      ['hackshark', { name: 'hackshark', bytes: new Uint8Array(png), format: 'png' as const }],
    ])
    const bytes = await renderCardPdf({
      toName: 'Jacob Navaratne',
      notes: [
        { sender: 'cocoa', body: 'merry christmas :hackshark: and a happy new year!', anonymous: false },
      ],
      options: { ...CARD_OPTION_DEFAULTS, style: 'classic', textSize: 'large' },
      emojiAssets,
    })
    const doc = await PDFDocument.load(bytes)
    expect(doc.getPageCount()).toBe(2)
    const resources = doc.getPage(1).node.Resources()
    const xobjects = resources?.lookup(PDFName.of('XObject'), PDFDict)
    expect((xobjects?.keys().length ?? 0)).toBeGreaterThanOrEqual(1)
  })

  test('renders a two-page A4 PDF with front/back and notes', async () => {
    const bytes = await renderCardPdf({
      toName: 'Jacob Navaratne',
      notes: [
        { sender: 'Alex', body: 'Merry Christmas! Have a lovely day.', anonymous: false },
        { sender: 'anon', body: 'You are awesome <3', anonymous: true },
      ],
      options: { ...CARD_OPTION_DEFAULTS, style: 'classic' },
    })
    expect(bytes.length).toBeGreaterThan(10_000)
    const doc = await PDFDocument.load(bytes)
    expect(doc.getPageCount()).toBe(2)
    // The page carries 3 mm of print bleed past the trimmed card on every
    // side; the trim box is the final card size.
    expect(doc.getPage(0).getSize().width).toBeCloseTo(841.89 + 17.01, 1)
    expect(doc.getPage(0).getSize().height).toBeCloseTo(595.28 + 17.01, 1)
    expect(doc.getPage(0).getTrimBox().width).toBeCloseTo(841.89, 1)
    expect(doc.getPage(0).getTrimBox().height).toBeCloseTo(595.28, 1)
  })

  test('draws characters the card font lacks with a fallback font', async () => {
    // Zarathustra covers Latin only: Cyrillic, Greek and unicode emoji used to
    // be dropped from cards character by character.
    const mixed = await renderCardPdf({
      toName: 'Jacob Navaratne',
      notes: [
        { sender: 'Alex', body: 'С Рождеством! Κάλτα Χριστούγεννα 🎄☃', anonymous: false },
      ],
      options: CARD_OPTION_DEFAULTS,
    })
    const doc = await PDFDocument.load(mixed)
    expect(doc.getPageCount()).toBe(2)
    const fonts = doc.getPage(1).node.Resources()?.lookup(PDFName.of('Font'), PDFDict)
    expect(fonts).toBeDefined()
    const baseFonts = new Set<string>()
    for (const [, value] of fonts!.entries()) {
      const dict = doc.context.lookup(value as PDFRef) as PDFDict | undefined
      const base = dict?.get(PDFName.of('BaseFont'))?.toString() ?? ''
      if (base) baseFonts.add(base)
    }
    // The design font plus at least one embedded fallback.
    expect(baseFonts.size).toBeGreaterThanOrEqual(2)
    expect([...baseFonts].some((name) => name.includes('NotoSans'))).toBe(true)
    expect([...baseFonts].some((name) => name.includes('NotoEmoji'))).toBe(true)
    // A card the design font can draw fully stays fallback-free.
    const plain = await renderCardPdf({
      toName: 'Jacob Navaratne',
      notes: [{ sender: 'Alex', body: 'Merry Christmas!', anonymous: false }],
      options: CARD_OPTION_DEFAULTS,
    })
    const plainDoc = await PDFDocument.load(plain)
    const plainFonts = plainDoc.getPage(1).node.Resources()?.lookup(PDFName.of('Font'), PDFDict)
    const plainBases = new Set<string>()
    for (const [, value] of plainFonts!.entries()) {
      const dict = plainDoc.context.lookup(value as PDFRef) as PDFDict | undefined
      plainBases.add(dict?.get(PDFName.of('BaseFont'))?.toString() ?? '')
    }
    expect([...plainBases].every((name) => !name.includes('Noto'))).toBe(true)
  })

  test('renders the 600 DPI template without huge memory spikes', async () => {
    const bytes = await renderCardPdf({
      toName: 'Jacob Navaratne',
      notes: [{ sender: 'Alex', body: 'Merry Christmas!', anonymous: false }],
      options: { ...CARD_OPTION_DEFAULTS, resolution: 600 },
    })
    const doc = await PDFDocument.load(bytes)
    expect(doc.getPageCount()).toBe(2)
    expect(bytes.length).toBeGreaterThan(100_000)
  })

  test('can leave the cat off the cover', async () => {
    const notes = [{ sender: 'Alex', body: 'Merry Christmas!', anonymous: false }]
    const withCat = await renderCardPdf({ toName: 'Jacob Navaratne', notes, options: CARD_OPTION_DEFAULTS })
    const withoutCat = await renderCardPdf({
      toName: 'Jacob Navaratne',
      notes,
      options: { ...CARD_OPTION_DEFAULTS, showCat: false },
    })
    const doc = await PDFDocument.load(withoutCat)
    expect(doc.getPageCount()).toBe(2)
    // The cover art actually changed: the embedded page-1 image is the
    // cat-free template, not the default one.
    expect(page1ImageLength(doc)).not.toBe(page1ImageLength(await PDFDocument.load(withCat)))
  })

  test('renders an A5 card and fits many notes without throwing', async () => {
    const notes = Array.from({ length: 45 }, (_, i) => ({
      sender: i % 5 === 0 ? 'anon' : `sender${i % 7}`,
      body: `note ${i} merry christmas! hope you have a great day with friends and family.`,
      anonymous: i % 5 === 0,
    }))
    const bytes = await renderCardPdf({
      toName: 'Jacob Navaratne',
      notes,
      options: {
        ...CARD_OPTION_DEFAULTS,
        paper: 'a5',
        style: 'evergreen',
        noteStyle: 'compact',
        textSize: 'auto',
        resolution: 150,
      },
    })
    const doc = await PDFDocument.load(bytes)
    expect(doc.getPageCount()).toBe(2)
    expect(doc.getPage(0).getSize().width).toBeCloseTo(595.28 + 17.01, 1)
    expect(doc.getPage(0).getSize().height).toBeCloseTo(420.94 + 17.01, 1)
  })
})
