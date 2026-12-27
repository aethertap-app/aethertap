import { afterEach, describe, expect, it, vi } from 'vitest'

import { copyPicture, copyText, importCode, inspectCode } from '@/lib/share'

/** One fetch answer, as api() reads it. */
function answer(body: unknown) {
  return vi.fn(async () => ({ ok: true, status: 200, json: async () => body }))
}
describe('copyText', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('copies when there is a clipboard', async () => {
    const writeText = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    expect(await copyText('AETH1:x')).toBe(true)
    expect(writeText).toHaveBeenCalledWith('AETH1:x')
  })
  it('says false where there is no clipboard, as on plain HTTP', async () => {
    vi.stubGlobal('navigator', {})
    expect(await copyText('AETH1:x')).toBe(false)
  })
  it('says false when the clipboard refuses', async () => {
    vi.stubGlobal('navigator', {
      clipboard: {
        writeText: vi.fn(async () => {
          throw new Error('no')
        }),
      },
    })
    expect(await copyText('AETH1:x')).toBe(false)
  })
})
describe('copyPicture', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('says false where there is no clipboard, as on plain HTTP', async () => {
    vi.stubGlobal('navigator', {})
    expect(await copyPicture(async () => new Blob(['x']))).toBe(false)
  })
  it('writes the picture when there is a clipboard', async () => {
    const write = vi.fn(async () => {})
    vi.stubGlobal('navigator', { clipboard: { write } })
    vi.stubGlobal('ClipboardItem', class {})
    const blob = new Blob(['x'], { type: 'image/png' })
    expect(await copyPicture(async () => blob)).toBe(true)
    expect(write).toHaveBeenCalled()
  })
  it('lets a clipboard that refuses throw, as the window tells it', async () => {
    vi.stubGlobal('navigator', {
      clipboard: {
        write: vi.fn(async () => {
          throw new Error('no')
        }),
      },
    })
    vi.stubGlobal('ClipboardItem', class {})
    await expect(copyPicture(async () => new Blob(['x']))).rejects.toThrow('no')
  })
})
describe('the share code calls', () => {
  afterEach(() => vi.unstubAllGlobals())
  it('reading a code posts it and answers what it holds', async () => {
    const fetch = answer({ name: 'Krenko', format: 'commander', author: 'wise', cards: 3 })
    vi.stubGlobal('fetch', fetch)
    const inspected = await inspectCode('AETH1:x')
    expect(inspected.cards).toBe(3)
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/share/inspect')
    expect(init.method).toBe('POST')
    expect(init.body).toBe(JSON.stringify({ code: 'AETH1:x' }))
  })
  it('importing a code posts it and answers the new deck', async () => {
    const deck = { id: 7, name: 'Krenko', author: 'wise', format: 'commander', updated_at: 1, cards: [], misses: [] }
    const fetch = answer(deck)
    vi.stubGlobal('fetch', fetch)
    const created = await importCode('AETH1:x')
    expect(created.id).toBe(7)
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('/api/share/import')
    expect(init.method).toBe('POST')
  })
})
