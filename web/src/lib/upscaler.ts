/** The upscaling model in the browser, on the graphics card where the browser gives one. A worker's
 * alone. */

import { InferenceSession, Tensor, env } from 'onnxruntime-web/webgpu'

import { TILE_IN } from '@/lib/print-code'

/** Loads the model; answers what puts one tile through it. */
export async function openUpscaler(model: string) {
  // One thread: several need cross-origin isolation, and the graphics card does the work.
  env.wasm.numThreads = 1
  const session = await InferenceSession.create(`/models/${model}`, {
    executionProviders: 'gpu' in navigator ? ['webgpu', 'wasm'] : ['wasm'],
  })
  return async (tile: Float32Array): Promise<Float32Array> => {
    const input = new Tensor('float32', tile, [1, 3, TILE_IN, TILE_IN])
    const answer = await session.run({ [session.inputNames[0]!]: input })
    return answer[session.outputNames[0]!]!.data as Float32Array
  }
}
