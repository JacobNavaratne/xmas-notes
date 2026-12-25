// Which part of the year the bot is in. Everything that decides whether a
// note can be written, and how it is worded, asks here.
//
//   christmas  until 25 December is over everywhere: the event itself.
//   over       nobody can write a note or a reply. A quick "thanks" on a note
//              you received still works, and nothing else does.
//   newyear    from the time an admin set (new_year_open) notes are open
//              again, reviewed as usual, until midnight on 1 January on the
//              sender's own clock. After that nobody can send, admins
//              included. Each note goes out as soon as it is approved, or
//              waits for the recipient's New Year midnight if its sender
//              asked (the note's new_year column).

import type { Env } from './config'
import { M, fmt } from './messages'
import { allSettings } from './settings'
import {
  NEW_YEAR_DAY,
  NEW_YEAR_FIRST_MIDNIGHT_MS,
  NEW_YEAR_LAST_MIDNIGHT_MS,
  NEW_YEAR_WISH_BACK_END_MS,
  SEASON_END_MS,
  localMidnightUTC,
  type NewYear,
} from './time'
import { userTzOrNull } from './users'

export type Season = 'christmas' | 'over' | 'newyear'

// When New Year notes open, or NaN while no admin has set a time.
export function newYearOpensAt(settings: Record<string, string>): number {
  return Date.parse(settings.new_year_open ?? '')
}

// `tz` is the sender's timezone. Without one (the cron, the website, a
// lookup that failed) New Year notes run to the last midnight on Earth.
export function seasonAt(now: number, settings: Record<string, string>, tz?: string | null): Season {
  if (now < SEASON_END_MS) return 'christmas'
  const opens = newYearOpensAt(settings)
  if (Number.isNaN(opens) || now < opens) return 'over'
  const closes = tz ? localMidnightUTC(NEW_YEAR_DAY, tz).getTime() : NEW_YEAR_LAST_MIDNIGHT_MS
  return now < closes ? 'newyear' : 'over'
}

// The season for one person. Always the real clock: the demo clock is a
// rehearsal of Christmas Day and must not reopen or close the real season.
export async function seasonFor(env: Env, userId: string): Promise<Season> {
  const settings = await allSettings(env.DB)
  const now = Date.now()
  const season = seasonAt(now, settings)
  // Their own clock only matters once it is midnight somewhere.
  if (season !== 'newyear' || now < NEW_YEAR_FIRST_MIDNIGHT_MS) return season
  return seasonAt(now, settings, await userTzOrNull(env, userId))
}

// Why nobody can write in the `over` season: Christmas notes ended, or New
// Year notes did too.
export function overReason(now: number, settings: Record<string, string>): string {
  return now >= newYearOpensAt(settings) ? M.errNewYearOver : M.errSeasonOver
}

export function overHomeText(now: number, settings: Record<string, string>): string {
  return now >= newYearOpensAt(settings) ? M.homeNewYearOver : M.homeSeasonOver
}

// Whether a delivered note can still be wished back: Christmas notes only
// during Christmas (stops as soon as New Year notes start), New Year notes
// through the end of January.
export function wishBackAllowed(
  note: { new_year?: string | null },
  season: Season,
  now = Date.now()
): boolean {
  if (note.new_year) return now < NEW_YEAR_WISH_BACK_END_MS
  return season === 'christmas'
}

// What a note written right now gets in its new_year column. Demo notes stay
// Christmas notes: they follow the rehearsal clock.
export function newYearFor(season: Season, demo: boolean, waitForMidnight = false): NewYear | null {
  if (season !== 'newyear' || demo) return null
  return waitForMidnight ? 'midnight' : 'now'
}

type Timed = { new_year?: string | null }

function pick(note: Timed, christmas: string, now: string, midnight: string): string {
  if (!note.new_year) return christmas
  return note.new_year === 'midnight' ? midnight : now
}

// The sender's "your note was approved" line.
export function approvedText(note: Timed, recipient: string): string {
  return fmt(pick(note, M.senderApproved, M.senderApprovedNow, M.senderApprovedNewYear), { recipient })
}

// The same fact on the review card.
export function cardApprovedText(note: Timed, reviewer: string, recipient: string): string {
  return fmt(pick(note, M.cardApproved, M.cardApprovedNow, M.cardApprovedNewYear), {
    reviewer,
    recipient,
  })
}

// "approved" and "delivered" in the sender's own list of notes.
export function approvedStatus(note: Timed): string {
  return pick(note, M.statusApproved, M.statusApprovedNow, M.statusApprovedNewYear)
}

export function sentStatus(note: Timed): string {
  return note.new_year ? M.statusSentNewYear : M.statusSent
}
