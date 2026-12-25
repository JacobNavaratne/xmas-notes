// The one rendering path. The delivered DM renders live what the sender
// typed; review cards render the raw entity text so nothing pings on a
// shared surface. Both go through renderBody.

import { escapeBody, escapeBodyLive, snippet } from './escape'
import { SECTION_MAX, section, type Block } from './blocks'

const QUOTE = '> '

// live: recipient-facing surfaces (the delivered DM, the sender's own
// preview) render the entities the sender typed; the defanged path keeps raw
// entity text for review cards and other shared surfaces.
export function renderBody(body: string, live = false): string {
  return live ? escapeBodyLive(body) : escapeBody(body)
}

// A long body split into quote blocks, so it reads like someone said it
// rather than like a form field. Escaped first: in the defanged path a
// quoted <!channel> is still not a ping, and in the live path a quoted
// mention behaves exactly like an unquoted one in a normal message.
export function quotedSections(body: string, mention?: string, live = false): Block[] {
  // The "> " counts towards Slack's section limit, so lines are quoted (and
  // overlong ones split) before they are packed, never after: quoting a full
  // chunk afterwards pushed it past the limit and Slack refused the message.
  const room = SECTION_MAX - QUOTE.length
  // A bulk note's {user.slack} is stored as a mention of its own recipient.
  // That one mention, and no other, stays live.
  const escaped = renderBody(body, live)
  const rendered = mention ? escaped.replaceAll(`&lt;@${mention}>`, `<@${mention}>`) : escaped
  const quoted = rendered
    .split('\n')
    .flatMap((line) => chunkText(line, room))
    .map((line) => `${QUOTE}${line}`)
    .join('\n')
  return chunkText(quoted).map(section)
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

// Review preview: truncate the RAW body first, then render it through the
// same function as delivery.
export function previewText(body: string, max = 500, live = false): string {
  return renderBody(snippet(body, max), live)
}
