// Server-side PDF card generator: original card art on page 1 (back + front),
// border and notes on page 2 (inside double page). Uses the same Zarathustra
// font as the card artwork.

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { PDFDocument, rgb, type PDFFont, type PDFImage, type PDFPage } from 'pdf-lib'
import fontkit from '@pdf-lib/fontkit'
import {
  emojiShortcodesIn,
  resolveCardEmojis,
  type CardEmojiAsset,
} from './card-emojis'

export interface CardOptions {
  paper: 'a4' | 'a5'
  style: CardStyleName
  noteStyle: 'classic' | 'compact' | 'dividers'
  textSize: 'auto' | 'small' | 'medium' | 'large'
  showSenders: boolean
  showCat: boolean
  foldMarks: boolean
  resolution: 150 | 300 | 600
}

export interface CardNote {
  sender: string
  body: string
  anonymous: boolean
}

export type CardStyleName = 'classic' | 'evergreen' | 'midnight' | 'snow' | 'gold'

export const CARD_OPTION_DEFAULTS: CardOptions = {
  paper: 'a4',
  style: 'classic',
  noteStyle: 'classic',
  textSize: 'auto',
  showSenders: true,
  showCat: true,
  foldMarks: false,
  resolution: 300,
}

export const CARD_STYLES: Record<
  CardStyleName,
  { label: string; paper: [number, number, number]; border: [number, number, number]; ink: [number, number, number]; accent: [number, number, number] }
> = {
  classic: {
    label: 'classic red',
    paper: [1, 238 / 255, 240 / 255],
    border: [236 / 255, 55 / 255, 80 / 255],
    ink: [62 / 255, 34 / 255, 35 / 255],
    accent: [178 / 255, 58 / 255, 74 / 255],
  },
  evergreen: {
    label: 'evergreen',
    paper: [241 / 255, 247 / 255, 237 / 255],
    border: [31 / 255, 122 / 255, 82 / 255],
    ink: [31 / 255, 42 / 255, 34 / 255],
    accent: [23 / 255, 99 / 255, 67 / 255],
  },
  midnight: {
    label: 'midnight blue',
    paper: [244 / 255, 241 / 255, 234 / 255],
    border: [43 / 255, 58 / 255, 103 / 255],
    ink: [35 / 255, 36 / 255, 58 / 255],
    accent: [74 / 255, 91 / 255, 140 / 255],
  },
  snow: {
    label: 'snow',
    paper: [243 / 255, 250 / 255, 252 / 255],
    border: [58 / 255, 143 / 255, 183 / 255],
    ink: [31 / 255, 46 / 255, 54 / 255],
    accent: [43 / 255, 108 / 255, 140 / 255],
  },
  gold: {
    label: 'warm gold',
    paper: [1, 248 / 255, 234 / 255],
    border: [184 / 255, 134 / 255, 46 / 255],
    ink: [51 / 255, 36 / 255, 24 / 255],
    accent: [140 / 255, 100 / 255, 28 / 255],
  },
}

export function normalizeCardOptions(raw: Record<string, unknown> | undefined): CardOptions {
  const r = raw ?? {}
  const paper = r.paper === 'a5' ? 'a5' : 'a4'
  const style = (['classic', 'evergreen', 'midnight', 'snow', 'gold'] as string[]).includes(String(r.style))
    ? (r.style as CardStyleName)
    : 'classic'
  const noteStyle = (['classic', 'compact', 'dividers'] as string[]).includes(String(r.noteStyle))
    ? (r.noteStyle as CardOptions['noteStyle'])
    : 'classic'
  const textSize = (['auto', 'small', 'medium', 'large'] as string[]).includes(String(r.textSize))
    ? (r.textSize as CardOptions['textSize'])
    : 'auto'
  const resolution = [150, 300, 600].includes(Number(r.resolution))
    ? (Number(r.resolution) as CardOptions['resolution'])
    : 300
  return {
    paper,
    style,
    noteStyle,
    textSize,
    showSenders: r.showSenders !== false && r.showSenders !== 'false' && r.showSenders !== 0,
    showCat: r.showCat !== false && r.showCat !== 'false' && r.showCat !== 0,
    foldMarks: r.foldMarks === true || r.foldMarks === 'true' || r.foldMarks === 1,
    resolution,
  }
}

const A4_W = 841.8898
const A4_H = 595.2756
// Print bleed: 3 mm of extra art past each trimmed edge, in points, so a
// slightly off cut still lands on colour.
const BLEED = 8.50394
const ASSET_DIR = path.join(process.cwd(), 'site', 'card')
let cachedFontBytes: Buffer | null = null

function fontBytes(): Buffer {
  if (!cachedFontBytes) cachedFontBytes = fs.readFileSync(path.join(ASSET_DIR, 'fonts', 'zarathustra-v01.otf'))
  return cachedFontBytes
}

// Fallback fonts: the Zarathustra design font only covers Latin, so notes in
// Cyrillic or Greek (and raw unicode emoji) used to be dropped character by
// character. These cover the rest. Each is embedded into a PDF only when a
// note actually needs it, so every other card stays exactly as it was.
const FALLBACK_FONTS: { file: string; bytes: Buffer; charset: Set<number> }[] = [
  { file: 'NotoSans-Regular.ttf', bytes: null!, charset: null! },
  { file: 'NotoEmoji-VF.ttf', bytes: null!, charset: null! },
]

