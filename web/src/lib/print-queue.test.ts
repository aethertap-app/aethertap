import { describe, expect, it, vi } from 'vitest'

import {
  cancelQueue,
  droppedRun,
  exportPrints,
  getQueueRun,
  type QueuePrint,
  type QueueSteps,
  foldQueue,
} from '@/lib/print-queue'

const print = (id: number): QueuePrint => ({ id, name: `Print ${id}`, deck_id: null, queued_at: id })

describe('exportPrints', () => {
  it('exports the queue oldest first, and a print leaves it once its download started', async () => {
    const done: number[] = []
    const removed: number[] = []
    const steps: QueueSteps = {
      list: async () => [print(1), print(2), print(3)],
      exportOne: async (id) => {
        done.push(id)
      },
      remove: async (id) => {
        removed.push(id)
      },
    }
    await exportPrints([print(1), print(2), print(3)], true, steps)
    expect(done).toEqual([1, 2, 3])
    expect(removed).toEqual([1, 2, 3])
    expect(getQueueRun()?.active).toBe(false)
    expect(getQueueRun()?.stopped).toEqual({})
  })

  it('a print that fails stays queued with its reason, and the queue carries on', async () => {
    const removed: number[] = []
    const steps: QueueSteps = {
      list: async () => [print(1), print(2), print(3)],
      exportOne: async (id) => {
        if (id === 2) throw new Error('The print has no cards')
      },
      remove: async (id) => {
        removed.push(id)
      },
    }
    await exportPrints([print(1), print(2), print(3)], true, steps)
    expect(removed).toEqual([1, 3])
    expect(getQueueRun()?.stopped).toEqual({ 2: 'The print has no cards' })
    expect(getQueueRun()?.active).toBe(false)
  })

  it('shows which print is being done and its progress', async () => {
    const seen: (string | number | null)[] = []
    const steps: QueueSteps = {
      list: async () => [print(7)],
      exportOne: async (_id, onProgress) => {
        seen.push(getQueueRun()?.current?.name ?? null)
        onProgress({ step: 'upscaling', done: 1, total: 4, part: 0.5 })
        seen.push(getQueueRun()?.current?.text ?? null)
        seen.push(getQueueRun()?.current?.fraction ?? null)
      },
      remove: async () => {},
    }
    await exportPrints([print(7)], true, steps)
    expect(seen).toEqual(['Print 7', 'Upscaling 1 / 4', 0.375])
  })

  it('does not start a second run while one runs', async () => {
    let release: (() => void) | undefined
    // Resolves once the run is inside its export, which the first run holds.
    let reached: (() => void) | undefined
    const reachedRun = new Promise<void>((r) => {
      reached = r
    })
    let lists = 0
    // The first run's export waits for release; later runs go through at once.
    let held = true
    const steps: QueueSteps = {
      list: async () => {
        lists++
        return [print(1)]
      },
      exportOne: () => {
        reached?.()
        if (!held) return Promise.resolve()
        return new Promise<void>((resolve) => {
          release = resolve
        })
      },
      remove: async () => {},
    }
    const first = exportPrints([print(1)], true, steps)
    // A second start while the first runs does nothing.
    await exportPrints([print(1)], true, steps)
    // The run lists the queue once, before its one print; the second start added none.
    expect(lists).toBe(1)
    expect(getQueueRun()?.active).toBe(true)
    // Once the run holds its export, releasing it lets the run finish.
    await reachedRun
    release?.()
    await first
    expect(getQueueRun()?.active).toBe(false)
    // Once it is done, a run can start again, listing the queue as many times.
    held = false
    await exportPrints([print(1)], true, steps)
    expect(lists).toBe(2)
  })

  it('skips a print removed or deleted while the run goes', async () => {
    const done: number[] = []
    // The queue as the server sees it; the owner takes print 2 out while print 1 exports.
    let queued = [print(1), print(2), print(3)]
    const steps: QueueSteps = {
      list: async () => queued,
      exportOne: async (id) => {
        done.push(id)
        if (id === 1) queued = [print(1), print(3)]
      },
      remove: async (id) => {
        queued = queued.filter((p) => p.id !== id)
      },
    }
    await exportPrints([print(1), print(2), print(3)], true, steps)
    // Print 2 was gone before its turn came; it is not exported.
    expect(done).toEqual([1, 3])
    expect(getQueueRun()?.stopped).toEqual({})
  })

  it('when the queue cannot be read the run stops with nothing done, so no Exported is said', async () => {
    const steps: QueueSteps = {
      list: async () => {
        throw new Error('Could not reach the server')
      },
      exportOne: async () => {},
      remove: async () => {},
    }
    await expect(exportPrints([print(1)], true, steps)).rejects.toThrow('Could not reach the server')
    // The run ends with less done than it began with: the button does not say Exported, and the
    // caller tells the owner.
    expect(getQueueRun()).toMatchObject({ active: false, current: null, stopped: {}, total: 1, done: 0 })
  })
})

