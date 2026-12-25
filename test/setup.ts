// The bot's behaviour depends on the date: before the close, Christmas Day,
// after the season, New Year. Without a fixed clock the suite's result would
// change with the day it is run on, and from 26 December nothing that sends a
// note would pass. So every test starts on Christmas Day afternoon (UTC),
// once it is 25 December everywhere. A test that needs another moment sets
// its own with setSystemTime.
import { beforeEach, setSystemTime } from 'bun:test'

export const TEST_NOW = new Date('2026-12-25T15:00:00Z')

beforeEach(() => {
  setSystemTime(TEST_NOW)
})
