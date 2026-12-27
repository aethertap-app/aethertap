import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { ExportPlan } from '@/lib/exporting'
import type { FromWorker } from '@/lib/export-worker'
import '@/lib/export-worker'
import { sheet } from '@/lib/test-fixtures'

// The worker assigns its message handler when the module loads, so the global has to exist first.
vi.hoisted(() => {
  ;(globalThis as Record<string, unknown>).onmessage = null
})

/** The printing code the worker gets, so a test makes one of its calls fail. */
const code = vi.hoisted(() => ({ prepare: vi.fn(), enlarge: vi.fn(), write: vi.fn() }))
vi.mock('@/lib/print-code', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/print-code')>()),
  openPrintCode: async () => code,
}))
// The upscaler is loaded late, like the printing code; here it can never be loaded.
vi.mock('@/lib/upscaler', () => {
  throw new Error('Failed to fetch dynamically imported module')
})

describe('the export worker', () => {
  const posted: FromWorker[] = []
  const errors = () => posted.filter((m): m is { error: string } => 'error' in m).map((m) => m.error)

  beforeEach(() => {
    posted.length = 0
    vi.stubGlobal('postMessage', (message: FromWorker) => posted.push(message))
    vi.stubGlobal('fetch', async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(4) }))
    code.prepare.mockReset()
    code.enlarge.mockReset()
    code.write.mockReset()
  })
  afterEach(() => vi.unstubAllGlobals())

  const plan = (pieces: ExportPlan['pieces']): ExportPlan =>
    ({ sheet: sheet(), slots: [], pieces, model: 'm', file: 'f' }) as ExportPlan
  const piece = (name: string, upscale = false): ExportPlan['pieces'][number] => ({
    name,
    source: '/img/a.jpg',
    bleed_um: 1000,
    upscale,
  })

  /** Hands the plan to the worker and waits for it to answer with an error. */
  const stopped = async (p: ExportPlan) => {
    const onmessage = (globalThis as Record<string, unknown>).onmessage as (event: { data: ExportPlan }) => void
    onmessage({ data: p })
    await vi.waitFor(() => expect(errors()).toHaveLength(1))
  }

  it('names the card a broken picture stops on', async () => {
    code.prepare.mockImplementation(() => {
      throw new Error('art: unexpected end of file')
    })
    await stopped(plan([piece('Sol Ring')]))
    expect(errors()).toEqual(['Sol Ring: art: unexpected end of file'])
  })

  it('names the card the memory ran out on', async () => {
    class RuntimeError extends Error {}
    vi.stubGlobal('WebAssembly', { RuntimeError })
    code.prepare.mockImplementation(() => {
      throw new RuntimeError('out of memory')
    })
    await stopped(plan([piece('Sol Ring')]))
    expect(errors()).toEqual(['Sol Ring: There was not enough memory for this card.'])
  })

  it('leaves a download that failed to name its own card, and no other', async () => {
    vi.stubGlobal('fetch', async () => ({ ok: false, status: 404 }))
    await stopped(plan([piece('Sol Ring')]))
    expect(errors()).toEqual(['The art of Sol Ring could not be downloaded.'])
  })

  it("says an error while the PDF is written without a card's name", async () => {
    code.write.mockImplementation(() => {
      throw new Error('The PDF could not be written')
    })
    await stopped(plan([piece('Sol Ring')]))
    expect(errors()).toEqual(['The PDF could not be written'])
  })

  it('says Aethertap was updated when the upscaler cannot be loaded', async () => {
    await stopped(plan([piece('Sol Ring', true)]))
    expect(errors()).toEqual(['Aethertap was updated. Reload the page.'])
  })
})
