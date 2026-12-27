/** The turn's sound: one choice per device, kept in local storage, and on when nothing is kept.
 * The file is imported with `?url&no-inline` so it stays a file of its own in the build: it is
 * under the inline limit, and a sound inlined into the code is blocked by the app's security
 * rules. */

import turnUrl from '@/assets/turn.wav?url&no-inline'

const SOUND_KEY = 'aethertap:sound'

/** Whether the turn's sound is on: one choice per device, and on when nothing is stored. Storage
 * that throws, as a private window's does, leaves it on. */
export function soundOn(): boolean {
  try {
    return localStorage.getItem(SOUND_KEY) !== '0'
  } catch {
    return true
  }
}

/** Keeps the choice for this device. Storage that throws leaves the choice unkept. */
export function setSoundOn(on: boolean): void {
  try {
    localStorage.setItem(SOUND_KEY, on ? '1' : '0')
  } catch {
    // Storage that throws: the choice is not kept, and the sound stays as it is.
  }
}

/** The context and the decoded sound, kept once decoded so each turn starts with no wait. */
let audio: AudioContext | null = null
let sound: AudioBuffer | null = null
let decoding: Promise<AudioBuffer | null> | null = null

/** Plays the turn's sound once when the sound is on: Web Audio, so music already playing on a
 * phone carries on, and decoded once and kept, so it starts with no wait. Call it inside the tap
 * that starts the turn, or browsers block it. A browser that refuses to play stays silent, with
 * no error on screen. */
export async function playTurn(): Promise<void> {
  if (!soundOn()) return
  try {
    const ctx = (audio ??= new AudioContext())
    ctx.resume().catch(() => {
      // A context that cannot be resumed stays silent.
    })
    if (sound === null) {
      decoding ??= decode(ctx)
      const buffer = await decoding
      if (buffer === null) {
        // The file did not decode: this turn stays silent and the next one tries again.
        decoding = null
        return
      }
      sound = buffer
    }
    play(ctx, sound)
  } catch {
    // A browser that refuses to play stays silent, with no error on screen.
  }
}

/** Fetches the sound file and decodes it once; null when it cannot. */
async function decode(ctx: AudioContext): Promise<AudioBuffer | null> {
  try {
    const response = await fetch(turnUrl)
    return await ctx.decodeAudioData(await response.arrayBuffer())
  } catch {
    return null
  }
}

/** Starts the sound once on the context's destination. */
function play(ctx: AudioContext, buffer: AudioBuffer): void {
  try {
    const source = ctx.createBufferSource()
    source.buffer = buffer
    source.connect(ctx.destination)
    source.start()
  } catch {
    // A browser that refuses to play stays silent.
  }
}
