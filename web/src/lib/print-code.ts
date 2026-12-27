/** The printing code the server runs, in the browser: the Rust of `print/`, built for the web. A
 * worker's alone, since a call takes as long as its picture. */

import url from 'aethertap-print.wasm?url'

import type { Sheet } from '@/lib/api'

/** The words an export gives when a piece of it cannot be loaded: the server runs a newer version,
 * whose files have other names. */
export const UPDATED = 'Aethertap was updated. Reload the page.'

/** What a worker reads a Blob with at once; the page's own types leave it out. */
declare const FileReaderSync: new () => { readAsArrayBuffer: (blob: Blob) => ArrayBuffer }

interface Exports {
  memory: WebAssembly.Memory
  input: (length: number) => number
  output: () => number
  output_len: () => number
  output_width: () => number
  output_height: () => number
  set_sheet: () => number
  prepare_art: (bleedUm: number) => number
  enlarge_art: (bleedUm: number) => number
  tiles_left: () => number
  tile: () => number
  made: () => number
  accept_tile: () => number
  enlarged_art: () => number
  write_file: (cutOnly: number) => number
}

/** A picture ready for the sheet, a JPEG. */
export interface Ready {
  jpeg: Blob
  width: number
  height: number
}

/** The width and height of the model's tiles, as `print/src/enlarge.rs` cuts them. */
export const TILE_IN = 152
const TILE_OUT = TILE_IN * 4

/** The printing code for one print's sheet. */
export async function openPrintCode(sheet: Sheet) {
  // The pictures and the PDF of the file being written; the code asks for them as it goes.
  let pictures: Ready[] = []
  let parts: BlobPart[] = []
  const reader = new FileReaderSync()
  const bytes = (at: number, length: number) => new Uint8Array(code.memory.buffer, at, length)
  const page = {
    picture_len: (n: number) => pictures[n]!.jpeg.size,
    picture_width: (n: number) => pictures[n]!.width,
    picture_height: (n: number) => pictures[n]!.height,
    picture_read: (n: number, to: number) => {
      const jpeg = new Uint8Array(reader.readAsArrayBuffer(pictures[n]!.jpeg))
      bytes(to, jpeg.length).set(jpeg)
    },
    // A Blob of its own, so the browser can keep the PDF on the disk instead of in memory.
    written: (from: number, length: number) => {
      parts.push(new Blob([bytes(from, length).slice()]))
    },
  }
  const answer = await fetch(url)
  // The printing code is loaded late, like the rest of the worker: a file the server no longer
  // has means it runs a newer version.
  if (!answer.ok) throw new Error(UPDATED)
  const { instance } = await WebAssembly.instantiateStreaming(answer, { page })
  const code = instance.exports as unknown as Exports

  const output = () => bytes(code.output(), code.output_len())
  /** Gives the next call its input. */
  const give = (data: Uint8Array) => {
    const at = code.input(data.length)
    bytes(at, data.length).set(data)
  }
  const checked = (went: number) => {
    if (!went) throw new Error(new TextDecoder().decode(output()))
  }
  const json = (value: unknown) => give(new TextEncoder().encode(JSON.stringify(value)))
  const ready = (): Ready => ({
    jpeg: new Blob([output().slice()], { type: 'image/jpeg' }),
    width: code.output_width(),
    height: code.output_height(),
  })

  json(sheet)
  checked(code.set_sheet())
  return {
    /** Art as it was downloaded, made ready for the sheet. */
    prepare(art: Uint8Array, bleedUm: number): Ready {
      give(art)
      checked(code.prepare_art(bleedUm))
      return ready()
    },
    /** The same, made larger first: `run` puts one tile through the model. */
    async enlarge(
      art: Uint8Array,
      bleedUm: number,
      run: (tile: Float32Array) => Promise<Float32Array>,
      onPart: (part: number) => void,
    ): Promise<Ready> {
      give(art)
      checked(code.enlarge_art(bleedUm))
      const total = code.tiles_left()
      for (let left = total; left > 0; left = code.tiles_left()) {
        onPart(1 - left / total)
        const made = await run(new Float32Array(code.memory.buffer, code.tile(), 3 * TILE_IN ** 2).slice())
        const at = code.made()
        new Float32Array(code.memory.buffer, at, 3 * TILE_OUT ** 2).set(made)
        checked(code.accept_tile())
      }
      checked(code.enlarged_art())
      return ready()
    },
    /** The PDF, or its cut file, of these pictures; each slot names its own. */
    write(slots: (number | null)[], from: Ready[], cutOnly: boolean): Blob {
      pictures = from
      parts = []
      json(slots)
      checked(code.write_file(cutOnly ? 1 : 0))
      return new Blob(parts, { type: 'application/pdf' })
    },
  }
}
