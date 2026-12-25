// Backfill for the pre-naming thank-you DMs.
//
// Before the naming fix, "say thanks" posted
// "someone said thank you for the christmas note you sent :heart:" to the
// sender. The DB records `thanked_at` on each note but not the thanker's id,
// so the name cannot be looked up directly. Luckily runThanks posts the DM
// immediately after claiming the notes, so a DM's ts lines up with the
// thanked_at of the note(s) that triggered it, and the note's recipient_id is
// the person who said thanks.
//
// This pairs each stale DM with its note(s) by timestamp, resolves the name
// the same way live thank-yous do, and calls chat.update on the existing
// message so the bubble changes in place (no new DM, no duplicate notice).

import copy from '../copy.js'
import type { Env } from './config'
import { M, fmt } from './messages'
import { api, openDm, updateMessage } from './slack'
import { userDisplayMrkdwn } from './users'

// Slack normalises the unicode heart in stored message text back to :heart:,
// so match on the raw copy string rather than the emojified one.
export const LEGACY_THANKS_TEXT = fmt(String(copy.thanksReceived), {
  who: String(copy.personFallback),
})

function normalize(text: string | undefined): string {
  return String(text ?? '').replace(/❤️/g, ':heart:')
}

export interface ThankedNote {
  id: number
  sender_id: string
  recipient_id: string
  thanked_at: string
}

export interface DmMessage {
  ts: string
  text?: string
}

export interface ThankMatch {
  ts: string
  noteId: number
  thankerId: string
}

export interface BackfillStats {
  senders: number
  legacyDms: number
  matched: number
  updated: number
  skipped: string[]
}

// Pair legacy DMs with thanked notes by timestamp. Greedy nearest-first, one
// note per DM, and a DM is skipped when two different thankers have notes at
// essentially the same moment (otherwise "who" would be a guess).
export function matchThanksDms(
  dms: DmMessage[],
  notes: ThankedNote[],
  toleranceSeconds = 3
): ThankMatch[] {
  const usedNotes = new Set<number>()
  const matches: ThankMatch[] = []

  for (const dm of dms) {
    if (normalize(dm.text) !== LEGACY_THANKS_TEXT) continue
    const ts = Number(dm.ts)
    if (!Number.isFinite(ts)) continue
    const nearby = notes
      .map((note) => {
        const at = Date.parse(note.thanked_at) / 1000
        return { note, at, delta: Math.abs(at - ts) }
      })
      .filter((c) => Number.isFinite(c.at) && c.delta <= toleranceSeconds && !usedNotes.has(c.note.id))
      .sort((a, b) => a.delta - b.delta)
    const first = nearby[0]
    if (!first) continue
    // A single click can thank several notes from the same recipient at once;
    // all notes in that click share a recipient and sit within half a second.
    const sameClick = nearby.filter(
      (c) => c.note.recipient_id === first.note.recipient_id && c.delta <= first.delta + 0.5
    )
    const other = nearby.find(
      (c) => c.note.recipient_id !== first.note.recipient_id && c.delta <= first.delta + 0.5
    )
    if (other) continue
    for (const c of sameClick) usedNotes.add(c.note.id)
    matches.push({ ts: dm.ts, noteId: first.note.id, thankerId: first.note.recipient_id })
  }
  return matches
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function backfillThanksDms(
  env: Env,
  opts: {
    apply?: boolean
    senderId?: string
    toleranceSeconds?: number
    delayMs?: number
    maxPages?: number
  } = {}
): Promise<BackfillStats> {
  const apply = opts.apply === true
  const delay = opts.delayMs ?? 80
  const maxPages = opts.maxPages ?? 10
  const stats: BackfillStats = { senders: 0, legacyDms: 0, matched: 0, updated: 0, skipped: [] }

  const rows = await env.DB.prepare(
    "SELECT id, sender_id, recipient_id, thanked_at FROM notes WHERE status = 'sent' AND thanked_at IS NOT NULL ORDER BY thanked_at"
  ).all<ThankedNote>()
  const bySender = new Map<string, ThankedNote[]>()
  for (const row of rows.results ?? []) {
    if (opts.senderId && row.sender_id !== opts.senderId) continue
    const list = bySender.get(row.sender_id) ?? []
    list.push({
      id: Number(row.id),
      sender_id: String(row.sender_id),
      recipient_id: String(row.recipient_id),
      thanked_at: String(row.thanked_at),
    })
    bySender.set(row.sender_id, list)
  }
  stats.senders = bySender.size

  for (const [senderId, notes] of bySender) {
    let channel: string
    try {
      channel = await openDm(env, senderId)
    } catch (err) {
      stats.skipped.push(`${senderId}: openDm ${String(err)}`)
      continue
    }
    if (delay) await sleep(delay)

    const dms: DmMessage[] = []
    let cursor: string | undefined
    for (let page = 0; page < maxPages; page++) {
      let data: any
      try {
        data = await api(env, 'conversations.history', {
          channel,
          limit: 200,
          ...(cursor ? { cursor } : {}),
        })
      } catch (err) {
        stats.skipped.push(`${senderId}: history ${String(err)}`)
        break
      }
      for (const m of (data.messages ?? []) as DmMessage[]) dms.push(m)
      cursor = data.response_metadata?.next_cursor
      if (!cursor) break
      if (delay) await sleep(delay)
    }

    const legacy = dms.filter((m) => normalize(m.text) === LEGACY_THANKS_TEXT)
    stats.legacyDms += legacy.length
    const matches = matchThanksDms(dms, notes, opts.toleranceSeconds)
    stats.matched += matches.length

    for (const match of matches) {
      let text: string
      try {
        text = fmt(M.thanksReceived, { who: await userDisplayMrkdwn(env, match.thankerId) })
      } catch (err) {
        stats.skipped.push(`${match.ts}: name ${String(err)}`)
        continue
      }
      if (apply) {
        try {
          await updateMessage(env, channel, match.ts, { text })
          stats.updated++
        } catch (err) {
          stats.skipped.push(`${senderId}/${match.ts}: update ${String(err)}`)
        }
        if (delay) await sleep(delay)
      }
    }
  }
  return stats
}
