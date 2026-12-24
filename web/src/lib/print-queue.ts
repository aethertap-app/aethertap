/** The print queue, and exporting, one print or the whole queue as one PDF each,
 * oldest added first. The queue itself is the server's; the run lives here, out of any page, so
 * it carries on while the owner moves around Aethertap. If Aethertap is closed, what is not done
 * yet starts over. */

import { useMutation, useQuery } from '@tanstack/react-query'
import { toast } from 'sonner'

import { api, errorText, queryClient } from '@/lib/api'
import { exportHere, stepText, type Progress } from '@/lib/exporting'

export interface QueuePrint {
  id: number
  name: string
  deck_id: number | null
  /** When the print was added, in Unix milliseconds; the queue goes by it. */
  queued_at: number
  /** Who sent it, for a print sent to the user. */
  from?: string | null
}

export const PRINT_QUEUE = ['print-queue'] as const

export function usePrintQueue() {
  return useQuery({ queryKey: PRINT_QUEUE, queryFn: () => api<QueuePrint[]>('/api/print-queue') })
}

/** Takes a print out of the queue; the panel's Remove and the run's own step both use it. */
export function useRemoveFromQueue() {
  return useMutation({
    mutationFn: (id: number) => api(`/api/print-queue/${id}`, { method: 'DELETE' }),
    onSuccess: (_removed, id) => {
      forgetQueueError(id)
      void queryClient.invalidateQueries({ queryKey: PRINT_QUEUE })
    },
    onError: (error) => toast.error(errorText(error)),
  })
}

/** An export run: one print, or the queue. */
export interface QueueRun {
  /** True while a run goes on, also between two prints. */
  active: boolean
  /** The print being done now, the words of its step, and its fraction done; null between prints. */
  current: { id: number; name: string; text: string; fraction: number } | null
  /** Why the prints that did not go through stopped, by print id. */
  stopped: Record<number, string>
  /** How many prints the run began with, and how many went through so far. */
  total: number
  done: number
}

/** The prints Home shows before the rest fold away. */
export const SHOWN = 3

/** What Home's panel shows and what it folds: the first three in the queue; while an export runs, the
 * print being done, then those that stopped, so nothing that needs the user is folded away. */
export function foldQueue(queue: QueuePrint[], run: QueueRun | null): { shown: QueuePrint[]; folded: QueuePrint[] } {
  const stopped = queue.filter((p) => run?.stopped[p.id])
  const current = run?.active ? queue.filter((p) => p.id === run.current?.id) : []
  const first = [...current, ...stopped]
  const shown =
    run?.active && first.length > 0
      ? first
      : [...stopped, ...queue.filter((p) => !stopped.includes(p))].slice(0, Math.max(SHOWN, stopped.length))
  return { shown, folded: queue.filter((p) => !shown.includes(p)) }
}

/** Where the tab keeps what is being exported, so a page the browser dropped can say so. */
const RUNNING = 'export-running'

/** The run a page starts with: nothing, or the export that was going when the browser dropped the
 * page. A page that is left or reloaded clears the note itself; one that is dropped cannot. */
export function droppedRun(): QueueRun | null {
  if (typeof sessionStorage === 'undefined') return null
  const id = sessionStorage.getItem(RUNNING)
  sessionStorage.removeItem(RUNNING)
  if (!id) return null
  const reason = 'The browser closed this page to free memory. Keep it in front while it exports.'
  return { active: false, current: null, stopped: { [Number(id)]: reason }, total: 1, done: 0 }
}

const forgetRunning = () => sessionStorage.removeItem(RUNNING)

let run: QueueRun | null = droppedRun()
const listeners = new Set<() => void>()

/** For a component to follow the run with useSyncExternalStore. */
export function subscribeQueueRun(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function getQueueRun(): QueueRun | null {
  return run
}

function setRun(next: QueueRun | null) {
  run = next
  for (const fn of listeners) fn()
}

/** A print's failure stops showing once it is out of the queue, added again or not. */
export function forgetQueueError(id: number) {
  if (!run || !(id in run.stopped)) return
  const stopped = { ...run.stopped }
  delete stopped[id]
  setRun({ ...run, stopped })
}

/** The steps a run needs; the real ones below, a test passes its own. */
export interface QueueSteps {
  /** The queue now, oldest added first. */
  list: () => Promise<{ id: number }[]>
  /** Exports one print as it is saved and saves its files. Stops at once when the signal aborts.
   * Rejects when the print could not be exported. */
  exportOne: (id: number, onProgress: (p: Progress) => void, signal: AbortSignal) => Promise<void>
  /** Takes a print out of the queue. */
  remove: (id: number) => Promise<unknown>
}

const realSteps: QueueSteps = {
  list: () => api<QueuePrint[]>('/api/print-queue'),
  exportOne: exportHere,
  remove: (id) => api(`/api/print-queue/${id}`, { method: 'DELETE' }),
}

/** The run's cancellation, set while one goes. */
let cancelling: AbortController | null = null

/** Stops the run: what is being done and what waits after it stay as they were, no
 * error shows, and a new run can start. */
export function cancelQueue() {
  cancelling?.abort()
}

/** The browser asks before it closes a page that is exporting. */
const askFirst = (event: BeforeUnloadEvent) => event.preventDefault()

/** Exports prints, one after another. From the queue, `queued`, a print leaves it
 * once its PDF is saved. One that fails says why and the run carries on with the rest. */
export async function exportPrints(
  prints: { id: number; name: string }[],
  queued: boolean,
  steps: QueueSteps = realSteps,
): Promise<void> {
  if (cancelling) return
  const controller = (cancelling = new AbortController())
  const { signal } = controller
  const stopped: Record<number, string> = {}
  const total = prints.length
  let done = 0
  setRun({ active: true, current: null, stopped, total, done })
  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', askFirst)
    window.addEventListener('pagehide', forgetRunning)
  }
  try {
    for (const { id, name } of prints) {
      if (signal.aborted) break
      // The owner may take a print out of the queue, or delete it, while the run goes.
      if (queued && !(await steps.list()).some((p) => p.id === id)) continue
      const show = (p: Progress) => {
        const fraction = p.total ? Math.min(1, (p.done + p.part) / p.total) : 0
        const current = { id, name, text: stepText(p.step, p.done, p.total), fraction }
        setRun({ active: true, current, stopped, total, done })
      }
      show({ step: 'preparing', done: 0, total: 0, part: 0 })
      if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(RUNNING, String(id))
      try {
        await steps.exportOne(id, show, signal)
        done += 1
        // Whether its place in the queue goes is the owner's to redo by hand if this cannot
        // reach the server.
        if (queued) await steps.remove(id).catch(() => {})
      } catch (e) {
        // A cancel is not a failure.
        if (signal.aborted) break
        stopped[id] = e instanceof Error ? e.message : String(e)
      }
      void queryClient.invalidateQueries({ queryKey: PRINT_QUEUE })
    }
  } finally {
    cancelling = null
    if (typeof window !== 'undefined') {
      window.removeEventListener('beforeunload', askFirst)
      window.removeEventListener('pagehide', forgetRunning)
      forgetRunning()
    }
    setRun({ active: false, current: null, stopped, total, done })
  }
}
