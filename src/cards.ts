// The review card. Every state of a note in the review channel is built here,
// and the preview goes through the same renderBody as delivery.

import { actions, button, context, section, type Block } from './blocks'
import { escapeNames } from './escape'
import { M, fmt } from './messages'
import { previewText } from './render'
import type { Note } from './notes'

export interface CardInfo {
  n: number // recipient's total against the cap
  cap: number
  recipientName: string // already escaped for display
}

function noteLine(note: Note, info: CardInfo): Block {
  return section(
    fmt(M.reviewNoteLine, { n: info.n, cap: info.cap, recipient: info.recipientName })
  )
}

function fromLine(note: Note): Block {
  const who = fmt(M.reviewFrom, { sender: note.sender_id })
  const text = note.anonymous ? `${who} ${M.reviewAnon}` : who
  return section(text)
}

function previewBlock(note: Note): Block {
  return section(`${M.reviewPreview}\n${previewText(note.body)}`)
}

function reviewButtons(note: Note): Block {
  return actions(
    button({ action_id: 'review_approve', text: M.btnApprove, style: 'primary', value: String(note.id) }),
    button({ action_id: 'review_reject', text: M.btnReject, style: 'danger', value: String(note.id) }),
    button({ action_id: 'review_read', text: M.btnRead, value: String(note.id) })
  )
}

export function pendingCard(
  note: Note,
  info: CardInfo,
  retracted?: { by: string; reason: string }
): Block[] {
  const blocks = [noteLine(note, info), fromLine(note), previewBlock(note), reviewButtons(note)]
  if (retracted) {
    blocks.push(context(fmt(M.cardRetracted, { by: retracted.by, reason: escapeNames(retracted.reason) })))
  }
  return blocks
}

export function approvedCard(note: Note, info: CardInfo): Block[] {
  return [
    noteLine(note, info),
    fromLine(note),
    previewBlock(note),
    section(
      fmt(M.cardApproved, {
        reviewer: note.reviewed_by ?? '',
        recipient: info.recipientName,
      })
    ),
    actions(
      button({ action_id: 'review_retract', text: M.btnRetract, style: 'danger', value: String(note.id) })
    ),
  ]
}

function verdictCard(note: Note, info: CardInfo, verdict: string): Block[] {
  return [noteLine(note, info), fromLine(note), previewBlock(note), section(verdict)]
}

export function rejectedCard(note: Note, info: CardInfo): Block[] {
  const reason = note.reject_reason ?? ''
  const text =
    reason === 'other' && note.reject_detail
      ? `${fmt(M.cardRejected, { reason })}\n${escapeNames(note.reject_detail)}`
      : fmt(M.cardRejected, { reason })
  return verdictCard(note, info, text)
}

export function withdrawnCard(note: Note, info: CardInfo): Block[] {
  return verdictCard(note, info, M.cardWithdrawn)
}

export function cancelledCard(note: Note, info: CardInfo): Block[] {
  return verdictCard(note, info, fmt(M.cardCancelled, { reason: note.reject_reason ?? '' }))
}

export function heldCard(note: Note, info: CardInfo): Block[] {
  return verdictCard(note, info, M.cardHeld)
}
