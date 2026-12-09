import { describe, expect, test } from 'bun:test'
import {
  cadenceKey,
  intervalMinutesFor,
  localMidnightUTC,
  withdrawDeadline,
} from '../src/time'

describe('localMidnightUTC', () => {
  test('UTC midnight stays put', () => {
    expect(localMidnightUTC('2026-12-25', 'UTC').toISOString()).toBe('2026-12-25T00:00:00.000Z')
  })
  test('Auckland (+13 in December) lands on the 24th UTC', () => {
    expect(localMidnightUTC('2026-12-25', 'Pacific/Auckland').toISOString()).toBe(
      '2026-12-24T11:00:00.000Z'
    )
  })
  test('New York (-5) lands on the 25th at 05:00 UTC', () => {
    expect(localMidnightUTC('2026-12-25', 'America/New_York').toISOString()).toBe(
      '2026-12-25T05:00:00.000Z'
    )
  })
  test('Kathmandu (+5:45) lands on the 24th at 18:15 UTC', () => {
    expect(localMidnightUTC('2026-12-25', 'Asia/Kathmandu').toISOString()).toBe(
      '2026-12-24T18:15:00.000Z'
    )
  })
  test('handles a DST boundary (London in July is +1)', () => {
    expect(localMidnightUTC('2026-07-01', 'Europe/London').toISOString()).toBe(
      '2026-06-30T23:00:00.000Z'
    )
  })
  test('unknown timezone falls back to UTC', () => {
    expect(localMidnightUTC('2026-12-25', 'Not/AZone').toISOString()).toBe(
      '2026-12-25T00:00:00.000Z'
    )
  })
})

describe('intervalMinutesFor', () => {
  test('over 24 notes every 15 minutes', () => {
    expect(intervalMinutesFor(25)).toBe(15)
    expect(intervalMinutesFor(30)).toBe(15)
  })
  test('over 12 notes every 30 minutes', () => {
    expect(intervalMinutesFor(13)).toBe(30)
    expect(intervalMinutesFor(24)).toBe(30)
  })
  test('otherwise hourly', () => {
    expect(intervalMinutesFor(12)).toBe(60)
    expect(intervalMinutesFor(1)).toBe(60)
    expect(intervalMinutesFor(0)).toBe(60)
  })
})

describe('cadenceKey', () => {
  test('maps intervals to the right copy key', () => {
    expect(cadenceKey(15)).toBe('cadence15')
    expect(cadenceKey(30)).toBe('cadence30')
    expect(cadenceKey(60)).toBe('cadenceHourly')
  })
})

describe('withdrawDeadline', () => {
  test('is one hour before the recipient midnight', () => {
    expect(withdrawDeadline('UTC').toISOString()).toBe('2026-12-24T23:00:00.000Z')
  })
})