function fallbackFonts(): { bytes: Buffer; charset: Set<number> }[] {
  if (FALLBACK_FONTS[0]!.bytes === null) {
    for (const fallback of FALLBACK_FONTS) {
      const bytes = fs.readFileSync(path.join(ASSET_DIR, 'fonts', fallback.file))
      fallback.bytes = bytes
      fallback.charset = new Set<number>(fontkit.create(new Uint8Array(bytes)).characterSet)
    }
  }
  return FALLBACK_FONTS
}

// The font set a card is drawn with: the design font first, then fallbacks.
// A character is drawn with the first font that has a glyph for it.
interface CardFonts {
  layers: { font: PDFFont; charset: Set<number> }[]
}

function pickFont(fonts: CardFonts, cp: number): PDFFont | null {
  for (const layer of fonts.layers) {
    if (layer.charset.has(cp)) return layer.font
  }
  return null
}

// Embed a fallback font, preferring a subset so emoji-heavy cards stay small.
async function embedFallback(pdf: PDFDocument, bytes: Buffer): Promise<PDFFont> {
  try {
    return await pdf.embedFont(new Uint8Array(bytes), { subset: true })
  } catch {
    return await pdf.embedFont(new Uint8Array(bytes))
  }
}

// Build the font set for one card. Fallbacks join only when the card's text
// has characters the design font cannot draw.
async function buildCardFonts(pdf: PDFDocument, primary: PDFFont, rawText: string): Promise<CardFonts> {
  const layers: { font: PDFFont; charset: Set<number> }[] = [
    { font: primary, charset: new Set(primary.getCharacterSet()) },
  ]
  // Which code points some already-added layer can draw, kept apart from the
  // primary layer's own charset.
  const covered = new Set(layers[0]!.charset)
  const wanted = new Set<number>()
  for (const ch of rawText) wanted.add(ch.codePointAt(0) ?? 0)
  for (const fallback of fallbackFonts()) {
    let needed = false
    for (const cp of wanted) {
      if (fallback.charset.has(cp) && !covered.has(cp)) {
        needed = true
        break
      }
    }
    if (!needed) continue
    const font = await embedFallback(pdf, fallback.bytes)
    const charset = new Set(font.getCharacterSet())
    layers.push({ font, charset })
    for (const cp of charset) covered.add(cp)
  }
  return { layers }
}

// One stretch of characters drawn with a single font.
interface FontRun {
  text: string
  font: PDFFont
}

