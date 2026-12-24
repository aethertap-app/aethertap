/** Exporting a print: this computer prepares the PDF in a worker and saves it. */

import { api, queryClient, type Sheet } from '@/lib/api'
import { inApp } from '@/lib/app'
import type { FromWorker } from '@/lib/export-worker'
import type { Print } from '@/lib/prints'

/** Exporting is for computers: a phone or a tablet has too little memory and takes far too long. */
export const canExport = !inApp && !globalThis.matchMedia?.('(pointer: coarse)').matches

export type Step = 'art' | 'upscaling' | 'preparing' | 'writing'

/** What the worker needs to prepare a print's PDF. */
export interface ExportPlan {
  sheet: Sheet
  slots: (number | null)[]
  pieces: { name: string; source: string; bleed_um: number; upscale: boolean }[]
  model: string
  file: string
}

function exportCounted(printId: number) {
  void queryClient.invalidateQueries({ queryKey: ['print', printId] })
  void queryClient.invalidateQueries({ queryKey: ['print-queue'] })
}

/** The layout on screen is saved first, so the export uses it as shown. */
export async function saveSheet(printId: number, sheet: Sheet) {
  await api<Print>(`/api/prints/${printId}`, { method: 'PATCH', body: { sheet } })
}

/** What an export is doing, such as "Upscaling 34 / 100". */
export function stepText(step: Step, done: number, total: number): string {
  if (step === 'writing') return 'Writing the PDF'
  if (total === 0) return 'Starting'
  const doing = { art: 'Downloading art', upscaling: 'Upscaling', preparing: 'Preparing' }[step]
  return `${doing} ${done} / ${total}`
}

/** How far an export is. */
export interface Progress {
  step: Step
  /** Cards done, of `total`. */
  done: number
  total: number
  /** How much of the next one is done, 0 to 1. */
  part: number
}

/** Prepares a print's PDF, saves it and counts it. Stops at once when the signal
 * aborts, leaving nothing. */
export async function exportHere(printId: number, onProgress: (p: Progress) => void, signal: AbortSignal) {
  const plan = await api<ExportPlan>(`/api/prints/${printId}/export-plan`)
  signal.throwIfAborted()
  const worker = new Worker(new URL('./export-worker.ts', import.meta.url), { type: 'module' })
  try {
    const made = await new Promise<{ pdf: Blob; cut: Blob | null }>((resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason as Error), { once: true })
      worker.onerror = (e) => reject(new Error(e.message || 'The export could not start.'))
      worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
        if ('error' in data) reject(new Error(data.error))
        else if ('pdf' in data) resolve(data)
        else onProgress(data)
      }
      worker.postMessage(plan)
    })
    save(made.pdf, `${plan.file}.pdf`)
    // The cut file goes a moment after the PDF, so the browser takes both.
    if (made.cut) window.setTimeout(() => save(made.cut!, `${plan.file}-cut.pdf`), 1500)
  } finally {
    worker.terminate()
  }
  // The PDF is saved; a server that is gone by now only misses the count.
  await api(`/api/prints/${printId}/exported`, { method: 'POST' }).catch(() => {})
  exportCounted(printId)
}

function save(file: Blob, name: string) {
  const url = URL.createObjectURL(file)
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  // Long enough for the browser to have copied it, however large.
  window.setTimeout(() => URL.revokeObjectURL(url), 10 * 60_000)
}

export const megabytes = (bytes: number) => `${Math.round(bytes / 1e6)} MB`
