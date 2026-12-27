import { afterEach, describe, expect, it, vi } from 'vitest'

/** A stand-in for localStorage, so the sound never touches the real one. */
function stubStorage(): void {
  const store = new Map<string, string>()
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, String(v)),
    removeItem: (k: string) => void store.delete(k),
    key: (i: number) => [...store.keys()][i] ?? null,
    get length() {
      return store.size
    },
  })
}

/** One source a fake context made: what it connected and started. */
interface FakeSource {
  connect: ReturnType<typeof vi.fn>
  start: ReturnType<typeof vi.fn>
}

/** What a fake audio context saw: every source it made, and how many times it decoded. */
interface AudioStub {
  sources: FakeSource[]
  decoded: number
}

/** A fake audio context: every source it makes is kept, so a test can see what started. */
function stubAudio(): AudioStub {
  const stub: AudioStub = { sources: [], decoded: 0 }
  class FakeAudioContext {
    readonly destination = {}
    resume = vi.fn(() => Promise.resolve())
    decodeAudioData = vi.fn(async (_data: ArrayBuffer) => {
      stub.decoded++
      return { decoded: true }
    })
    createBufferSource(): FakeSource {
      const source: FakeSource = { connect: vi.fn(), start: vi.fn() }
      stub.sources.push(source)
      return source
    }
  }
  vi.stubGlobal('AudioContext', FakeAudioContext)
  return stub
}

/** A fetch that hands the sound file back. */
function stubFetch(): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('RIFF')),
  )
}

describe('the turn sound', () => {
  afterEach(() => {
    // The module keeps its context and its decoded sound; every test gets a fresh one.
    vi.resetModules()
    vi.unstubAllGlobals()
  })

  /** The sound module afresh, so one test's context and decoded sound never reach the next. */
  async function fresh(): Promise<typeof import('@/lib/turn-sound')> {
    return import('@/lib/turn-sound')
  }

  it('plays the file once per turn when the sound is on, decoded once and kept', async () => {
    stubStorage()
    const stub = stubAudio()
    stubFetch()
    const { playTurn, soundOn } = await fresh()
    // Nothing is stored: the sound is on.
    expect(soundOn()).toBe(true)
    await playTurn()
    await playTurn()
    // Each turn that starts plays the sound once, and the file was decoded once and kept.
    expect(stub.sources).toHaveLength(2)
    expect(stub.sources[0]?.start).toHaveBeenCalledTimes(1)
    expect(stub.decoded).toBe(1)
  })

  it('stays silent when the sound is off', async () => {
    stubStorage()
    const stub = stubAudio()
    stubFetch()
    const { playTurn, setSoundOn } = await fresh()
    setSoundOn(false)
    await playTurn()
    expect(stub.sources).toHaveLength(0)
    expect(stub.decoded).toBe(0)
  })

  it('keeps the choice for the device', async () => {
    stubStorage()
    const { setSoundOn, soundOn } = await fresh()
    // Nothing is stored: on.
    expect(soundOn()).toBe(true)
    setSoundOn(false)
    expect(soundOn()).toBe(false)
    expect(localStorage.getItem('aethertap:sound')).toBe('0')
    setSoundOn(true)
    expect(soundOn()).toBe(true)
  })

  it('is on when storage throws', async () => {
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('no storage')
      },
      setItem: () => {
        throw new Error('no storage')
      },
    })
    const { playTurn, setSoundOn, soundOn } = await fresh()
    expect(soundOn()).toBe(true)
    // Setting does not throw either, and the sound stays on and plays.
    setSoundOn(false)
    expect(soundOn()).toBe(true)
    const stub = stubAudio()
    stubFetch()
    await playTurn()
    expect(stub.sources).toHaveLength(1)
  })

  it('stays silent on a sound that will not decode, and tries again next turn', async () => {
    stubStorage()
    const stub = stubAudio()
    let failed = false
    vi.stubGlobal('fetch', async () => {
      if (!failed) {
        failed = true
        throw new TypeError('Failed to fetch')
      }
      return new Response('RIFF')
    })
    const { playTurn } = await fresh()
    await playTurn()
    expect(stub.sources).toHaveLength(0)
    await playTurn()
    expect(stub.sources).toHaveLength(1)
  })
})
