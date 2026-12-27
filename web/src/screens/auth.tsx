import { useMutation } from '@tanstack/react-query'
import { Fingerprint, KeyRound, LogIn, ShieldCheck } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'

import { FAN_CONTENT, MotionMark, Wordmark } from '@/components/aethertap'
import { LeaveAsk } from '@/components/app-parts'
import { CodeField } from '@/components/code-field'
import { Notice } from '@/components/layout'
import { PasswordOwner, StrengthBar } from '@/components/password-strength'
import { TotpSetup } from '@/components/settings/two-factor'
import { Button } from '@/components/ui/button'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ME, api, errorText, queryClient, signIn, signedOut, useMe, type Me, type TotpStart } from '@/lib/api'
import { change, useApp, useLeaveAsk } from '@/lib/app'
import { openOnHome } from '@/lib/nav'
import { passkeyCancelled, passkeysOffered, signInWithPasskey } from '@/lib/passkeys'
import { usePasswordStrength } from '@/lib/strength'

function Screen({ children }: { children: React.ReactNode }) {
  return (
    // On a phone the content starts at the top and the page scrolls, so the keyboard never
    // buries the submit button, and the padding keeps it clear of the notch and the home bar.
    <main className="isolate flex min-h-svh items-center justify-center bg-ground px-4 max-md:items-start max-md:pt-[calc(1rem+var(--edge-top))] max-md:pb-[calc(1rem+var(--edge-bottom))]">
      <div className="w-full max-w-sm space-y-6">
        {children}
        <p className="text-center text-2xs text-ink-faint">{FAN_CONTENT}</p>
      </div>
    </main>
  )
}

/** The mark on a first sign in, playing Reveal once. */
function Floating() {
  return <MotionMark motion="reveal" className="mx-auto block size-24" />
}

function setMe(me: Me) {
  queryClient.setQueryData(ME, me)
}

/** The second step of signing in: the password was right and two factor wants the code. The
 * username and password stay in SignIn's memory, for this one resend. */
export function CodeStep({
  code,
  onCode,
  error,
  pending,
  onBack,
}: {
  code: string
  onCode: (code: string) => void
  error: Error | null
  pending: boolean
  onBack: () => void
}) {
  return (
    <>
      <div className="space-y-6">
        <div className="space-y-1 text-center">
          <h2 className="text-xl font-semibold tracking-tight text-ink">
            <label htmlFor="code">Enter your code</label>
          </h2>
        </div>
        <CodeField id="code" autoFocus value={code} onChange={onCode} />
      </div>
      {error ? <Notice tone="bad">{errorText(error)}</Notice> : null}
      <div className="flex flex-col gap-2">
        <Button
          type="submit"
          className="h-12 w-full text-base"
          disabled={code.length !== 6}
          busy={pending}
          busyLabel="Signing in"
        >
          <LogIn />
          Sign in
        </Button>
        <Button type="button" variant="link" className="h-11 self-center text-base" onClick={onBack}>
          Back
        </Button>
      </div>
    </>
  )
}

