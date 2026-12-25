// Timezone maths. Midnight is localMidnightUTC("2026-12-25", tz), and the
// drip interval comes straight from the note count.

export const DELIVERY_DAY = '2026-12-25'
export const NEW_YEAR_DAY = '2027-01-01'

const HOUR_MS = 60 * 60 * 1000
// A calendar day starts first at UTC+14 and last at UTC-12, so it has started
// for somebody 14 hours before UTC midnight, has started for everybody 12
// hours after it, and is over for everybody a day after that.
const DELIVERY_DAY_UTC_MS = Date.parse(`${DELIVERY_DAY}T00:00:00Z`)
const NEW_YEAR_DAY_UTC_MS = Date.parse(`${NEW_YEAR_DAY}T00:00:00Z`)
// Before the first midnight nobody is due; after the last everybody is,
// whatever their timezone.
export const FIRST_MIDNIGHT_MS = DELIVERY_DAY_UTC_MS - 14 * HOUR_MS
export const LAST_MIDNIGHT_MS = DELIVERY_DAY_UTC_MS + 12 * HOUR_MS
// 25 December is over everywhere: Christmas notes stop (see season.ts).
export const SEASON_END_MS = DELIVERY_DAY_UTC_MS + 36 * HOUR_MS
// New Year notes: each sender can write until their own midnight on
// 1 January, so nobody can after the last midnight. Reviewers get one more
// day for what is still in the queue, then the rest is held.
export const NEW_YEAR_FIRST_MIDNIGHT_MS = NEW_YEAR_DAY_UTC_MS - 14 * HOUR_MS
export const NEW_YEAR_LAST_MIDNIGHT_MS = NEW_YEAR_DAY_UTC_MS + 12 * HOUR_MS
export const NEW_YEAR_END_MS = NEW_YEAR_DAY_UTC_MS + 36 * HOUR_MS
// Wish backs on New Year notes stay open through the end of January (UTC).
export const NEW_YEAR_WISH_BACK_END_MS = Date.parse('2027-02-01T00:00:00.000Z')
// The sender can withdraw until 1 hour before the recipient's local midnight.
export const WITHDRAW_LEAD_MS = HOUR_MS

// A note's new_year column: empty for a Christmas note, 'now' for a New Year
// note that goes out as soon as it is approved, 'midnight' for one that waits
// for the recipient's 1 January.
export type NewYear = 'now' | 'midnight'

// The day whose local midnight a note waits for, or null when it waits for
// nothing and goes out as soon as it is approved.
export function waitsForDay(note: { new_year?: string | null }): string | null {
  if (!note.new_year) return DELIVERY_DAY
  return note.new_year === 'midnight' ? NEW_YEAR_DAY : null
}

function tzOffsetMs(tz: string, utc: number): number {
  const dtf = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
  const parts = Object.fromEntries(
    dtf.formatToParts(new Date(utc)).map((p) => [p.type, p.value])
  )
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second)
  )
  return asUtc - utc
}

// Midnight in tz on the given UTC date (YYYY-MM-DD), as a UTC Date.
// Two passes so a guess made on the wrong side of a DST jump still lands.
export function localMidnightUTC(dateStr: string, tz: string): Date {
  const naive = Date.parse(`${dateStr}T00:00:00Z`)
  try {
    let offset = tzOffsetMs(tz, naive)
    let guess = naive - offset
    const offset2 = tzOffsetMs(tz, guess)
    if (offset2 !== offset) guess = naive - offset2
    return new Date(guess)
  } catch {
    // Unknown timezone: fall back to UTC.
    return new Date(naive)
  }
}

// A note that waits for nothing can be withdrawn for as long as it has not
// gone out, so its deadline never comes.
export function withdrawDeadline(tz: string, note: { new_year?: string | null } = {}): Date {
  const day = waitsForDay(note)
  if (!day) return new Date(8.64e15)
  return new Date(localMidnightUTC(day, tz).getTime() - WITHDRAW_LEAD_MS)
}

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
]

// "25 Dec 00:00 UTC" for status lines and hints. UTC everywhere so an admin
// in one timezone reads the same clock as the cron.
export function fmtUtc(ms: number): string {
  const d = new Date(ms)
  const hh = String(d.getUTCHours()).padStart(2, '0')
  const mm = String(d.getUTCMinutes()).padStart(2, '0')
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]} ${hh}:${mm} UTC`
}

// "25 Dec 19:00" in someone's own timezone, for lines a regular person reads:
// their submissions window, their bulk history. Falls back to UTC when the
// timezone is unknown rather than printing nothing.
export function fmtLocal(ms: number, tz: string): string {
  const d = new Date(ms)
  try {
    const shifted = new Intl.DateTimeFormat('en-GB', {
      timeZone: tz, hour: '2-digit', minute: '2-digit', hour12: false, day: 'numeric', month: 'short',
    }).formatToParts(d)
    const get = (type: string) => shifted.find((p) => p.type === type)?.value ?? ''
    const hh = Number(get('hour'))
    if (Number.isFinite(hh) && Number(get('day')) > 0) {
      return `${get('day')} ${get('month')} ${get('hour')}:${get('minute')}`
    }
  } catch {
    // Unknown timezone: fall through to UTC.
  }
  return fmtUtc(ms)
}
