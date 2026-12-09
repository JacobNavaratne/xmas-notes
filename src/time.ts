// Timezone maths. Midnight is localMidnightUTC("2026-12-25", tz), and the
// drip interval comes straight from the note count.

export const DELIVERY_DAY = '2026-12-25'
// 25 December starts first at UTC+14 and last at UTC-12. Before the first
// nobody is due; after the last everybody is, whatever their timezone.
const DELIVERY_DAY_UTC_MS = Date.parse(`${DELIVERY_DAY}T00:00:00Z`)
export const FIRST_MIDNIGHT_MS = DELIVERY_DAY_UTC_MS - 14 * 60 * 60 * 1000
export const LAST_MIDNIGHT_MS = DELIVERY_DAY_UTC_MS + 12 * 60 * 60 * 1000
// The sender can withdraw until 1 hour before the recipient's local midnight.
export const WITHDRAW_LEAD_MS = 60 * 60 * 1000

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

export function withdrawDeadline(tz: string): Date {
  return new Date(localMidnightUTC(DELIVERY_DAY, tz).getTime() - WITHDRAW_LEAD_MS)
}

// Over 24 notes every 15 minutes, over 12 every 30 minutes, otherwise hourly.
export function intervalMinutesFor(count: number): number {
  if (count > 24) return 15
  if (count > 12) return 30
  return 60
}

// Which cadence phrase in messages.ts goes with an interval.
export function cadenceKey(minutes: number): 'cadenceHourly' | 'cadence30' | 'cadence15' {
  if (minutes === 15) return 'cadence15'
  if (minutes === 30) return 'cadence30'
  return 'cadenceHourly'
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
