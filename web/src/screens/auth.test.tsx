import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { ME, signIn, type Me } from '@/lib/api'
import { TotpSetup } from '@/components/settings/two-factor'
import { codePattern } from '@/lib/code'
import { ChooseName, CodeStep, SetPassword, SignIn } from '@/screens/auth'

const signedIn = {
  signed_in: true,
  needs_code: false,
  must_change_password: false,
  username: 'dana',
  is_admin: false,
}

const helpers = {
  parseCreationOptionsFromJSON: () => ({}),
  parseRequestOptionsFromJSON: () => ({}),
}

afterEach(() => {
  vi.unstubAllGlobals()
})

function render() {
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <SignIn />
    </QueryClientProvider>,
  )
}

describe('sign in', () => {
  it('sends the username with the password', async () => {
    const sent: { path: string; body: string }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: unknown, init?: { body?: unknown }) => {
        sent.push({ path: String(path), body: String(init?.body) })
        return { ok: true, status: 200, json: async () => signedIn }
      }),
    )

    await signIn('Dana', 'correct horse')

    expect(sent).toEqual([{ path: '/api/auth/sign-in', body: '{"username":"Dana","password":"correct horse"}' }])
  })

  it('sends the username without the space a phone keyboard adds after it', async () => {
    const sent: { path: string; body: string }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: unknown, init?: { body?: unknown }) => {
        sent.push({ path: String(path), body: String(init?.body) })
        return { ok: true, status: 200, json: async () => signedIn }
      }),
    )

    // With and without the code step: the name goes trimmed either way.
    await signIn('Dana ', 'correct horse')
    await signIn(' Dana\t', 'correct horse', '123456')

    expect(sent).toEqual([
      { path: '/api/auth/sign-in', body: '{"username":"Dana","password":"correct horse"}' },
      {
        path: '/api/auth/sign-in',
        body: '{"username":"Dana","password":"correct horse","code":"123456"}',
      },
    ])
  })

  it('the form asks a username above the password and needs both before the button works', () => {
    const html = render()
    expect(html).toContain('Username')
    // The server renderer of React 19 keeps the prop's case, so these match what it writes.
    expect(html).toContain('autoComplete="username"')
    expect(html).toContain('autoCapitalize="none"')
    expect(html).toContain('spellCheck="false"')
    expect(html).toContain('autoComplete="current-password"')
    expect(html).toMatch(/<button[^>]*disabled/)
  })
})

describe('the two factor code step', () => {
  it('sends the code with the username and password kept for it', async () => {
    const sent: { path: string; body: string }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (path: unknown, init?: { body?: unknown }) => {
        sent.push({ path: String(path), body: String(init?.body) })
        return { ok: true, status: 200, json: async () => ({ ...signedIn, signed_in: false, needs_code: true }) }
      }),
    )

    // The first answer says a code is wanted; the second sends it with the username and password
    // the form kept for this one resend.
    await signIn('Dana', 'correct horse')
    await signIn('Dana', 'correct horse', '123456')

    expect(sent).toEqual([
      { path: '/api/auth/sign-in', body: '{"username":"Dana","password":"correct horse"}' },
      {
        path: '/api/auth/sign-in',
        body: '{"username":"Dana","password":"correct horse","code":"123456"}',
      },
    ])
  })

  it('asks for the 6 digit code and gives a way back to the first step', () => {
    const html = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <CodeStep code="123456" onCode={() => {}} error={null} pending={false} onBack={() => {}} />
      </QueryClientProvider>,
    )
    expect(html).toContain('Enter your code')
    // The label points at the OTP control's hidden input, the way it points at a plain Input.
    expect(html).toContain('for="code"')
    expect(html).toContain('id="code"')
    expect(html).toContain('inputMode="numeric"')
    expect(html).toContain('autoComplete="one-time-code"')
    // The component carries the pattern the behavior tests in lib/code.test.ts exercise.
    expect(html).toContain(`pattern="${codePattern}"`)
    expect(html.match(/data-slot="input-otp-slot"/g)).toHaveLength(6)
    expect(html).toContain('Back')
  })
})

describe('the passkey button', () => {
  it('is absent when the browser is not a secure context', () => {
    vi.stubGlobal('window', { isSecureContext: false })
    vi.stubGlobal('PublicKeyCredential', helpers)
    expect(render()).not.toContain('Sign in with a passkey')
  })

  it('is there when the browser can hold a passkey', () => {
    vi.stubGlobal('window', { isSecureContext: true })
    vi.stubGlobal('PublicKeyCredential', helpers)
    expect(render()).toContain('Sign in with a passkey')
  })
})

describe('the first password screen', () => {
  function renderSet() {
    return renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <SetPassword />
      </QueryClientProvider>,
    )
  }
  /** The screen as the app shows it to a signed in user whose ME the server has answered. */
  function renderSetWith(me: Partial<Me>) {
    const client = new QueryClient()
    client.setQueryData(ME, {
      signed_in: true,
      needs_code: false,
      must_change_password: true,
      username: 'admin',
      is_admin: true,
      must_choose_name: false,
      look: null,
      ...me,
    })
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <SetPassword />
      </QueryClientProvider>,
    )
  }
  it('keeps both fields and lets the server judge the password', () => {
    const html = renderSet()
    expect(html).toContain('Input your password')
    expect(html).toContain('Once more')
    // The old client-side 8-character rule is gone: the server is the only judge.
    expect(html).not.toContain('At least 8 characters')
    expect(html).toContain('Strength not checked yet')
    expect(html).toMatch(/<button[^>]*disabled/)
  })
  it('asks the name beside the password while claiming, prefilled with the current one', () => {
    const html = renderSetWith({ must_choose_name: true })
    expect(html).toContain('Username')
    expect(html).toContain('value="admin"')
    expect(html).toContain('Input your password')
  })
  it('is the password alone once the name is confirmed', () => {
    const html = renderSetWith({})
    expect(html).not.toContain('Username')
    expect(html).toContain('Input your password')
    // Out of sight, the name is still there for a password manager to save the password under.
    expect(html).toMatch(/<input[^>]*autoComplete="username"[^>]*value="admin"/)
  })
})

describe('the name question', () => {
  function renderChoose(username: string) {
    const client = new QueryClient()
    client.setQueryData(ME, {
      signed_in: true,
      needs_code: false,
      must_change_password: false,
      username,
      is_admin: true,
      must_choose_name: true,
      look: null,
    })
    return renderToStaticMarkup(
      <QueryClientProvider client={client}>
        <ChooseName />
      </QueryClientProvider>,
    )
  }
  it('offers the current name to keep and lets another be typed', () => {
    const html = renderChoose('admin')
    expect(html).toContain('Keep this name or pick another')
    expect(html).toContain('value="admin"')
    expect(html).toContain('Keep admin')
    expect(html).not.toContain('Use this name')
  })
})

describe('setting two factor up', () => {
  it('shows the key to type for whoever cannot scan the QR code', () => {
    const html = renderToStaticMarkup(
      <TotpSetup
        setup={{ secret: 'JBSWY3DPEHPK3PXP', uri: '', qr_svg: '<svg/>' }}
        code=""
        onCode={() => {}}
        error={null}
      />,
    )
    expect(html).toContain('Cannot scan?')
    expect(html).toContain('JBSW Y3DP EHPK 3PXP')
    expect(html).toContain('Copy')
    expect(html).toContain('for="totp-code"')
  })
})