export function SignIn() {
  // Only the Android app has a server to change; a browser is at its address already.
  const { server } = useApp()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [code, setCode] = useState('')
  /** True once the answer said a two factor code is wanted; Back clears the password with it. */
  const [codeStep, setCodeStep] = useState(false)
  const ask = useLeaveAsk(() => void change('disconnect'))
  const sign = useMutation({
    mutationFn: () => (codeStep ? signIn(username, password, code) : signIn(username, password)),
    onSuccess: (me) => {
      if (me.needs_code) setCodeStep(true)
      else setMe(me)
    },
  })
  const passkey = useMutation({
    mutationFn: signInWithPasskey,
    onSuccess: setMe,
  })
  const back = () => {
    setCodeStep(false)
    setPassword('')
    setCode('')
    sign.reset()
  }
  return (
    <Screen>
      {/* The sign-in plays Reveal once, when the page opens: the screen stays mounted through a
          wrong password or the code step, so it does not play again. */}
      <MotionMark motion="reveal" className="mx-auto block size-20" />
      <h1 className="text-center text-3xl">
        <Wordmark className="reveal-word inline-block" />
      </h1>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          sign.mutate()
        }}
      >
        <FieldGroup>
          {codeStep ? (
            <CodeStep code={code} onCode={setCode} error={sign.error} pending={sign.isPending} onBack={back} />
          ) : (
            <>
              <Field>
                <FieldLabel htmlFor="username" className="text-xs text-ink-dim">
                  Username
                </FieldLabel>
                <Input
                  id="username"
                  className="max-md:text-base"
                  autoComplete="username"
                  autoCapitalize="none"
                  spellCheck={false}
                  autoFocus
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel htmlFor="password" className="text-xs text-ink-dim">
                  Password
                </FieldLabel>
                <Input
                  id="password"
                  className="max-md:text-base"
                  type="password"
                  autoComplete="current-password"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
              </Field>
              {sign.isError ? <Notice tone="bad">{errorText(sign.error)}</Notice> : null}
              <Button
                type="submit"
                className="max-md:w-full"
                disabled={!username || !password}
                busy={sign.isPending}
                busyLabel="Signing in"
              >
                <LogIn />
                Sign in
              </Button>
            </>
          )}
        </FieldGroup>
      </form>
      {/* The password is already given on the code step: only the code is left to ask. */}
      {passkeysOffered() && !codeStep ? (
        <div className="space-y-2">
          <Button
            type="button"
            variant="secondary"
            className="w-full"
            busy={passkey.isPending}
            busyLabel="Waiting for the passkey"
            onClick={() => passkey.mutate()}
          >
            <Fingerprint />
            Sign in with a passkey
          </Button>
          {/* The user closing the browser's prompt is not a failure, so it shows nothing. */}
          {passkey.isError && !passkeyCancelled(passkey.error) ? (
            <Notice tone="bad">{errorText(passkey.error)}</Notice>
          ) : null}
        </div>
      ) : null}
      {server ? (
        <Button type="button" variant="link" className="mx-auto flex h-11 max-w-full gap-0 text-base" onClick={ask.ask}>
          <span className="truncate">{server.replace(/^https?:\/\//, '')}</span>, change
        </Button>
      ) : null}
      <LeaveAsk ask={ask} title="Change the server" action="Change server" />
    </Screen>
  )
}

/** Shown while the one-time password is in use: nothing else opens until a real one is set.
 * Claiming a new instance also names the admin, and the password is judged against that name. */
export function SetPassword() {
  const me = useMe()
  // The name question is the first account's alone, and only until it is answered; then the
  // screen is the password alone and the name stays the one the account has.
  const naming = me.data?.must_choose_name ?? false
  const [username, setUsername] = useState(me.data?.username ?? '')
  const [password, setPassword] = useState('')
  const [repeat, setRepeat] = useState('')
  const set = useMutation({
    mutationFn: () =>
      api<Me>('/api/auth/password', {
        method: 'POST',
        body: naming ? { new: password, username: username.trim() } : { new: password },
      }),
    onSuccess: (me) => {
      openOnHome()
      setMe(me)
    },
  })
  const { strength, ok } = usePasswordStrength(password, naming ? username.trim() : undefined)
  const differs = repeat.length > 0 && repeat !== password
  return (
    <Screen>
      <Floating />
      <h1 className="text-center text-xl font-semibold tracking-tight text-ink">Welcome to Aethertap!</h1>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          set.mutate()
        }}
      >
        <FieldGroup>
          {naming ? (
            <Field>
              <FieldLabel htmlFor="username" className="text-xs text-ink-dim">
                Username
              </FieldLabel>
              {/* 16 px text: a phone zooms the page in when a focused field's text is smaller. */}
              <Input
                id="username"
                className="max-md:text-base"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                autoFocus
                value={username}
                onChange={(e) => setUsername(e.target.value)}
              />
            </Field>
          ) : (
            <PasswordOwner username={me.data?.username} />
          )}
          <Field>
            <FieldLabel htmlFor="new" className="text-xs text-ink-dim">
              Input your password
            </FieldLabel>
            <Input
              id="new"
              className="max-md:text-base"
              type="password"
              autoComplete="new-password"
              autoFocus={!naming}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              aria-invalid={strength !== null && strength.problems.length > 0}
            />
            <StrengthBar strength={strength} />
          </Field>
          <Field>
            <FieldLabel htmlFor="repeat" className="text-xs text-ink-dim">
              Once more
            </FieldLabel>
            <Input
              id="repeat"
              className="max-md:text-base"
              type="password"
              autoComplete="new-password"
              value={repeat}
              onChange={(e) => setRepeat(e.target.value)}
              aria-invalid={differs}
            />
          </Field>
          {differs ? <p className="text-xs text-bad">The passwords do not match</p> : null}
          {set.isError ? <Notice tone="bad">{errorText(set.error)}</Notice> : null}
          <Button
            type="submit"
            className="max-md:w-full"
            disabled={!ok || repeat !== password || (naming && !username.trim())}
            busy={set.isPending}
            busyLabel="Saving"
          >
            <KeyRound />
            Set password
          </Button>
        </FieldGroup>
      </form>
    </Screen>
  )
}

