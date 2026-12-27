import { afterEach, describe, expect, it, vi } from 'vitest'

import type { FromWorker } from '@/lib/export-worker'
import { exportHere, stepText, type ExportPlan, type Progress } from '@/lib/exporting'

describe('stepText', () => {
  it('says what an export is doing', () => {
    expect(stepText('preparing', 0, 0)).toBe('Starting')
    expect(stepText('art', 3, 100)).toBe('Downloading art 3 / 100')
    expect(stepText('upscaling', 34, 100)).toBe('Upscaling 34 / 100')
    expect(stepText('writing', 100, 100)).toBe('Writing the PDF')
  })
})

describe('exportHere', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  const plan = { file: 'Abzan-Armor', pieces: [], slots: [], model: 'm' } as unknown as ExportPlan
  let asked: string[] = []
  let saved: string[] = []
  let ended = 0

  /** A page whose worker answers with these, and a server that gives the plan. */
  function page(answers: FromWorker[]) {
    asked = []
    saved = []
    ended = 0
    vi.useFakeTimers()
    vi.stubGlobal('window', { setTimeout: (run: () => void) => setTimeout(run) })
    vi.stubGlobal('document', {
      createElement: () => ({
        click(this: { download: string }) {
          saved.push(this.download)
        },
      }),
    })
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:x')
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      asked.push(`${init?.method} ${url}`)
      return { ok: true, status: url.endsWith('plan') ? 200 : 204, json: async () => plan }
    })
    vi.stubGlobal(
      'Worker',
      class {
        onmessage: ((e: { data: FromWorker }) => void) | null = null
        postMessage() {
          for (const data of answers) this.onmessage?.({ data })
        }
        terminate() {
          ended++
        }
      },
    )
  }
  const going = new AbortController().signal

  /** A page whose worker errors as it is asked to start, with these words. */
  function workerErroring(message: string) {
    asked = []
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      asked.push(`${init?.method} ${url}`)
      return { ok: true, status: url.endsWith('plan') ? 200 : 204, json: async () => plan }
    })
    vi.stubGlobal(
      'Worker',
      class {
        onerror: ((e: ErrorEvent) => void) | null = null
        postMessage() {
          this.onerror?.({ message } as ErrorEvent)
        }
        terminate() {}
      },
    )
  }

  it('saves the PDF and the cut file and counts the print', async () => {
    page([
      { step: 'preparing', done: 0, total: 2, part: 0 },
      { pdf: new Blob(['a']), cut: new Blob(['b']) },
    ])
    const seen: Progress[] = []
    await exportHere(4, (p) => seen.push(p), going)
    vi.runAllTimers()
    expect(saved).toEqual(['Abzan-Armor.pdf', 'Abzan-Armor-cut.pdf'])
    expect(asked).toEqual(['GET /api/prints/4/export-plan', 'POST /api/prints/4/exported'])
    expect(seen).toHaveLength(1)
    expect(ended).toBe(1)
  })

  it('saves and counts nothing when it stops, and leaves no worker', async () => {
    page([{ error: 'The art of Sol Ring could not be downloaded.' }])
    await expect(exportHere(4, () => {}, going)).rejects.toThrow('Sol Ring')
    expect(saved).toEqual([])
    expect(asked).toEqual(['GET /api/prints/4/export-plan'])
    expect(ended).toBe(1)
  })

  it('stops at once when it is cancelled', async () => {
    page([{ step: 'preparing', done: 0, total: 2, part: 0 }])
    const cancel = new AbortController()
    const run = exportHere(4, () => cancel.abort(), cancel.signal)
    await expect(run).rejects.toThrow()
    expect(ended).toBe(1)
  })

  it('says Aethertap was updated when the worker script could not be loaded', async () => {
    workerErroring('')
    await expect(exportHere(4, () => {}, going)).rejects.toThrow('Aethertap was updated. Reload the page.')
  })

  it('keeps the message of a worker error that has one', async () => {
    workerErroring('The worker fell over')
    await expect(exportHere(4, () => {}, going)).rejects.toThrow('The worker fell over')
  })
})
