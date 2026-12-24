import { describe, expect, it } from 'vitest'

import { agoText, isoDate, isoDateTime } from '@/lib/dates'

// Seconds for a wall-clock time in the machine's own zone, so the expected
// strings hold no matter where the test runs.
const unix = (y: number, month: number, day: number, h = 0, m = 0) =>
  Math.floor(new Date(y, month, day, h, m).getTime() / 1000)

describe('isoDate', () => {
  it('zero pads a single digit month and day', () => {
    expect(isoDate(unix(2026, 0, 5))).toBe('2026-01-05')
  })

  it('keeps two digit parts as they are', () => {
    expect(isoDate(unix(2026, 11, 25))).toBe('2026-12-25')
  })
})

describe('isoDateTime', () => {
  it('zero pads a single digit hour and minute', () => {
    expect(isoDateTime(unix(2026, 0, 5, 1, 2))).toBe('2026-01-05 01:02')
  })

  it('shows afternoon hours in 24 hour form', () => {
    expect(isoDateTime(unix(2026, 11, 2, 21, 40))).toBe('2026-12-02 21:40')
  })

  it('shows midnight as 00:00 on its own day', () => {
    expect(isoDateTime(unix(2026, 11, 2, 0, 0))).toBe('2026-12-02 00:00')
  })
})

describe('agoText', () => {
  const now = new Date(2026, 11, 11, 15, 0).getTime()
  const at = (...d: [number, number, number, number, number]) => agoText(new Date(...d).getTime() / 1000, now)
  it('says how long ago in the words a person would use', () => {
    expect(agoText(now / 1000 - 20, now)).toBe('just now')
    expect(at(2026, 11, 11, 14, 59)).toBe('1 minute ago')
    expect(at(2026, 11, 11, 10, 0)).toBe('5 hours ago')
    expect(at(2026, 11, 10, 23, 0)).toBe('yesterday')
    expect(at(2026, 11, 8, 1, 0)).toBe('3 days ago')
    expect(at(2026, 10, 20, 1, 0)).toBe('3 weeks ago')
    expect(at(2026, 5, 2, 1, 0)).toBe('2026-06-02')
  })
  it('counts a few hours across midnight as hours', () => {
    expect(agoText(new Date(2026, 11, 10, 23, 0).getTime() / 1000, new Date(2026, 11, 11, 1, 0).getTime())).toBe(
      '2 hours ago',
    )
  })
  it('a moment just ahead of this clock is now', () => {
    expect(agoText(now / 1000 + 90, now)).toBe('just now')
  })
})
