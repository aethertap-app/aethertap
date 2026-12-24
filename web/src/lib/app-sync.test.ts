import { afterEach, describe, expect, it, vi } from 'vitest'

import { isBehind } from '@/lib/app-sync'
import type { AppState } from '@/lib/app'

const base: AppState = {
  server: 'http://home:8380',
  offline: false,
  waiting: [],
  refused: null,
  settled: {},
  pictures: 0,
}

describe('isBehind', () => {
  it('reads again once the server answers, not when it goes', () => {
    expect(isBehind(base, { ...base, offline: true })).toBe(true)
    expect(isBehind({ ...base, offline: true }, base)).toBe(false)
  })
})

/** The fake router and the collected effects the opening tests run through, hoisted so the module
 * mocks below reach them. */
const harness = vi.hoisted(() => {
  const router = { pathname: '/', navigated: [] as string[] }
  const effects: Array<() => void> = []
  return {
    router,
    effects,
    useLocation: () => ({ pathname: router.pathname }),
    useNavigate: () => (to: string) => {
      router.navigated.push(to)
    },
  }
})

vi.mock('react-router', () => ({
  useLocation: harness.useLocation,
  useNavigate: harness.useNavigate,
}))

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return {
    ...actual,
    // The hook runs outside a component in these tests: its effects are collected, and the test
    // runs them as a mount would.
    useEffect: (run: () => void) => {
      harness.effects.push(run)
    },
    useSyncExternalStore: (_subscribe: unknown, get: () => unknown) => get(),
  }
})

describe("a tap's path", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    harness.router.navigated.length = 0
    harness.effects.length = 0
  })

  /** Loads the app modules afresh with the fake app present and opens the interface as the page
   * does; answers with the real `take` the app registered as its state listener. */
  async function loadApp(first: AppState) {
    vi.resetModules()
    const heard: Array<(now: AppState) => void> = []
    vi.stubGlobal('__TAURI__', {
      core: {
        invoke: async (command: string) => (command === 'plugin:bridge|state' ? first : null),
        addPluginListener: async (_plugin: string, _event: string, listener: (now: AppState) => void) => {
          heard.push(listener)
          return { unregister: async () => undefined }
        },
      },
    })
    const app = await import('@/lib/app')
    await app.openApp()
    const take = heard.at(-1)
    if (!take) throw new Error('the app registered no state listener')
    return take
  }

  /** Runs the hook once, as a mount: it runs, its effects run, and `again` runs them a second
   * time, as StrictMode does. */
  function mount(hook: () => void, again = false) {
    harness.effects.length = 0
    hook()
    const effects = [...harness.effects]
    harness.effects.length = 0
    for (const effect of effects) effect()
    if (again) for (const effect of effects) effect()
  }

  it('opens the path a cold start handed over, after the state that follows took it out', async () => {
    const take = await loadApp(base)
    const { useSettledDeck } = await import('@/lib/app-sync')
    take({ ...base, open: '/games' })
    take({ ...base, open: null })
    // Only now the page is drawn, as after a cold start.
    mount(useSettledDeck)
    expect(harness.router.navigated).toEqual(['/games'])
  })

  it('opens the same path again when the app hands it over a second time', async () => {
    const take = await loadApp(base)
    const { useSettledDeck } = await import('@/lib/app-sync')
    take({ ...base, open: '/games' })
    mount(useSettledDeck)
    expect(harness.router.navigated).toEqual(['/games'])
    take({ ...base, open: null })
    mount(useSettledDeck)
    expect(harness.router.navigated).toEqual(['/games'])
    take({ ...base, open: '/games' })
    mount(useSettledDeck)
    expect(harness.router.navigated).toEqual(['/games', '/games'])
  })

  it('moves nothing for a state without a path', async () => {
    const take = await loadApp(base)
    const { useSettledDeck } = await import('@/lib/app-sync')
    take(base)
    take({ ...base, open: null })
    mount(useSettledDeck)
    expect(harness.router.navigated).toEqual([])
  })

  it("keeps the path through StrictMode's second run of the effect", async () => {
    const take = await loadApp(base)
    const { useSettledDeck } = await import('@/lib/app-sync')
    take({ ...base, open: '/games' })
    take({ ...base, open: null })
    mount(useSettledDeck, true)
    expect(harness.router.navigated).toEqual(['/games'])
  })
})
