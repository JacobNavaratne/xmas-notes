// A minimalist A4 PDF of the notes someone sent, for the banner button on
// their card maker page. It is deliberately plain: one column, clear type,
// no card artwork. Custom Slack emoji are embedded as pictures and standard
// unicode emoji use Noto Emoji.

import fs from 'node:fs'
import path from 'node:path'
import { PDFDocument, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import { cleanCardBody } from './card-pdf'
import {
  emojiShortcodesIn,
  resolveCardEmojis,
  type CardEmojiAsset,
} from './card-emojis'

export interface SentNoteForPdf {
  recipient: string
  body: string
  anonymous: boolean
  sentAt?: string
}

export interface SentNotesPdfInput {
  ownerName: string
  notes: SentNoteForPdf[]
  emojiAssets?: Map<string, CardEmojiAsset>
}

const ASSET_DIR = path.join(process.cwd(), 'site', 'card')
const PAGE_W = 595.28
const PAGE_H = 841.89
const MARGIN_X = 54
const MARGIN_TOP = 52
const MARGIN_BOTTOM = 52
const CONTENT_W = PAGE_W - MARGIN_X * 2
const BODY_SIZE = 11.2
const BODY_LINE = 16.4
const META_SIZE = 8.7
const NOTE_GAP = 18

const INK: [number, number, number] = [31 / 255, 37 / 255, 46 / 255]
const MUTED: [number, number, number] = [112 / 255, 118 / 255, 127 / 255]
const ACCENT: [number, number, number] = [190 / 255, 24 / 255, 63 / 255]
const RULE: [number, number, number] = [224 / 255, 227 / 255, 232 / 255]

const fontBytesCache = new Map<string, Buffer>()
function fontBytes(rel: string): Buffer {
  let bytes = fontBytesCache.get(rel)
  if (!bytes) {
    bytes = fs.readFileSync(path.join(ASSET_DIR, 'fonts', rel))
    fontBytesCache.set(rel, bytes)
  }
  return bytes
}

let emojiCharset: Set<number> | null = null
function emojiFontCharset(): Set<number> {
  if (!emojiCharset) {
    emojiCharset = new Set<number>(
      fontkit.create(new Uint8Array(fontBytes('NotoEmoji-VF.ttf'))).characterSet
    )
  }
  return emojiCharset
}

interface FontSet {
  body: PDFFont
  title: PDFFont
  emoji: PDFFont | null
  bodyChars: Set<number>
  emojiChars: Set<number>
}

async function buildFonts(pdf: PDFDocument, text: string): Promise<FontSet> {
  pdf.registerFontkit(fontkit)
  const body = await pdf.embedFont(new Uint8Array(fontBytes('NotoSans-Regular.ttf')), {
    subset: true,
  })
  const title = await pdf.embedFont(new Uint8Array(fontBytes('zarathustra-v01.otf')))
  const bodyChars = new Set<number>(body.getCharacterSet())
  const stray = new Set<number>()
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0
    if (!bodyChars.has(cp)) stray.add(cp)
  }
  const emojiSet = emojiFontCharset()
  const needsEmoji = [...stray].some((cp) => emojiSet.has(cp))
  const emoji = needsEmoji
    ? await pdf.embedFont(new Uint8Array(fontBytes('NotoEmoji-VF.ttf')), { subset: true })
    : null
  const emojiChars = emoji ? new Set<number>(emoji.getCharacterSet()) : new Set<number>()
  return { body, title, emoji, bodyChars, emojiChars }
}

function pickFont(fonts: FontSet, cp: number): PDFFont | null {
  if (fonts.bodyChars.has(cp)) return fonts.body
  if (fonts.emoji && fonts.emojiChars.has(cp)) return fonts.emoji
  return null
}

interface TextRun {
  text: string
  font: PDFFont
}

function splitRuns(text: string, fonts: FontSet): TextRun[] {
  const runs: TextRun[] = []
  let run: TextRun | null = null
  for (const ch of text) {
    const font = pickFont(fonts, ch.codePointAt(0) ?? 0)
    if (!font) continue
    if (run && run.font === font) run.text += ch
    else {
      run = { text: ch, font }
      runs.push(run)
    }
  }
  return runs
}

const widthCaches = new WeakMap<FontSet, Map<string, number>>()

