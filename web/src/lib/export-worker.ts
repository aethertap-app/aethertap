/** Prepares a print's PDF, out of the page's way: the art from the server, larger when the print asks
 * for it, made ready for the sheet, and the PDF of it all. Nothing goes back to the server. */

import type { ExportPlan, Step } from '@/lib/exporting'
import { UPDATED, openPrintCode, type Ready } from '@/lib/print-code'

export type FromWorker =
  { step: Step; done: number; total: number; part: number } | { pdf: Blob; cut: Blob | null } | { error: string }

const say = (message: FromWorker) => postMessage(message)

/** The piece being worked on; an error that stops on it is named with it. Empty between the
 * pieces and while the PDF is written, which have no piece of their own. */
let working = ''

async function download(piece: ExportPlan['pieces'][number]): Promise<Uint8Array> {
  const answer = await fetch(piece.source, { credentials: 'same-origin' }).catch(() => null)
  if (!answer?.ok) throw new Error(`The art of ${piece.name} could not be downloaded.`)
  return new Uint8Array(await answer.arrayBuffer())
}

async function run(plan: ExportPlan) {
  const { pieces, sheet } = plan
  const code = await openPrintCode(sheet)
  const enlarges = pieces.some((p) => p.upscale)
  // The runtime is large, so only a print that upscales loads it. It is loaded late, like the
  // printing code: a piece that cannot be loaded means the server runs a newer version.
  const runtime = enlarges ? await import('@/lib/upscaler').catch(() => null) : null
  if (enlarges && !runtime) throw new Error(UPDATED)
  const upscale = runtime ? await runtime.openUpscaler(plan.model) : null
  const step = enlarges ? 'upscaling' : 'preparing'
  const total = pieces.length
  const pictures: Ready[] = []
  let next = pieces[0] ? download(pieces[0]) : null
  for (const [done, piece] of pieces.entries()) {
    say({ step, done, total, part: 0 })
    // A download that fails names its own piece; the piece being worked on is named from here.
    working = ''
    const art = await next!
    // The next card's art comes down while this one is worked on. A failure waits for its turn.
    const after = pieces[done + 1]
    next = after ? download(after) : null
    next?.catch(() => {})
    working = piece.name
    pictures.push(
      upscale && piece.upscale
        ? await code.enlarge(art, piece.bleed_um, upscale, (part) => say({ step, done, total, part }))
        : code.prepare(art, piece.bleed_um),
    )
  }
  working = ''
  say({ step: 'writing', done: total, total, part: 0 })
  const pdf = code.write(plan.slots, pictures, false)
  say({ pdf, cut: sheet.cutting.cut_file ? code.write(plan.slots, pictures, true) : null })
}

onmessage = (event: MessageEvent<ExportPlan>) => {
  run(event.data).catch((e: unknown) => {
    // The printing code stops short instead of saying why when a picture does not fit in memory.
    const error =
      e instanceof WebAssembly.RuntimeError
        ? 'There was not enough memory for this card.'
        : e instanceof Error
          ? e.message
          : String(e)
    say({ error: working ? `${working}: ${error}` : error })
  })
}
