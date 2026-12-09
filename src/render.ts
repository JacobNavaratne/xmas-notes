// The one rendering path. The review preview and the delivered DM both go
// through renderBody, so reviewers approve exactly what lands.

import { escapeBody, snippet } from './escape'
import { SECTION_MAX, context, section, type Block } from './blocks'

export function renderBody(body: string): string {
  return escapeBody(body)
}

// A long body split into quote blocks, so it reads like someone said it
// rather than like a form field. Escaped first: a quoted <!channel> is still
// a ping.
export function quotedSections(body: string): Block[] {
  return chunkText(renderBody(body)).map((part) =>
    section(
      part
        .split('\n')
        .map((line) => `> ${line}`)
        .join('\n')
    )
  )
}

// Pack rendered text into sections of at most SECTION_MAX chars, splitting on
// newlines first (escaping never introduces a newline, so a split can never
// cut an entity in half).
export function chunkText(text: string, max = SECTION_MAX): string[] {
  if (text.length <= max) return [text]
  const chunks: string[] = []
  let current = ''
  for (const line of text.split('\n')) {
    if (line.length > max) {
      // Hard-split an overlong single line.
      if (current) {
        chunks.push(current)
        current = ''
      }
      let rest = line
      while (rest.length > max) {
        chunks.push(rest.slice(0, max))
        rest = rest.slice(max)
      }
      current = rest
      continue
    }
    const candidate = current ? `${current}\n${line}` : line
    if (candidate.length > max) {
      chunks.push(current)
      current = line
    } else {
      current = candidate
    }
  }
  if (current) chunks.push(current)
  return chunks
}

// The delivered note: body as mrkdwn, then the from line, then the progress
// line. Chunked so a pathological body of 2000 ampersands still fits Slack's
// section limit without losing a character.
export function noteSections(opts: {
  body: string
  fromLine: string
  moreLine: string
}): Block[] {
  const sections = chunkText(renderBody(opts.body)).map(section)
  return [...sections, context(opts.fromLine, opts.moreLine)]
}

// Review preview: truncate the RAW body first, then render it through the
// same function as delivery.
export function previewText(body: string, max = 500): string {
  return renderBody(snippet(body, max))
}