describe('the queue on Home', () => {
  const queue = [1, 2, 3, 4, 5].map((id) => ({
    id,
    name: `Print ${id}`,
    deck_id: null,
    queued_at: id,
  }))
  const ids = (list: { id: number }[]) => list.map((p) => p.id)

  it('shows the first three and folds the rest', () => {
    const { shown, folded } = foldQueue(queue, null)
    expect(ids(shown)).toEqual([1, 2, 3])
    expect(ids(folded)).toEqual([4, 5])
  })

  it('while it exports shows the print being done, then the ones that stopped', () => {
    const current = { id: 4, name: 'Print 4', text: '', fraction: 0 }
    const { shown, folded } = foldQueue(queue, { active: true, current, stopped: { 2: 'No art' }, total: 5, done: 1 })
    expect(ids(shown)).toEqual([4, 2])
    expect(ids(folded)).toEqual([1, 3, 5])
  })

  it('never folds a print that stopped', () => {
    const stopped = { 2: 'No art', 3: 'No art', 4: 'No art', 5: 'No art' }
    const { shown, folded } = foldQueue(queue, { active: false, current: null, stopped, total: 5, done: 0 })
    expect(ids(shown)).toEqual([2, 3, 4, 5])
    expect(ids(folded)).toEqual([1])
  })
})

it('a cancel ends the run with nothing failed, and a new run can start', async () => {
  const removed: number[] = []
  const steps = (cancelAt: number | null): QueueSteps => ({
    list: async () => [print(1), print(2), print(3)].filter((p) => !removed.includes(p.id)),
    exportOne: async (id, _progress, signal) => {
      if (id !== cancelAt) return
      cancelQueue()
      signal.throwIfAborted()
    },
    remove: async (id) => {
      removed.push(id)
    },
  })
  await exportPrints([print(1), print(2), print(3)], true, steps(2))
  expect(removed).toEqual([1])
  expect(getQueueRun()).toMatchObject({ active: false, current: null, stopped: {}, done: 1 })
  await exportPrints([print(2), print(3)], true, steps(null))
  expect(removed).toEqual([1, 2, 3])
})

it('one print from its page is not looked for in the queue nor taken out of it, and says why it stopped', async () => {
  const steps: QueueSteps = {
    list: () => Promise.reject(new Error('not asked')),
    exportOne: async (_id, onProgress) => {
      onProgress({ step: 'preparing', done: 61, total: 100, part: 0 })
      throw new Error('The art of Sol Ring could not be downloaded.')
    },
    remove: () => Promise.reject(new Error('not asked')),
  }
  await exportPrints([print(9)], false, steps)
  expect(getQueueRun()?.stopped).toEqual({ 9: 'The art of Sol Ring could not be downloaded.' })
})

it('a page the browser dropped while it exported says so once', async () => {
  const kept = new Map<string, string>()
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => kept.get(k) ?? null,
    setItem: (k: string, v: string) => kept.set(k, v),
    removeItem: (k: string) => kept.delete(k),
  })
  vi.stubGlobal('window', new EventTarget())
  try {
    let dropped: string[] = []
    const steps: QueueSteps = {
      list: async () => [],
      exportOne: async (_id, onProgress) => {
        onProgress({ step: 'upscaling', done: 58, total: 92, part: 0 })
        dropped = [...kept.values()]
      },
      remove: async () => {},
    }
    await exportPrints([print(5)], false, steps)
    expect(droppedRun()).toBeNull()

    kept.set('export-running', dropped.join())
    expect(droppedRun()?.stopped[5]).toContain('The browser closed this page')
    expect(droppedRun()).toBeNull()
  } finally {
    vi.unstubAllGlobals()
  }
})
