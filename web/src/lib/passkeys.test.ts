import { afterEach, describe, expect, it, vi } from 'vitest'

import { addPasskey, passkeyCancelled, passkeysOffered, signInWithPasskey } from '@/lib/passkeys'

const helpers = {
  parseCreationOptionsFromJSON: () => ({}),
  parseRequestOptionsFromJSON: () => ({}),
}

/** A stand-in for the browser's WebAuthn object: the two JSON helpers, and a credential that
 * serialises the way `PublicKeyCredential.toJSON()` does. */
function browserKey() {
  class Key {
    static created: unknown
    static asked: unknown
    static parseCreationOptionsFromJSON(options: unknown) {
      Key.created = options
      return { created: options }
    }
    static parseRequestOptionsFromJSON(options: unknown) {
      Key.asked = options
      return { asked: options }
    }
    json: unknown
    constructor(json: unknown) {
      this.json = json
    }
    toJSON() {
      return this.json
    }
  }
  return Key
}

/** Every call is recorded; each path answers what the server would. */
function stubFetch(answers: Record<string, unknown>) {
  const sent: { path: string; body: string }[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (path: unknown, init?: { body?: unknown }) => {
      const key = String(path)
      sent.push({ path: key, body: String(init?.body) })
      return { ok: true, status: 200, json: async () => answers[key] ?? {} }
    }),
  )
  return sent
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('passkeysOffered', () => {
  it('is true on a secure context where the browser has the JSON helpers', () => {
    vi.stubGlobal('window', { isSecureContext: true })
    vi.stubGlobal('PublicKeyCredential', helpers)
    expect(passkeysOffered()).toBe(true)
  })

  it('is false outside a secure context, whatever the browser has', () => {
    vi.stubGlobal('window', { isSecureContext: false })
    vi.stubGlobal('PublicKeyCredential', helpers)
    expect(passkeysOffered()).toBe(false)
  })

  it('is false when the browser has no JSON helpers', () => {
    vi.stubGlobal('window', { isSecureContext: true })
    vi.stubGlobal('PublicKeyCredential', {})
    expect(passkeysOffered()).toBe(false)
  })

  it('is false when there is no browser at all', () => {
    expect(passkeysOffered()).toBe(false)
  })
})

describe('addPasskey', () => {
  it('asks the browser for a key and sends it back with the ceremony', async () => {
    const Key = browserKey()
    const sent = stubFetch({ '/api/auth/passkeys/start': { ceremony: 'c1', options: { challenge: 'AAA' } } })
    vi.stubGlobal('PublicKeyCredential', Key)
    vi.stubGlobal('navigator', { credentials: { create: async () => new Key({ id: 'k1' }) } })

    await addPasskey('This laptop', 'correct horse')

    expect(sent).toEqual([
      { path: '/api/auth/passkeys/start', body: '{"name":"This laptop","password":"correct horse"}' },
      {
        path: '/api/auth/passkeys/finish',
        body: '{"ceremony":"c1","credential":{"id":"k1"}}',
      },
    ])
    // What the server sends is exactly what the browser's helper takes.
    expect(Key.created).toEqual({ challenge: 'AAA' })
  })

  it('refuses a credential that is not a passkey', async () => {
    const Key = browserKey()
    stubFetch({ '/api/auth/passkeys/start': { ceremony: 'c1', options: {} } })
    vi.stubGlobal('PublicKeyCredential', Key)
    vi.stubGlobal('navigator', { credentials: { create: async () => ({ id: 'not a key' }) } })

    await expect(addPasskey('This laptop', 'correct horse')).rejects.toThrow('The browser gave no passkey')
  })

  it("says a key the device already holds in its own words, not the server's reach", async () => {
    const Key = browserKey()
    stubFetch({ '/api/auth/passkeys/start': { ceremony: 'c1', options: {} } })
    vi.stubGlobal('PublicKeyCredential', Key)
    vi.stubGlobal('navigator', {
      credentials: {
        create: async () => {
          throw new DOMException('The credential already exists', 'InvalidStateError')
        },
      },
    })

    await expect(addPasskey('This laptop', 'correct horse')).rejects.toThrow('This device already has a passkey here')
  })

  it('leaves the closed prompt as the browser threw it, so the screens ignore it', async () => {
    const Key = browserKey()
    stubFetch({ '/api/auth/passkeys/start': { ceremony: 'c1', options: {} } })
    vi.stubGlobal('PublicKeyCredential', Key)
    vi.stubGlobal('navigator', {
      credentials: {
        create: async () => {
          throw new DOMException('Closed', 'NotAllowedError')
        },
      },
    })

    const error = await addPasskey('This laptop', 'correct horse').catch((e: unknown) => e)
    expect(passkeyCancelled(error)).toBe(true)
  })
})

describe('signInWithPasskey', () => {
  it('signs in with the key the browser picks and returns the user', async () => {
    const Key = browserKey()
    const me = {
      signed_in: true,
      needs_code: false,
      must_change_password: false,
      username: 'dana',
      is_admin: false,
    }
    const sent = stubFetch({
      '/api/auth/passkey/sign-in/start': { ceremony: 'c2', options: { challenge: 'BBB' } },
      '/api/auth/passkey/sign-in/finish': me,
    })
    vi.stubGlobal('PublicKeyCredential', Key)
    vi.stubGlobal('navigator', { credentials: { get: async () => new Key({ id: 'k1', response: {} }) } })

    await expect(signInWithPasskey()).resolves.toEqual(me)

    expect(sent).toEqual([
      { path: '/api/auth/passkey/sign-in/start', body: 'undefined' },
      {
        path: '/api/auth/passkey/sign-in/finish',
        body: '{"ceremony":"c2","credential":{"id":"k1","response":{}}}',
      },
    ])
    expect(Key.asked).toEqual({ challenge: 'BBB' })
  })
})

describe('passkeyCancelled', () => {
  it('is true for the error the browser throws when the prompt is closed', () => {
    expect(passkeyCancelled(new DOMException('Closed', 'NotAllowedError'))).toBe(true)
  })

  it('is false for any other failure', () => {
    expect(passkeyCancelled(new DOMException('No key', 'DataError'))).toBe(false)
    expect(passkeyCancelled(new Error('Could not reach the server'))).toBe(false)
    expect(passkeyCancelled(null)).toBe(false)
  })
})
