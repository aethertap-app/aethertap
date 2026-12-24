import { afterEach, describe, expect, it, vi } from 'vitest'

import { lastDays, nextText, restoreBackup, sizeText, type Backups } from '@/lib/backups'

const at = (day: number, hour = 12) => new Date(2026, 11, day, hour).getTime()
const backup = (ms: number) => ({ name: 'a.backup', size: 1, created_at: ms / 1000 })
const view = (backups: number[], failed: number | null = null): Backups => ({
  on: true,
  keep: 7,
  failed: failed === null ? null : { error: 'No space left on the disk', at: failed / 1000 },
  backups: backups.map(backup),
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('the last seven days', () => {
  it('ends today and marks the days with a backup', () => {
    const days = lastDays(view([at(17, 4), at(15, 23)]), at(17))
    expect(days.map((d) => d.day)).toEqual([11, 12, 13, 14, 15, 16, 17])
    expect(days.map((d) => d.state)).toEqual(['none', 'none', 'none', 'none', 'kept', 'none', 'kept'])
    expect(days[6]?.weekday).toBe('Thu')
  })

  it('marks the day of the failure, unless that day has a backup all the same', () => {
    expect(lastDays(view([at(16)], at(17)), at(17))[6]?.state).toBe('failed')
    expect(lastDays(view([at(17, 4)], at(17)), at(17))[6]?.state).toBe('kept')
  })
})

describe('the next backup', () => {
  it('is a day after the newest one', () => {
    expect(nextText([backup(at(17, 4))], at(17))).toBe('Next one tomorrow')
    expect(nextText([backup(at(16, 18))], at(17))).toBe('Next one today')
  })

  it('is within the hour once that day is over, or with none yet', () => {
    expect(nextText([backup(at(15))], at(17))).toBe('Next one within the hour')
    expect(nextText([], at(17))).toBe('Next one within the hour')
  })
})

it('shows a size in MB, never as 0', () => {
  expect(sizeText(4_120_000)).toBe('4.1 MB')
  expect(sizeText(27_782)).toBe('0.1 MB')
})

it('sends the passphrase as one line of JSON ahead of the file', async () => {
  const fetch = vi.fn(async (_path: string, _init: RequestInit) => ({ ok: true, status: 204 }))
  vi.stubGlobal('fetch', fetch)
  await restoreBackup(new File(['sealed'], 'a.backup'), 'two "words"\nhere')
  const [path, init] = fetch.mock.calls[0]!
  expect(path).toBe('/api/backups/restore')
  expect(await (init.body as Blob).text()).toBe('"two \\"words\\"\\nhere"\nsealed')
})
