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
