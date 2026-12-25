// Christmas morning, in one go. Every approved note for one person arrives as
// a single DM: a header, each note quoted with who it is from, and a closing
// line. Only split into several messages when the block limit forces it, and
// even then they are sent back to back with no pacing.

import {
  MESSAGE_BLOCKS_MAX,
  actions,
  button,
  context,
  divider,
  section,
  type Block,
} from './blocks'
import { M, fmt } from './messages'
import type { Note } from './notes'
import { kindEmoji } from './kinds'
import { quotedSections } from './render'

export interface DeliveryMessage {
  text: string
  blocks: Block[]
  // The notes this one message carries, so each can be marked sent the
  // moment its own message lands.
  noteIds: number[]
}

// Header, dividers and the closing line need room too.
const RESERVE = 4
// Slack gets unhappy with very large payloads even under the block limit.
const MESSAGE_CHARS_MAX = 20_000

function fromLine(note: Note): Block {
  const emoji = kindEmoji(note.kind)
  // A reply says what it is instead of pretending to be a fresh note: the
  // person reading it sent the original. An anonymous reply stays blind in
  // both directions; an open one signs itself with the replier's name.
  const who = note.reply_to
    ? note.anonymous
      ? M.deliveryFromReply
      : fmt(M.deliveryFromReplyOpen, { sender: note.sender_id })
    : note.anonymous
      ? note.new_year
        ? M.newYearFromAnon
        : M.deliveryFromAnon
      : fmt(M.deliveryFrom, { sender: note.sender_id })
  return context(emoji ? `${emoji} ${who}` : who)
}

function noteBlocks(note: Note): Block[] {
  const blocks = [divider(), ...quotedSections(note.body, note.bulk === 1 ? note.recipient_id : undefined, true), fromLine(note)]
  // One "send a response" button per note, right under it, so a delivery
  // carrying several notes never leaves the target ambiguous. A canned preset
  // goes out at once; written responses ride the ordinary review pipeline.
  // Anonymous originals can only be answered anonymously; named originals
  // let the replier choose anonymous or openly signed.
  blocks.push(
    actions(
      button({
        action_id: 'note_response',
        text: M.responseButton,
        value: String(note.id),
      })
    )
  )
  return blocks
}

// Builds the DMs for one recipient. Deterministic and pure, so the tests can
// hold the exact shape still.
export function buildDeliveryMessages(
  notes: Note[],
  imagesByNote?: Map<number, string[]>
): DeliveryMessage[] {
  if (notes.length === 0) return []
  const imagesFor = (note: Note) => imagesByNote?.get(note.id) ?? []

  // Group notes so no message exceeds the block limit.
  const groups: Note[][] = []
  let current: Note[] = []
  let used = 0
  let chars = 0
  for (const note of notes) {
    const size = noteBlocks(note).length
    const noteChars = note.body.length
    const full = RESERVE + used + size > MESSAGE_BLOCKS_MAX
    const heavy = chars > 0 && chars + noteChars > MESSAGE_CHARS_MAX
    if (current.length > 0 && (full || heavy)) {
      groups.push(current)
      current = []
      used = 0
      chars = 0
    }
    current.push(note)
    used += size
    chars += noteChars
  }
  if (current.length > 0) groups.push(current)

  const total = notes.length
  // New Year notes get New Year wording. A pile is never mixed in practice:
  // Christmas notes are long delivered by the time New Year notes exist.
  const newYear = notes.every((note) => !!note.new_year)
  const one = newYear ? M.newYearDeliveryOne : M.deliveryOne
  const many = newYear ? M.newYearDeliveryMany : M.deliveryMany
  return groups.map((group, index) => {
    const first = index === 0
    const last = index === groups.length - 1
    const head = first
      ? section(total === 1 ? one : fmt(many, { n: total }))
      : section(M.deliveryContinued)
    const blocks: Block[] = [head, ...group.flatMap((n) => noteBlocks(n))]
    // One "view images" button when any note in it has attachments. The old
    // message-level thanks/wish buttons moved into the per-note response
    // modal as anonymous instant presets.
    const withImages = group.filter((n) => imagesFor(n).length > 0)
    if (withImages.length > 0) {
      blocks.push(
        actions(
          button({
            action_id: 'note_images',
            text: M.viewImagesButton,
            value: withImages.map((n) => n.id).join(','),
          })
        )
      )
    }
    if (last) {
      blocks.push(context(newYear ? M.newYearDeliveryClosing : M.deliveryClosing))
      blocks.push(context(M.creditLine))
    }
    return {
      text: newYear
        ? total === 1
          ? M.newYearDeliveryFallbackOne
          : M.newYearDeliveryFallback
        : total === 1
          ? M.deliveryFallbackOne
          : fmt(M.deliveryFallback, { n: total }),
      blocks,
      noteIds: group.map((note) => note.id),
    }
  })
}
