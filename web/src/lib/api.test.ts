import { afterEach, expect, it, vi } from 'vitest'

import { api, errorText } from './api'

afterEach(() => vi.unstubAllGlobals())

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
