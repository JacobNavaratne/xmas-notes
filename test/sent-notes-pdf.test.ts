import { describe, expect, test } from 'bun:test'
import { PDFDict, PDFDocument, PDFName, PDFRawStream, PDFRef } from 'pdf-lib'
import { cleanSentNoteBody, renderSentNotesPdf } from '../orchard/sent-notes-pdf'

function pageHasImages(doc: PDFDocument, pageIndex: number): boolean {
  const xobjects = doc.getPage(pageIndex).node.Resources()?.lookup(PDFName.of('XObject'), PDFDict)
  if (!xobjects) return false
  for (const [, value] of xobjects.entries()) {
    if (value instanceof PDFRawStream) return true
    if (doc.context.lookup(value as PDFRef) instanceof PDFRawStream) return true
  }
  return false
}

describe('sent notes PDF', () => {
  test('cleans Slack markup and resolves mentions without losing indentation', () => {
    const names = new Map([
      ['U0OTHER001', 'Alex'],
      ['U0OTHER002', 'Sam'],
    ])
    const body = 'hey <@U0OTHER001> and <@U0OTHER002|Sam> *wink*\n  *\n / \\\n/___\\'
    expect(cleanSentNoteBody(body, names)).toBe('hey @Alex and @Sam wink\n  *\n / \\\n/___\\')
  })

  test('renders a minimalist PDF with anonymous notes and emojis', async () => {
    const png = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64'
    )
    const notes = Array.from({ length: 40 }, (_, i) => ({
      recipient: `Recipient ${i % 5}`,
      body: `hello number ${i} :hackshark: 🎄\n\nhope your day is lovely and full of nice things.`,
      anonymous: i % 3 === 0,
      sentAt: '2026-12-25T12:00:00.000Z',
    }))
    const bytes = await renderSentNotesPdf({
      ownerName: 'Jacob',
      notes,
      emojiAssets: new Map([
        ['hackshark', { name: 'hackshark', bytes: new Uint8Array(png), format: 'png' as const }],
      ]),
    })
    const doc = await PDFDocument.load(bytes)
    expect(bytes.length).toBeGreaterThan(10_000)
    expect(doc.getPageCount()).toBeGreaterThan(1)
    expect(Array.from({ length: doc.getPageCount() }, (_, i) => pageHasImages(doc, i)).some(Boolean)).toBe(true)
  })

  test('survives an empty sent-notes list', async () => {
    const bytes = await renderSentNotesPdf({ ownerName: 'Jacob', notes: [] })
    const doc = await PDFDocument.load(bytes)
    expect(doc.getPageCount()).toBe(1)
  })
})
