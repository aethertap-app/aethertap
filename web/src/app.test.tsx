import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { App } from '@/app'
import { ME, api, queryClient, signedOut, type Me } from '@/lib/api'
import { SETTINGS } from '@/lib/settings'

/** A signed in user, as the question who is signed in answers. */
const dana: Me = {
  signed_in: true,
  needs_code: false,
  must_change_password: false,
  must_set_totp: false,
  id: 1,
  username: 'dana',
  is_admin: false,
  look: null,
  must_choose_name: false,
}

afterEach(() => {
  vi.unstubAllGlobals()
  queryClient.clear()
})

describe('the rules for ending a session', () => {
  it('a 401 removes everything but the question who is signed in', async () => {
    queryClient.setQueryData(['decks'], [{ id: 1 }])
    queryClient.setQueryData(ME, dana)
    vi.stubGlobal('fetch', () =>
      Promise.resolve(new Response(JSON.stringify({ error: 'Not signed in' }), { status: 401 })),
    )

    await expect(api('/api/decks')).rejects.toThrow('Not signed in')

    expect(
      queryClient
        .getQueryCache()
        .findAll()
        .map((q) => q.queryKey[0]),
    ).toEqual(['me'])
    expect(queryClient.getQueryState(ME)?.isInvalidated).toBe(true)
  })

  it('signedOut does the same, with the signed-out answer', () => {
    queryClient.setQueryData(['decks'], [{ id: 1 }])
    vi.stubGlobal('window', { history: { replaceState: () => undefined } })
    const nobody: Me = { ...dana, signed_in: false, id: null, username: null }

    signedOut(nobody)

    expect(
      queryClient
        .getQueryCache()
        .findAll()
        .map((q) => q.queryKey[0]),
    ).toEqual(['me'])
    expect(queryClient.getQueryData(ME)).toEqual(nobody)
  })

  it('App keeps the page when a later check fails', async () => {
    const client = new QueryClient()
    client.setQueryData(ME, dana)
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
    // The check that fails after the first keeps the answer it had.
    await client.refetchQueries({ queryKey: ME, type: 'all' })

    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <App />
      </QueryClientProvider>,
    )

    // The page stays: an error is for the first look alone.
    expect(html).toContain('Opening Aethertap')
    expect(html).not.toContain('Could not reach the server')
  })

  it('App keeps the Setup screen when a settings check fails after the first', async () => {
    const client = new QueryClient()
    client.setQueryData(ME, { ...dana, is_admin: true })
    client.setQueryData(SETTINGS, {
      values: { setup_done: false, auto_tokens: false, require_totp: false },
    })
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('Failed to fetch')))
    // The check that fails after the first keeps the answer it had.
    await client.refetchQueries({ queryKey: SETTINGS, type: 'all' })

    const html = renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <App />
      </QueryClientProvider>,
    )

    // The screen stays: an error is for the first look alone.
    expect(html).toContain('Welcome to Aethertap.')
    expect(html).not.toContain('Could not reach the server')
  })
})