function measureRuns(text: string, fonts: FontSet, size: number): number {
  let cache = widthCaches.get(fonts)
  if (!cache) {
    cache = new Map()
    widthCaches.set(fonts, cache)
  }
  const key = `${size}|${text}`
  const hit = cache.get(key)
  if (hit !== undefined) return hit
  let width = 0
  for (const run of splitRuns(text, fonts)) width += run.font.widthOfTextAtSize(run.text, size)
  cache.set(key, width)
  return width
}

function drawRuns(
  page: PDFPage,
  text: string,
  opts: {
    x: number
    y: number
    size: number
    fonts: FontSet
    color: [number, number, number]
    advance?: boolean
  }
): number {
  let x = opts.x
  const runs = splitRuns(text, opts.fonts)
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i]!
    page.drawText(run.text, {
      x,
      y: opts.y,
      size: opts.size,
      font: run.font,
      color: rgb(opts.color[0], opts.color[1], opts.color[2]),
    })
    if (opts.advance !== false || i < runs.length - 1) {
      x += run.font.widthOfTextAtSize(run.text, opts.size)
    }
  }
  return x
}

function drawTextTop(
  page: PDFPage,
  text: string,
  opts: {
    x: number
    top: number
    size: number
    fonts: FontSet
    color: [number, number, number]
    font?: PDFFont
  }
): void {
  if (!text) return
  const baseline = PAGE_H - (opts.top + opts.size * 0.78)
  if (opts.font) {
    page.drawText(text, {
      x: opts.x,
      y: baseline,
      size: opts.size,
      font: opts.font,
      color: rgb(opts.color[0], opts.color[1], opts.color[2]),
    })
    return
  }
  drawRuns(page, text, {
    x: opts.x,
    y: baseline,
    size: opts.size,
    fonts: opts.fonts,
    color: opts.color,
    advance: false,
  })
}

interface EmojiHandle {
  image: PDFImage
  aspect: number
}

type EmojiMap = Map<string, EmojiHandle>

interface InlineSegment {
  type: 'text' | 'emoji'
  text?: string
  handle?: EmojiHandle
}

function emojiBox(handle: EmojiHandle, size: number): { width: number; height: number } {
  const height = size * 1.05
  return { width: height * handle.aspect, height }
}

function pushText(segments: InlineSegment[], text: string): void {
  if (!text) return
  const last = segments[segments.length - 1]
  if (last && last.type === 'text') last.text = (last.text ?? '') + text
  else segments.push({ type: 'text', text })
}

function appendSegment(segments: InlineSegment[], segment: InlineSegment): void {
  if (segment.type === 'text') pushText(segments, segment.text ?? '')
  else segments.push(segment)
}

function parseWord(raw: string, emoji: EmojiMap): InlineSegment[] {
  const segments: InlineSegment[] = []
  let last = 0
  for (const match of raw.matchAll(/:([a-zA-Z0-9_+-]+):/g)) {
    const start = match.index ?? 0
    if (start > last) pushText(segments, raw.slice(last, start))
    const name = String(match[1] ?? '').toLowerCase()
    const handle = emoji.get(name)
    if (handle) segments.push({ type: 'emoji', handle })
    else pushText(segments, match[0])
    last = start + match[0].length
  }
  if (last < raw.length) pushText(segments, raw.slice(last))
  return segments
}

function measureSegments(segments: InlineSegment[], fonts: FontSet, size: number): number {
  let width = 0
  for (const segment of segments) {
    if (segment.type === 'text') width += measureRuns(segment.text ?? '', fonts, size)
    else if (segment.handle) width += emojiBox(segment.handle, size).width
  }
  return width
}

