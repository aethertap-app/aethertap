import { describe, expect, it } from 'vitest'

import { filterScans, sameCard, scansUrl, type MpcCard } from '@/lib/mpc-scans'

const scan = (id: string, change: Partial<MpcCard>): MpcCard => ({
  id,
  name: 'Sol Ring (Full art)',
  dpi: 800,
  language: 'EN',
  source: 'One',
  tags: [],
  ...change,
})
const all = [
  scan('low', { dpi: 300 }),
  scan('sharp', { dpi: 1500, source: 'Two' }),
  scan('ja', { language: 'JA', tags: ['Borderless'] }),
]
const none = { dpi: '0', language: '', source: '', tag: '', text: '' }
const ids = (change: Partial<typeof none>) => filterScans(all, { ...none, ...change }).map((c) => c.id)

describe('filterScans', () => {
  it('puts the sharpest first and leaves the list it was given alone', () => {
    expect(ids({})).toEqual(['sharp', 'ja', 'low'])
    expect(all[0]!.id).toBe('low')
  })
  it('holds a scan to every filter', () => {
    expect(ids({ dpi: '800' })).toEqual(['sharp', 'ja'])
    expect(ids({ language: 'EN', dpi: '800' })).toEqual(['sharp'])
    expect(ids({ tag: 'Borderless' })).toEqual(['ja'])
    expect(ids({ source: 'One', text: 'FULL' })).toEqual(['ja', 'low'])
    expect(ids({ source: 'Two', tag: 'Borderless' })).toEqual([])
  })
})

describe('scansUrl', () => {
  it('carries the name and the token, and the chosen language', () => {
    expect(scansUrl('Sol Ring', false, '')).toBe('/api/mpc/search?name=Sol+Ring&token=false')
    expect(scansUrl('Sol Ring', true, 'EN')).toBe('/api/mpc/search?name=Sol+Ring&token=true&language=EN')
  })
})

describe('the scans kept while a new answer is on its way', () => {
  const data = { cards: [], total: 0 }

  it("keeps the same card's and lets another card's load afresh", () => {
    const kept = sameCard<typeof data>('Sol Ring')
    expect(kept(data, { queryKey: ['mpc', 'Sol Ring', false, 'EN'] })).toBe(data)
    expect(kept(data, { queryKey: ['mpc', 'Birds', false, 'EN'] })).toBeUndefined()
    expect(kept(undefined, undefined)).toBeUndefined()
  })
})