function splitRuns(text: string, fonts: CardFonts): FontRun[] {
  const runs: FontRun[] = []
  let run: FontRun | null = null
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

// Width of text that may mix the design font with fallbacks.
function measureRuns(text: string, fonts: CardFonts, size: number): number {
  let width = 0
  for (const run of splitRuns(text, fonts)) width += run.font.widthOfTextAtSize(run.text, size)
  return width
}

function drawRuns(
  page: PDFPage,
  text: string,
  opts: {
    x: number
    y: number
    size: number
    fonts: CardFonts
    color: [number, number, number]
    opacity?: number
  }
): number {
  let x = opts.x
  for (const run of splitRuns(text, opts.fonts)) {
    page.drawText(run.text, {
      x,
      y: opts.y,
      size: opts.size,
      font: run.font,
      color: rgb(opts.color[0], opts.color[1], opts.color[2]),
      opacity: opts.opacity ?? 1,
    })
    x += run.font.widthOfTextAtSize(run.text, opts.size)
  }
  return x
}

function cleanTextForFont(text: string, fonts: CardFonts): string {
  let out = ''
  let lastSpace = false
  for (const ch of String(text ?? '')) {
    if (ch === '\r') continue
    if (ch === '\n') {
      if (out && !out.endsWith('\n')) out += '\n'
      lastSpace = false
      continue
    }
    if (ch === '\t') {
      if (!lastSpace) out += ' '
      lastSpace = true
      continue
    }
    if (!pickFont(fonts, ch.codePointAt(0) ?? 0)) continue
    if (ch === ' ') {
      if (!lastSpace) out += ' '
      lastSpace = true
      continue
    }
    out += ch
    lastSpace = false
  }
  return out.replace(/[ \t]+\n/g, '\n').trim()
}

function wrapText(text: string, fonts: CardFonts, size: number, maxWidth: number): string[] {
  const lines: string[] = []
  const paragraphs = text.split('\n')
  for (const para of paragraphs) {
    const words = para.split(/\s+/).filter(Boolean)
    if (words.length === 0) {
      // preserve intentional blank lines, but avoid leading/trailing blanks
      if (lines.length > 0 && lines[lines.length - 1] !== '') lines.push('')
      continue
    }
    let current = ''
    const pushWord = (word: string) => {
      const candidate = current ? current + ' ' + word : word
      if (measureRuns(candidate, fonts, size) <= maxWidth) {
        current = candidate
        return
      }
      if (current) {
        lines.push(current)
        current = ''
      }
      if (measureRuns(word, fonts, size) <= maxWidth) {
        current = word
        return
      }
      // very long word: break by character
      let part = ''
      for (const ch of word) {
        if (part && measureRuns(part + ch, fonts, size) > maxWidth) {
          lines.push(part)
          part = ''
        }
        part += ch
      }
      if (part) current = part
    }
    for (const word of words) pushWord(word)
    if (current) lines.push(current)
  }
  while (lines.length > 1 && lines[lines.length - 1] === '') lines.pop()
  return lines.length > 0 ? lines : ['']
}

function drawTextTop(
  page: PDFPage,
  text: string,
  opts: { x: number; top: number; size: number; fonts: CardFonts; color: [number, number, number]; pageH: number; opacity?: number }
): void {
  if (!text) return
  const baseline = opts.pageH - (opts.top + opts.size * 0.78)
  drawRuns(page, text, {
    x: opts.x,
    y: baseline,
    size: opts.size,
    fonts: opts.fonts,
    color: opts.color,
    opacity: opts.opacity,
  })
}

// Slack reads *x*, _x_ and ~x~ as markup only when the marks hug a word:
// nothing but a space or an opening bracket before, no space just inside
// either mark, and a space or punctuation after. Anything looser is somebody
// drawing with the characters ("* * *" is a row of baubles, " _|_ " a tree
// stump), so there must also be a letter, digit or emoji in between.
function stripWrap(text: string, mark: '*' | '_' | '~'): string {
  // Unicode mode only allows escaping syntax characters, and * is the one.
  const m = mark === '*' ? '\\*' : mark
  const pattern = new RegExp(
    `(^|[\\s(\\[])${m}(?=\\S)(?=[^${m}\\n]*[\\p{L}\\p{N}\\p{Extended_Pictographic}])([^${m}\\n]*?\\S)${m}(?=[\\s.,!?;:)\\]]|$)`,
    'gmu'
  )
  return text.replace(pattern, '$1$2')
}

// Turn Slack mrkdwn/mentions into plain card text (the notes are stored as
// Slack markdown; the card is printed plain).
export function cleanCardBody(raw: string): string {
  const text = String(raw ?? '')
    .replace(/\r\n?/g, '\n')
    .replace(/\t/g, '    ')
    .replace(/<@[UW][A-Z0-9]+(?:\|([^>]+))?>/g, (_, name) => (name ? `@${String(name).replace(/^@+/, '')}` : '@someone'))
    .replace(/<#C[A-Z0-9]+(?:\|([^>]+))?>/g, (_, name) => (name ? `#${String(name).replace(/^#+/, '')}` : '#channel'))
    .replace(/<!subteam\^[A-Z0-9]+(?:\|([^>]+))?>/g, (_, name) => (name ? `@${String(name).replace(/^@+/, '')}` : '@group'))
    .replace(/<!(here|channel|everyone)>/g, (_, which) => `@${which}`)
    .replace(/<(https?:\/\/[^|>]+)\|([^>]+)>/g, '$2')
    .replace(/<((?:https?:\/\/|mailto:)[^>]+)>/g, '$1')
  // Keep indentation, repeated spaces and line breaks: they are what ASCII
  // art pasted into a note is built out of.
  return stripWrap(stripWrap(stripWrap(text, '*'), '_'), '~')
    .replace(/```/g, '')
    .replace(/`([^`\n]+)`/g, '$1')
}

function senderNamesForBack(notes: CardNote[]): string[] {
  const names: string[] = []
  const seen = new Set<string>()
  for (const n of notes) {
    const name = n.anonymous ? 'anon' : String(n.sender || '').trim()
    if (!name) continue
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    names.push(name)
  }
  names.sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }))
  return names
}

function drawBackAddress(
  page: PDFPage,
  fonts: CardFonts,
  toName: string,
  names: string[],
  s: number,
  pageH: number
): void {
  const ink: [number, number, number] = [62 / 255, 34 / 255, 35 / 255]
  const x = 26.8 * s
  const maxWidth = (420.9449 - 26.8 - 18) * s
  const labelSize = 18 * s
  const fromLabelTop = 166.7 * s
  const namesTop = 191.5 * s
  const bottomLimit = 545 * s
  const namesText = names.join(', ')
  const toText = toName.trim() || 'you'

  let listSize = 18 * s
  let fromLines: string[] = []
  let toLines: string[] = []
  let toLabelTop = 0
  for (; listSize >= 7 * s; listSize -= 0.5 * s) {
    fromLines = namesText ? wrapText(namesText, fonts, listSize, maxWidth) : []
    const fromLineH = listSize * 1.22
    const fromHeight = fromLines.length * fromLineH
    toLabelTop = namesTop + fromHeight + 20 * s
    if (fromLines.length === 0) toLabelTop = namesTop
    toLines = wrapText(toText, fonts, labelSize, maxWidth)
    const toNamesTop = toLabelTop + labelSize * 1.3
    const toBottom = toNamesTop + toLines.length * labelSize * 1.22
    if (toBottom <= bottomLimit) break
  }
  if (!fromLines.length && namesText) {
    fromLines = wrapText(namesText, fonts, 7 * s, maxWidth)
  }
  drawTextTop(page, 'From:', { x, top: fromLabelTop, size: labelSize, fonts, color: ink, pageH })
  const fromLineH = listSize * 1.22
  fromLines.forEach((line, i) => {
    drawTextTop(page, line, { x, top: namesTop + i * fromLineH, size: listSize, fonts, color: ink, pageH })
  })
  if (fromLines.length === 0) toLabelTop = namesTop - 4 * s
  const fromHeight = fromLines.length * fromLineH
  toLabelTop = Math.max(namesTop + fromHeight + 20 * s, toLabelTop)
  drawTextTop(page, 'To:', { x, top: toLabelTop, size: labelSize, fonts, color: ink, pageH })
  const toNamesTop = toLabelTop + labelSize * 1.3
  toLines.forEach((line, i) => {
    drawTextTop(page, line, { x, top: toNamesTop + i * labelSize * 1.22, size: labelSize, fonts, color: ink, pageH })
  })
}

interface EmojiHandle {
  image: PDFImage
  aspect: number
}

type EmojiMap = Map<string, EmojiHandle>

type InlineSegment =
  | { type: 'text'; text: string }
  | { type: 'emoji'; name: string; handle: EmojiHandle }

interface LinePiece {
  kind: 'sender' | 'body' | 'compact' | 'divider'
  text?: string
  segments?: InlineSegment[]
  prefix?: string
  height: number
  size: number
}

interface ContentBox {
  x: number
  width: number
  top: number
  bottom: number
}

interface PlacedLine extends LinePiece {
  x: number
  top: number
}

function emojiBox(handle: EmojiHandle, size: number): { width: number; height: number } {
  const height = size * 1.02
  return { width: height * handle.aspect, height }
}

function pushTextSegment(segments: InlineSegment[], text: string): void {
  if (!text) return
  const last = segments[segments.length - 1]
  if (last && last.type === 'text') last.text += text
  else segments.push({ type: 'text', text })
}

function appendSegment(segments: InlineSegment[], segment: InlineSegment): void {
  if (segment.type === 'text') pushTextSegment(segments, segment.text)
  else segments.push(segment)
}

function parseWord(raw: string, fonts: CardFonts, emoji: EmojiMap): InlineSegment[] {
  const segments: InlineSegment[] = []
  let last = 0
  for (const match of raw.matchAll(/:([a-zA-Z0-9_+-]+):/g)) {
    const start = match.index ?? 0
    if (start > last) {
      const text = cleanTextForFont(raw.slice(last, start), fonts)
      if (text) pushTextSegment(segments, text)
    }
    const name = String(match[1] ?? '').toLowerCase()
    const handle = emoji.get(name)
    if (handle) {
      segments.push({ type: 'emoji', name, handle })
    } else {
      const text = cleanTextForFont(match[0], fonts)
      if (text) pushTextSegment(segments, text)
    }
    last = start + match[0].length
  }
  if (last < raw.length) {
    const text = cleanTextForFont(raw.slice(last), fonts)
    if (text) pushTextSegment(segments, text)
  }
  return segments
}

function measureSegments(segments: InlineSegment[], fonts: CardFonts, size: number): number {
  let width = 0
  for (const segment of segments) {
    if (segment.type === 'text') width += measureRuns(segment.text, fonts, size)
    else width += emojiBox(segment.handle, size).width
  }
  return width
}

function wrapInline(
  text: string,
  fonts: CardFonts,
  size: number,
  maxWidth: number,
  emoji: EmojiMap,
  firstMaxWidth = maxWidth
): InlineSegment[][] {
  const lines: InlineSegment[][] = []
  let firstLinePending = true
  const limit = () => (firstLinePending ? firstMaxWidth : maxWidth)
  const pushLine = (segments: InlineSegment[]) => {
    lines.push(segments)
    firstLinePending = false
  }
  const spaceWidth = measureRuns(' ', fonts, size)
  for (const para of text.split('\n')) {
    if (para.trim().length === 0) {
      if (lines.length > 0 && (lines[lines.length - 1]?.length ?? 0) > 0) pushLine([])
      continue
    }
    let line: InlineSegment[] = []
    let lineWidth = 0
    const commit = () => {
      if (line.length > 0) {
        pushLine(line)
        line = []
        lineWidth = 0
      }
    }
    const addText = (text: string) => {
      if (!text) return
      pushTextSegment(line, text)
      lineWidth += measureRuns(text, fonts, size)
    }
    const addWord = (word: InlineSegment[]) => {
      for (const segment of word) {
        if (segment.type === 'text') addText(segment.text)
        else {
          appendSegment(line, segment)
          lineWidth += emojiBox(segment.handle, size).width
        }
      }
    }
    // Keep runs of spaces and leading indentation intact for ASCII art.
    const tokens = para.match(/ +|[^ ]+/g) ?? []
    for (const rawToken of tokens) {
      if (rawToken[0] === ' ') {
        const width = spaceWidth * rawToken.length
        if (line.length === 0 || lineWidth + width <= limit() + 0.01) addText(rawToken)
        else commit()
        continue
      }
      const word = parseWord(rawToken, fonts, emoji)
      if (word.length === 0) continue
      const wordWidth = measureSegments(word, fonts, size)
      if (lineWidth + wordWidth <= limit() + 0.01) {
        addWord(word)
        continue
      }
      if (line.length > 0) commit()
      if (wordWidth <= limit() + 0.01) {
        addWord(word)
        continue
      }
      // A single word wider than the box: break between characters/emoji.
      for (const segment of word) {
        if (segment.type === 'emoji') {
          const width = emojiBox(segment.handle, size).width
          if (line.length > 0 && lineWidth + width > limit() + 0.01) commit()
          appendSegment(line, segment)
          lineWidth += width
        } else {
          for (const ch of segment.text) {
            const width = measureRuns(ch, fonts, size)
            if (line.length > 0 && lineWidth + width > limit() + 0.01) commit()
            pushTextSegment(line, ch)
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

function buildNoteLinePieces(
  notes: CardNote[],
  fonts: CardFonts,
  opts: {
    bodySize: number
    senderSize: number
    showSenders: boolean
    noteStyle: CardOptions['noteStyle']
    boxWidth: number
    emoji: EmojiMap
  }
): LinePiece[][] {
  const { bodySize, senderSize, showSenders, noteStyle, boxWidth, emoji } = opts
  const bodyLineH = bodySize * 1.22
  const senderLineH = senderSize * 1.32
  const cleaned = notes.map((n) => ({
    sender: cleanTextForFont(n.sender || (n.anonymous ? 'anon' : ''), fonts),
    body: String(n.body ?? ''),
  }))
  return cleaned.map((n, idx) => {
    const pieces: LinePiece[] = []
    const pushSender = () => {
      if (!n.sender) return
      for (const line of wrapText(n.sender, fonts, senderSize, boxWidth)) {
        pieces.push({ kind: 'sender', text: line, height: senderLineH, size: senderSize })
      }
    }
    const pushBody = (firstMaxWidth?: number) => {
      for (const segments of wrapInline(n.body, fonts, bodySize, boxWidth, emoji, firstMaxWidth)) {
        pieces.push({ kind: 'body', segments, height: bodyLineH, size: bodySize })
      }
    }
    if (noteStyle === 'compact' && showSenders && n.sender) {
      const prefix = `${n.sender}: `
      const prefixW = measureRuns(prefix, fonts, bodySize)
      if (prefixW < boxWidth * 0.75) {
        const bodyLines = wrapInline(
          n.body,
          fonts,
          bodySize,
          boxWidth,
          emoji,
          Math.max(24, boxWidth - prefixW)
        )
        pieces.push({
          kind: 'compact',
          prefix,
          segments: bodyLines[0] ?? [],
          height: bodyLineH,
          size: bodySize,
        })
        for (let i = 1; i < bodyLines.length; i++) {
          pieces.push({ kind: 'body', segments: bodyLines[i] ?? [], height: bodyLineH, size: bodySize })
        }
      } else {
        pushSender()
        pushBody()
      }
    } else {
      if (showSenders && n.sender) pushSender()
      pushBody()
    }
    const gap = noteStyle === 'compact' ? 4.5 : 8.5
    if (noteStyle === 'dividers' && idx < cleaned.length - 1) {
      pieces.push({ kind: 'divider', text: '', height: gap + 4, size: bodySize })
    } else {
      pieces.push({ kind: 'body', segments: [], text: '', height: gap, size: bodySize })
    }
    return pieces
  })
}

function placeGroup(pieces: LinePiece[], box: ContentBox): PlacedLine[] | null {
  let top = box.top
  const out: PlacedLine[] = []
  for (const piece of pieces) {
    if (top + piece.height > box.bottom + 0.01) return null
    out.push({ ...piece, x: box.x, top })
    top += piece.height
  }
  return out
}

function fitNotes(
  notes: CardNote[],
  fonts: CardFonts,
  opts: {
    baseSize: number
    senderRatio: number
    showSenders: boolean
    noteStyle: CardOptions['noteStyle']
    emoji: EmojiMap
  },
  boxes: ContentBox[]
): PlacedLine[][] | null {
  let bodySize = opts.baseSize
  const minSize = Math.max(2.6, opts.baseSize * 0.22)
  for (; bodySize >= minSize; bodySize -= 0.4) {
    const senderSize = Math.max(2.4, bodySize * opts.senderRatio)
    const boxWidth = boxes[0]!.width
    const notePieces = buildNoteLinePieces(notes, fonts, {
      bodySize,
      senderSize,
      showSenders: opts.showSenders,
      noteStyle: opts.noteStyle,
      boxWidth,
      emoji: opts.emoji,
    })

    // Prefer a balanced left/right split of whole notes so a short card fills
    // both inside pages instead of putting everything on the left page.
    const heights = notePieces.map((p) => p.reduce((a, x) => a + x.height, 0))
    const total = heights.reduce((a, b) => a + b, 0)
    const boxH = boxes[0]!.bottom - boxes[0]!.top
    if (notePieces.length === 1 && heights[0]! <= boxH) {
      const mg = placeGroup(notePieces[0]!, boxes[0]!)
      if (mg) return [mg, []]
    }
    let bestSplit = -1
    let bestMax = Infinity
    let leftH = 0
    for (let i = 1; i < notePieces.length; i++) {
      leftH += heights[i - 1]!
      const rightH = total - leftH
      if (leftH <= boxH + 0.01 && rightH <= boxH + 0.01) {
        const m = Math.max(leftH, rightH)
        if (m < bestMax) {
          bestMax = m
          bestSplit = i
        }
      }
    }
    if (bestSplit > 0) {
      const left = placeGroup(notePieces.slice(0, bestSplit).flat(), boxes[0]!)
      const right = placeGroup(notePieces.slice(bestSplit).flat(), boxes[1]!)
      if (left && right) return [left, right]
    }

    // Fallback for a single very long note: split lines across the pages.
    const placed: PlacedLine[][] = boxes.map(() => [])
    let boxIdx = 0
    let top = boxes[0]!.top
    let ok = true
    for (const pieces of notePieces) {
      for (const piece of pieces) {
        if (top + piece.height > boxes[boxIdx]!.bottom + 0.01) {
          boxIdx += 1
          if (boxIdx >= boxes.length) {
            ok = false
            break
          }
          top = boxes[boxIdx]!.top
        }
        placed[boxIdx]!.push({ ...piece, x: boxes[boxIdx]!.x, top })
        top += piece.height
      }
      if (!ok) break
    }
    if (ok) return placed
  }
  return null
}

// Fills both inside pages line by line and marks where the text was cut.
function truncateNotes(
  notes: CardNote[],
  fonts: CardFonts,
  opts: {
    baseSize: number
    senderRatio: number
    showSenders: boolean
    noteStyle: CardOptions['noteStyle']
    emoji: EmojiMap
  },
  boxes: ContentBox[]
): PlacedLine[][] {
  const size = opts.baseSize
  const pieces = buildNoteLinePieces(notes, fonts, {
    bodySize: size,
    senderSize: Math.max(2.4, size * opts.senderRatio),
    showSenders: opts.showSenders,
    noteStyle: opts.noteStyle,
    boxWidth: boxes[0]!.width,
    emoji: opts.emoji,
  }).flat()
  const placed: PlacedLine[][] = boxes.map(() => [])
  const markHeight = size * 1.22
  let boxIdx = 0
  let top = boxes[0]!.top
  for (const piece of pieces) {
    const last = boxIdx === boxes.length - 1
    // The last page keeps one line free for the ellipsis.
    if (top + piece.height > boxes[boxIdx]!.bottom - (last ? markHeight : 0) + 0.01) {
      if (last) break
      boxIdx += 1
      top = boxes[boxIdx]!.top
    }
    placed[boxIdx]!.push({ ...piece, x: boxes[boxIdx]!.x, top })
    top += piece.height
  }
  placed[boxIdx]!.push({ kind: 'body', text: '...', height: markHeight, size, x: boxes[boxIdx]!.x, top })
  return placed
}

let renderQueue: Promise<unknown> = Promise.resolve()

// Finished PDFs, keyed by everything that goes into them, so an edited card is
// a new key. The TTL lets a card rendered while an emoji lookup failed heal.
const CACHE_MAX_BYTES = 48 * 1024 * 1024
const CACHE_TTL_MS = 60 * 60_000
const MAX_PENDING_RENDERS = 16
const pdfCache = new Map<string, { at: number; bytes: Uint8Array }>()
const inFlight = new Map<string, Promise<Uint8Array>>()
let cachedBytes = 0
let pendingRenders = 0

export class RenderBusyError extends Error {
  constructor() {
    super('card render queue is full')
  }
}

export function clearCardPdfCache(): void {
  pdfCache.clear()
  inFlight.clear()
  cachedBytes = 0
}

function dropCached(key: string): void {
  const entry = pdfCache.get(key)
  if (!entry) return
  cachedBytes -= entry.bytes.length
  pdfCache.delete(key)
}

function cachePdf(key: string, bytes: Uint8Array): void {
  if (bytes.length > CACHE_MAX_BYTES) return
  dropCached(key)
  pdfCache.set(key, { at: Date.now(), bytes })
  cachedBytes += bytes.length
  for (const oldest of pdfCache.keys()) {
    if (cachedBytes <= CACHE_MAX_BYTES) break
    dropCached(oldest)
  }
}

// Render one PDF at a time: decoding/encoding image + font data in parallel
// multiplies peak memory and this pod has 512 MB.
export function renderCardPdf(input: {
  toName: string
  notes: CardNote[]
  options: CardOptions
  emojiAssets?: Map<string, CardEmojiAsset>
}): Promise<Uint8Array> {
  const key = input.emojiAssets
    ? null
    : createHash('sha256')
        .update(JSON.stringify([input.toName, input.notes, input.options]))
        .digest('hex')
  if (key) {
    const hit = pdfCache.get(key)
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
      // Re-insert so the least recently used card is evicted first.
      pdfCache.delete(key)
      pdfCache.set(key, hit)
      return Promise.resolve(hit.bytes)
    }
    dropCached(key)
    const running = inFlight.get(key)
    if (running) return running
  }
  if (pendingRenders >= MAX_PENDING_RENDERS) return Promise.reject(new RenderBusyError())
  pendingRenders++
  const job = renderQueue
    .then(() => renderCardPdfNow(input))
    .then((bytes) => {
      if (key) cachePdf(key, bytes)
      return bytes
    })
    .finally(() => {
      pendingRenders--
      if (key) inFlight.delete(key)
    })
  if (key) inFlight.set(key, job)
  renderQueue = job.catch(() => undefined)
  return job
}

async function renderCardPdfNow(input: {
  toName: string
  notes: CardNote[]
  options: CardOptions
  emojiAssets?: Map<string, CardEmojiAsset>
}): Promise<Uint8Array> {
  const options = input.options
  const pdf = await PDFDocument.create()
  pdf.registerFontkit(fontkit)
  pdf.setTitle('Christmas Notes card')
  pdf.setAuthor('Trulle123 card design; notes by christmas notes')
  pdf.setSubject('Card design by Trulle123, licensed under CC BY-SA 4.0')
  const font = await pdf.embedFont(fontBytes())
  // Fallback fonts join only when a note needs glyphs the design font lacks.
  const fonts = await buildCardFonts(
    pdf,
    font,
    [input.toName ?? '', ...input.notes.map((n) => `${n.sender ?? ''}\n${n.body ?? ''}`)].join('\n')
  )
  const style = CARD_STYLES[options.style] ?? CARD_STYLES.classic
  const isA5 = options.paper === 'a5'
  const W = isA5 ? A4_W / Math.SQRT2 : A4_W
  const H = isA5 ? A4_H / Math.SQRT2 : A4_H
  const s = W / A4_W

  // Resolve Slack emoji shortcodes through Cachet and embed the images once.
  let emojiAssets = input.emojiAssets
  if (!emojiAssets) {
    const names = new Set<string>()
    for (const note of input.notes) {
      for (const name of emojiShortcodesIn(note.body ?? '')) names.add(name)
    }
    emojiAssets = names.size > 0 ? await resolveCardEmojis(names) : new Map<string, CardEmojiAsset>()
  }
  const emoji: EmojiMap = new Map()
  for (const [name, asset] of emojiAssets) {
    try {
      const image =
        asset.format === 'jpg' ? await pdf.embedJpg(asset.bytes) : await pdf.embedPng(asset.bytes)
      emoji.set(name.toLowerCase(), { image, aspect: image.width / image.height })
    } catch (err) {
      console.error('card emoji embed failed', name, String(err))
    }
  }

  // --- page 1: back (left half) + front (right half) ---
  const page1 = pdf.addPage([W, H])
  applyPrintBoxes(page1, W, H)
  // JPEG, not PNG: pdf-lib embeds JPEG bytes directly (DCTDecode) without
  // decoding the bitmap. Embedding the 600 DPI PNG decoded ~500 MB and got the
  // 384 MB pod OOM-killed. The -nocat variant is the same art with the
  // xmas-notes cat patched out of the corner, for senders who would rather
  // the fella stay off their card.
  const templateFile = options.showCat
    ? `template-page1-${options.resolution}.jpg`
    : `template-page1-nocat-${options.resolution}.jpg`
  const template = await pdf.embedJpg(fs.readFileSync(path.join(ASSET_DIR, templateFile)))
  // The art stretches a little past the trim into the bleed, so a rough cut
  // still lands on the cover art instead of unprinted paper.
  page1.drawImage(template, { x: -BLEED, y: -BLEED, width: W + 2 * BLEED, height: H + 2 * BLEED })
  drawBackAddress(page1, fonts, input.toName, senderNamesForBack(input.notes), s, H)
  if (options.foldMarks) {
    page1.drawLine({
      start: { x: W / 2, y: -BLEED },
      end: { x: W / 2, y: H + BLEED },
      thickness: 0.5 * s,
      color: rgb(1, 1, 1),
      opacity: 0.45,
      dashArray: [4 * s, 4 * s],
    })
  }

  // --- page 2: inside double page ---
  const page2 = pdf.addPage([W, H])
  applyPrintBoxes(page2, W, H)
  page2.drawRectangle({
    x: -BLEED,
    y: -BLEED,
    width: W + 2 * BLEED,
    height: H + 2 * BLEED,
    color: rgb(...style.paper),
  })
  // The border's inner edge stays where the design put it; its outer edge runs
  // past the trim into the bleed, so a slightly off cut lands on the border
  // colour instead of a paper hairline. (The old stroke stopped 2 pt short of
  // the trim edge, which clipped weirdly when cut.)
  const borderInnerX = 38.0909 * s
  const borderInnerY = 36.591 * s
  const borderStroke = borderInnerX + BLEED
  const borderPathX = (borderInnerX - BLEED) / 2
  const borderPathY = (borderInnerY - BLEED) / 2
  page2.drawRectangle({
    x: borderPathX,
    y: borderPathY,
    width: W - 2 * borderPathX,
    height: H - 2 * borderPathY,
    borderColor: rgb(...style.border),
    borderWidth: borderStroke,
  })

  const center = W / 2
  const outerX0 = 66.09 * s
  const outerX1 = 775.8 * s
  const inner = 14 * s
  const boxes: ContentBox[] = [
    { x: outerX0, width: center - inner - outerX0, top: 66 * s, bottom: 524 * s },
    { x: center + inner, width: outerX1 - (center + inner), top: 66 * s, bottom: 524 * s },
  ]

  const baseByText: Record<CardOptions['textSize'], number> = {
    auto: 13.5,
    small: 10.5,
    medium: 13.5,
    large: 16.5,
  }
  const fitted = fitNotes(
    input.notes,
    fonts,
    {
      baseSize: baseByText[options.textSize] * s,
      senderRatio: 0.82,
      showSenders: options.showSenders,
      noteStyle: options.noteStyle,
      emoji,
    },
    boxes
  )
  if (!fitted) {
    // Extreme fallback: draw whatever fits at tiny size rather than failing.
    const tiny = fitNotes(
      input.notes,
      fonts,
      { baseSize: Math.max(2.6, 5.5 * s), senderRatio: 0.82, showSenders: options.showSenders, noteStyle: options.noteStyle, emoji },
      boxes
    )
    // Too much text even at the smallest size: cut it off with an ellipsis
    // rather than leaving the inside of the card blank.
    const shown =
      tiny ??
      truncateNotes(
        input.notes,
        fonts,
        { baseSize: Math.max(2.6, 5.5 * s), senderRatio: 0.82, showSenders: options.showSenders, noteStyle: options.noteStyle, emoji },
        boxes
      )
    for (let b = 0; b < boxes.length; b++) {
      for (const line of shown[b] ?? []) drawLinePiece(page2, fonts, line, boxes[b]!, style, H)
    }
  } else {
    for (let b = 0; b < boxes.length; b++) {
      for (const line of fitted[b] ?? []) drawLinePiece(page2, fonts, line, boxes[b]!, style, H)
    }
  }

  // inside credit (all pages must credit Trulle123 under CC BY-SA 4.0)
  const creditSize = 7.2 * s
  const creditText = 'Card design by Trulle123, CC BY-SA 4.0'
  const creditW = font.widthOfTextAtSize(creditText, creditSize)
  drawTextTop(page2, creditText, {
    x: outerX1 - creditW,
    top: 536 * s,
    size: creditSize,
    fonts,
    color: style.accent,
    pageH: H,
  })

  if (options.foldMarks) {
    page2.drawLine({
      start: { x: W / 2, y: -BLEED },
      end: { x: W / 2, y: H + BLEED },
      thickness: 0.5 * s,
      color: rgb(0, 0, 0),
      opacity: 0.18,
      dashArray: [4 * s, 4 * s],
    })
  }

  return await pdf.save()
}

// Records the print boxes: MediaBox (and BleedBox) include the 3 mm bleed,
// TrimBox is the final card size, so print shops cut on the trim line.
function applyPrintBoxes(page: PDFPage, W: number, H: number): void {
  page.setMediaBox(-BLEED, -BLEED, W + 2 * BLEED, H + 2 * BLEED)
  page.setBleedBox(-BLEED, -BLEED, W + 2 * BLEED, H + 2 * BLEED)
  page.setTrimBox(0, 0, W, H)
}

function drawSegments(
  page: PDFPage,
  fonts: CardFonts,
  segments: InlineSegment[],
  opts: {
    x: number
    top: number
    size: number
    color: [number, number, number]
    pageH: number
  }
): void {
  let x = opts.x
  const baseline = opts.pageH - (opts.top + opts.size * 0.78)
  for (const segment of segments) {
    if (segment.type === 'text') {
      if (!segment.text) continue
      x = drawRuns(page, segment.text, {
        x,
        y: baseline,
        size: opts.size,
        fonts,
        color: opts.color,
      })
    } else {
      const { width, height } = emojiBox(segment.handle, opts.size)
      page.drawImage(segment.handle.image, {
        x,
        y: opts.pageH - (opts.top + opts.size * 0.04 + height),
        width,
        height,
      })
      x += width
    }
  }
}

function drawLinePiece(
  page: PDFPage,
  fonts: CardFonts,
  line: PlacedLine,
  box: ContentBox,
  style: (typeof CARD_STYLES)[CardStyleName],
  pageH: number
): void {
  if (line.kind === 'divider') {
    const y = pageH - (line.top + line.height * 0.55)
    page.drawLine({
      start: { x: box.x, y },
      end: { x: box.x + box.width, y },
      thickness: Math.max(0.35, line.size * 0.04),
      color: rgb(...style.accent),
      opacity: 0.3,
    })
    return
  }
  if (line.kind === 'compact' && line.prefix) {
    const baseY = pageH - (line.top + line.size * 0.78)
    const afterPrefix = drawRuns(page, line.prefix, {
      x: line.x,
      y: baseY,
      size: line.size,
      fonts,
      color: style.accent,
    })
    drawSegments(page, fonts, line.segments ?? [], {
      x: afterPrefix,
      top: line.top,
      size: line.size,
      color: style.ink,
      pageH,
    })
    return
  }
  if (line.segments && line.segments.length > 0) {
    drawSegments(page, fonts, line.segments, {
      x: line.x,
      top: line.top,
      size: line.size,
      color: line.kind === 'sender' ? style.accent : style.ink,
      pageH,
    })
    return
  }
  if (!line.text) return
  drawTextTop(page, line.text, {
    x: line.x,
    top: line.top,
    size: line.size,
    fonts,
    color: line.kind === 'sender' ? style.accent : style.ink,
    pageH,
  })
}