function wrapInline(
  text: string,
  fonts: FontSet,
  size: number,
  maxWidth: number,
  emoji: EmojiMap
): InlineSegment[][] {
  const lines: InlineSegment[][] = []
  const spaceWidth = measureRuns(' ', fonts, size)

  for (const para of text.split('\n')) {
    if (para.trim().length === 0) {
      if (lines.length > 0 && (lines[lines.length - 1]?.length ?? 0) > 0) lines.push([])
      continue
    }
    let line: InlineSegment[] = []
    let lineWidth = 0
    const commit = () => {
      if (line.length > 0) {
        lines.push(line)
        line = []
        lineWidth = 0
      }
    }
    const appendTextWidth = (value: string, width: number) => {
      if (!value) return
      pushText(line, value)
      lineWidth += width
    }
    const addWord = (word: InlineSegment[], width: number) => {
      for (const segment of word) {
        if (segment.type === 'text') pushText(line, segment.text ?? '')
        else appendSegment(line, segment)
      }
      lineWidth += width
    }
    const tokens = para.match(/ +|[^ ]+/g) ?? []
    for (const token of tokens) {
      if (token[0] === ' ') {
        const width = spaceWidth * token.length
        if (line.length === 0 || lineWidth + width <= maxWidth + 0.01) appendTextWidth(token, width)
        else commit()
        continue
      }
      const word = parseWord(token, emoji)
      if (word.length === 0) continue
      const wordWidth = measureSegments(word, fonts, size)
      if (lineWidth + wordWidth <= maxWidth + 0.01) {
        addWord(word, wordWidth)
        continue
      }
      if (line.length > 0) commit()
      if (wordWidth <= maxWidth + 0.01) {
        addWord(word, wordWidth)
        continue
      }
      for (const segment of word) {
        if (segment.type === 'emoji' && segment.handle) {
          const width = emojiBox(segment.handle, size).width
          if (line.length > 0 && lineWidth + width > maxWidth + 0.01) commit()
          appendSegment(line, segment)
          lineWidth += width
        } else if (segment.type === 'text') {
          for (const ch of segment.text ?? '') {
            const width = measureRuns(ch, fonts, size)
            if (line.length > 0 && lineWidth + width > maxWidth + 0.01) commit()
            pushText(line, ch)
            lineWidth += width
          }
        }
      }
    }
    commit()
  }
  while (lines.length > 1 && (lines[lines.length - 1]?.length ?? 0) === 0) lines.pop()
  return lines.length > 0 ? lines : [[]]
}

function drawSegments(
  page: PDFPage,
  segments: InlineSegment[],
  opts: {
    x: number
    top: number
    size: number
    fonts: FontSet
    color: [number, number, number]
  }
): void {
  let x = opts.x
  const baseline = PAGE_H - (opts.top + opts.size * 0.78)
  for (let i = 0; i < segments.length; i++) {
    const segment = segments[i]!
    if (segment.type === 'text' && segment.text) {
      x = drawRuns(page, segment.text, {
        x,
        y: baseline,
        size: opts.size,
        fonts: opts.fonts,
        color: opts.color,
        advance: i < segments.length - 1,
      })
    } else if (segment.handle) {
      const { width, height } = emojiBox(segment.handle, opts.size)
      page.drawImage(segment.handle.image, {
        x,
        y: PAGE_H - (opts.top + opts.size * 0.04 + height),
        width,
        height,
      })
      x += width
    }
  }
}

async function embedEmoji(
  pdf: PDFDocument,
  assets: Map<string, CardEmojiAsset>
): Promise<EmojiMap> {
  const out: EmojiMap = new Map()
  for (const [name, asset] of assets) {
    try {
      const image =
        asset.format === 'jpg' ? await pdf.embedJpg(asset.bytes) : await pdf.embedPng(asset.bytes)
      out.set(name.toLowerCase(), { image, aspect: image.width / image.height })
    } catch {
      // A broken emoji image just stays as its shortcode text.
    }
  }
  return out
}

// Replace Slack mentions with readable names before the usual card cleanup
// (which strips markdown while preserving indentation and line breaks).
export function cleanSentNoteBody(raw: string, names?: Map<string, string>): string {
  const withMentions = String(raw ?? '').replace(
    /<@([UW][A-Z0-9]+)(?:\|([^>]+))?>/g,
    (_, id: string, label?: string) => {
      const name = String(label || names?.get(id) || 'someone').replace(/^@+/, '')
      return `@${name}`
    }
  )
  return cleanCardBody(withMentions)
}

function sentDateLabel(sentAt: string | undefined): string {
  if (!sentAt) return ''
  const d = new Date(sentAt)
  if (Number.isNaN(d.getTime())) return ''
  return d.toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    timeZone: 'UTC',
  })
}

