import { afterEach, expect, it, vi } from 'vitest'

import { api, errorText } from './api'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

const failure = () =>
  api('/api/decks').then(
    () => '',
    (error: unknown) => errorText(error),
  )

it('says why the app got no answer when Android gives a reason', async () => {
  vi.stubGlobal('fetch', () => Promise.resolve(new Response('timeout', { status: 599 })))
  expect(await failure()).toBe('Could not reach the server: timeout')
})

it('keeps to plain words without a reason, and in a browser', async () => {
  vi.stubGlobal('fetch', () => Promise.resolve(new Response(null, { status: 599 })))
  expect(await failure()).toBe('Could not reach the server')
  vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
  expect(await failure()).toBe('Could not reach the server')
})

it('shows the words of a failure that has them', () => {
  // A browser's refusal of a passkey, and the app's own refusals, say what happened.
  expect(errorText(new Error('This device already has a passkey here'))).toBe('This device already has a passkey here')
  // Without words of its own, or without a failure at all, the plain words stay.
  expect(errorText(new Error(''))).toBe('Could not reach the server')
  expect(errorText('no failure')).toBe('Could not reach the server')
})

it('sends a new deck under the key the waiting change would carry', async () => {
  // The app, so the change goes by hand; the moment is taken before the first try, and the deck
  // carries it as a key: a lost answer cannot make the deck twice.
  vi.resetModules()
  const sent: Record<string, unknown>[] = []
  vi.stubGlobal('__TAURI__', {
    core: {
      invoke: async (_command: string, args: Record<string, unknown>) => {
        sent.push(args)
        return { reached: true, status: 200, body: '{"id":1}' }
      },
      addPluginListener: async () => ({ unregister: async () => undefined }),
    },
  })
  vi.spyOn(Date, 'now').mockReturnValue(1765990000123)
  const { api: ask } = await import('./api')

  await ask('/api/decks', { method: 'POST', body: { name: 'Eight' } })

  expect(sent).toEqual([{ method: 'POST', path: '/api/decks', body: '{"name":"Eight","made_key":1765990000123}' }])
})