/** Shown after signing in on a server that requires two factor, to a user without it: nothing else
 * opens until it is set up. */
export function SetUpTwoFactor() {
  const [code, setCode] = useState('')
  // A mutation, so a reload of the window's focus never swaps the secret under a scanned QR.
  const { mutate: begin, ...start } = useMutation({
    mutationFn: () => api<TotpStart>('/api/auth/totp/start', { method: 'POST', body: {} }),
  })
  useEffect(() => begin(), [begin])
  const confirm = useMutation({
    mutationFn: () => api<void>('/api/auth/totp/confirm', { method: 'POST', body: { code } }),
    onSuccess: () => {
      openOnHome()
      return queryClient.invalidateQueries({ queryKey: ME })
    },
  })
  const leave = useMutation({
    mutationFn: () => api<Me>('/api/auth/sign-out', { method: 'POST' }),
    onSuccess: signedOut,
    onError: (error) => toast.error(errorText(error)),
  })
  const ask = useLeaveAsk(() => leave.mutate())
  return (
    <Screen>
      <Floating />
      <div className="space-y-2 text-center">
        <h1 className="text-xl font-semibold tracking-tight text-ink">Set up two factor</h1>
        <p className="text-base text-ink-dim">This Aethertap server enforces 2FA for all users.</p>
      </div>
      {start.isError ? <Notice tone="bad">{errorText(start.error)}</Notice> : null}
      <form
        className="space-y-5"
        onSubmit={(e) => {
          e.preventDefault()
          confirm.mutate()
        }}
      >
        {start.data ? <TotpSetup setup={start.data} code={code} onCode={setCode} error={confirm.error} /> : null}
        <div className="flex flex-col gap-2">
          <Button
            type="submit"
            className="h-12 w-full text-base"
            disabled={!start.data || code.length !== 6}
            busy={confirm.isPending}
            busyLabel="Confirming"
          >
            <ShieldCheck />
            Turn on
          </Button>
          <Button type="button" variant="link" className="h-11 self-center text-base" onClick={ask.ask}>
            Sign out
          </Button>
        </div>
      </form>
      <LeaveAsk ask={ask} />
    </Screen>
  )
}

/** Shown once to the first account of an instance claimed before names were chosen: keep this
 * name or pick another. Answering it ends the question for good. */
export function ChooseName() {
  const me = useMe()
  const current = me.data?.username ?? ''
  const [username, setUsername] = useState(current)
  const choose = useMutation({
    mutationFn: () => api<Me>('/api/auth/name', { method: 'POST', body: { username: username.trim() } }),
    onSuccess: setMe,
  })
  const kept = username.trim() === current
  return (
    <Screen>
      <Floating />
      <h1 className="text-center text-xl font-semibold tracking-tight text-ink">Your name in Aethertap</h1>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          choose.mutate()
        }}
      >
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="name" className="text-xs text-ink-dim">
              Keep this name or pick another
            </FieldLabel>
            {/* 16 px text: a phone zooms the page in when a focused field's text is smaller. */}
            <Input
              id="name"
              className="max-md:text-base"
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
              value={username}
              onChange={(e) => setUsername(e.target.value)}
            />
          </Field>
          {choose.isError ? <Notice tone="bad">{errorText(choose.error)}</Notice> : null}
          <Button
            type="submit"
            className="max-md:w-full"
            disabled={!username.trim()}
            busy={choose.isPending}
            busyLabel="Saving"
          >
            <KeyRound />
            {kept ? `Keep ${current}` : 'Use this name'}
          </Button>
        </FieldGroup>
      </form>
    </Screen>
  )
}