export async function renderSentNotesPdf(input: SentNotesPdfInput): Promise<Uint8Array> {
  const notes = input.notes
  let emojiAssets = input.emojiAssets
  if (!emojiAssets) {
    const wanted = new Set<string>()
    for (const note of notes) {
      for (const name of emojiShortcodesIn(note.body)) wanted.add(name)
    }
    emojiAssets = wanted.size > 0 ? await resolveCardEmojis(wanted) : new Map()
  }

  const pdf = await PDFDocument.create()
  pdf.setTitle('notes you sent · christmas notes')
  pdf.setAuthor('christmas notes')
  pdf.setSubject('Notes sent from christmas notes')

  const allText = [
    input.ownerName,
    ...notes.map((n) => `${n.recipient}\n${n.body}`),
  ].join('\n')
  const fonts = await buildFonts(pdf, allText)
  const emoji = await embedEmoji(pdf, emojiAssets)
  const pages: PDFPage[] = []
  let page: PDFPage
  let top = MARGIN_TOP

  const newPage = () => {
    page = pdf.addPage([PAGE_W, PAGE_H])
    pages.push(page)
    top = MARGIN_TOP
    return page
  }
  const room = (height: number) => top + height <= PAGE_H - MARGIN_BOTTOM
  const ensure = (height: number) => {
    if (!room(height)) newPage()
  }

  newPage()
  drawTextTop(page!, 'CHRISTMAS NOTES', {
    x: MARGIN_X,
    top,
    size: 7.6,
    fonts,
    color: ACCENT,
  })
  top += 11
  drawTextTop(page!, 'notes you sent', {
    x: MARGIN_X,
    top,
    size: 30,
    fonts,
    color: INK,
    font: fonts.title,
  })
  top += 35
  const countLabel = `${notes.length} ${notes.length === 1 ? 'note' : 'notes'}`
  drawTextTop(page!, `${input.ownerName} · ${countLabel}`, {
    x: MARGIN_X,
    top,
    size: 9.8,
    fonts,
    color: MUTED,
  })
  top += 15
  page!.drawLine({
    start: { x: MARGIN_X, y: PAGE_H - top },
    end: { x: PAGE_W - MARGIN_X, y: PAGE_H - top },
    thickness: 0.7,
    color: rgb(RULE[0], RULE[1], RULE[2]),
  })
  top += 20

  if (notes.length === 0) {
    drawTextTop(page!, 'no sent notes yet.', {
      x: MARGIN_X,
      top,
      size: BODY_SIZE,
      fonts,
      color: MUTED,
    })
  }

  const wrapCache = new Map<string, InlineSegment[][]>()
  let processed = 0
  for (const note of notes) {
    ensure(12 + BODY_LINE)
    const tags = [note.anonymous ? 'anonymous' : '', sentDateLabel(note.sentAt)].filter(Boolean)
    const meta = `to ${note.recipient}${tags.length > 0 ? `  ·  ${tags.join(' · ')}` : ''}`
    drawTextTop(page!, meta, {
      x: MARGIN_X,
      top,
      size: META_SIZE,
      fonts,
      color: MUTED,
    })
    top += 12

    const cleanBody = String(note.body ?? '').replace(/^\n+|\n+$/g, '')
    let lines = wrapCache.get(cleanBody)
    if (!lines) {
      lines = cleanBody.trim().length > 0 ? wrapInline(cleanBody, fonts, BODY_SIZE, CONTENT_W, emoji) : []
      if (cleanBody.trim().length > 0) wrapCache.set(cleanBody, lines)
    }
    if (lines.length === 0) {
      ensure(BODY_LINE)
      drawTextTop(page!, '(no note text)', {
        x: MARGIN_X,
        top,
        size: BODY_SIZE,
        fonts,
        color: MUTED,
      })
      top += BODY_LINE
    } else {
      for (const segments of lines) {
        const lineHeight = segments.length > 0 ? BODY_LINE : BODY_LINE * 0.55
        if (!room(lineHeight)) {
          newPage()
          if (segments.length === 0) continue
        }
        if (segments.length > 0) {
          drawSegments(page!, segments, {
            x: MARGIN_X,
            top,
            size: BODY_SIZE,
            fonts,
            color: INK,
          })
        }
        top += lineHeight
      }
    }
    top += NOTE_GAP
    processed += 1
    // Let other requests run between batches of notes: a full sent-notes PDF
    // can be dozens of pages, and holding the event loop for all of it would
    // stall every other request on the box.
    if (processed % 20 === 0) await new Promise<void>((resolve) => setTimeout(resolve, 0))
  }

  for (let i = 0; i < pages.length; i++) {
    const label = `${i + 1} / ${pages.length}`
    const width = fonts.body.widthOfTextAtSize(label, 7.5)
    pages[i]!.drawText(label, {
      x: (PAGE_W - width) / 2,
      y: 26,
      size: 7.5,
      font: fonts.body,
      color: rgb(MUTED[0], MUTED[1], MUTED[2]),
    })
  }

  return await pdf.save()
}
