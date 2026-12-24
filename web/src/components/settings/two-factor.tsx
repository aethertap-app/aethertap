import { useMutation } from '@tanstack/react-query'
import { Copy, ShieldCheck } from 'lucide-react'
import { useRef, useState } from 'react'

import { CodeField } from '@/components/code-field'
import { Notice } from '@/components/layout'
import { AskPassword } from '@/components/settings/ask-password'
import { Row, State } from '@/components/settings/parts'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { FieldLabel } from '@/components/ui/field'
import { METHODS, api, errorText, queryClient, useMethods, type TotpStart } from '@/lib/api'
import { useCloseWhenDone } from '@/lib/done'
import { useSettings } from '@/lib/settings'
import { copyText } from '@/lib/share'

/** What turning two factor on shows: the QR, the secret to type by hand, and the place for the code
 * that proves the app has it. Settings shows it in a window, the first sign in on a server that
 * requires two factor as a screen. */
export function TotpSetup({
  setup,
  code,
  onCode,
  error,
}: {
  setup: TotpStart
  code: string
  onCode: (code: string) => void
  error: unknown
}) {
  const key = useRef<HTMLParagraphElement>(null)
  const [copying, setCopying] = useState(false)
  const [copyFailed, setCopyFailed] = useState(false)
  const copy = async () => {
    setCopying(true)
    const ok = await copyText(setup.secret)
    setCopyFailed(!ok)
    setCopying(false)
    // Plain HTTP leaves the clipboard out: select the key so it can be copied by hand.
    if (!ok && key.current) window.getSelection()?.selectAllChildren(key.current)
  }
  return (
    <div className="space-y-5">
      {/* The server's SVG goes in as base64, never as HTML. It is ASCII, so btoa is enough. */}
      {/* The QR stays at most 60 % of a phone's width; h-auto keeps the square from the SVG. */}
      <img
        src={`data:image/svg+xml;base64,${btoa(setup.qr_svg)}`}
        alt="QR code for your authenticator app"
        className="mx-auto size-60 rounded-md bg-white p-2 max-md:h-auto max-md:max-w-[60vw]"
      />
      <div className="space-y-2">
        <p className="text-center text-sm text-ink-dim">Cannot scan? Type this key into your app</p>
        <div className="flex items-center gap-3 rounded-md border border-line bg-raised p-2 pl-3.5">
          <p ref={key} className="min-w-0 grow font-mono text-sm break-words select-all">
            {setup.secret.replace(/(.{4})(?=.)/g, '$1 ')}
          </p>
          <Button
            type="button"
            variant="outline"
            busy={copying}
            failed={copyFailed}
            doneLabel="Copied"
            onClick={() => void copy()}
          >
            <Copy />
            Copy
          </Button>
        </div>
        {copyFailed ? <p className="text-center text-xs text-ink-dim">Copy the selected key yourself</p> : null}
      </div>
      <div className="space-y-2">
        <FieldLabel htmlFor="totp-code" className="w-full justify-center text-sm font-normal text-ink-dim">
          Code from the app
        </FieldLabel>
        <CodeField id="totp-code" value={code} onChange={onCode} />
      </div>
      {error ? <Notice tone="bad">{errorText(error)}</Notice> : null}
    </div>
  )
}

/** Two factor with an authenticator app: 6 digit codes. Turning it on offers a pending secret, and
 * a code from it proves the app really has it before anything changes. */
export function TwoFactor() {
  const methods = useMethods()
  const required = useSettings().data?.values.require_totp ?? false
  /** Which password dialog is open, if any. */
  const [asking, setAsking] = useState<'on' | 'off' | null>(null)
  const [setup, setSetup] = useState<TotpStart | null>(null)
  const [code, setCode] = useState('')
  const refresh = () => void queryClient.invalidateQueries({ queryKey: METHODS })
  const start = useMutation({
    mutationFn: (password: string) => api<TotpStart>('/api/auth/totp/start', { method: 'POST', body: { password } }),
    onSuccess: (offered) => {
      setAsking(null)
      setCode('')
      setSetup(offered)
    },
  })
  const confirm = useMutation({
    mutationFn: () => api<void>('/api/auth/totp/confirm', { method: 'POST', body: { code } }),
    onSuccess: refresh,
  })
  const turnOff = useMutation({
    mutationFn: (password: string) => api<void>('/api/auth/totp/disable', { method: 'POST', body: { password } }),
    onSuccess: refresh,
  })
  const on = methods.data?.totp ?? false
  /** Closing a dialog also forgets what it said, so the next one starts clean. */
  const dismissAsk = () => {
    setAsking(null)
    start.reset()
    turnOff.reset()
  }
  const closeSetup = () => {
    setSetup(null)
    setCode('')
    confirm.reset()
  }
  useCloseWhenDone(confirm.isSuccess, closeSetup)
  return (
    <Row title="Two factor" help="Signing in with a password also asks for a code from your authenticator app.">
      <div className="flex min-h-8 items-center justify-between gap-4">
        <State on={on}>{on ? 'On' : 'Off'}</State>
        {on && required ? (
          <span className="text-xs text-ink-faint">Required on this server</span>
        ) : (
          <Button
            size="sm"
            variant="outline"
            disabled={!methods.data || start.isPending || turnOff.isPending}
            onClick={() => setAsking(on ? 'off' : 'on')}
          >
            {on ? 'Turn off' : 'Turn on'}
          </Button>
        )}
      </div>
      {methods.isError ? <Notice tone="bad">{errorText(methods.error)}</Notice> : null}
      {asking ? (
        <AskPassword
          title={asking === 'off' ? 'Turn off two factor' : 'Turn on two factor'}
          action={asking === 'off' ? 'Turn off' : 'Continue'}
          askName={false}
          pending={asking === 'off' ? turnOff.isPending : start.isPending}
          done={asking === 'off' && turnOff.isSuccess}
          doneLabel={asking === 'off' ? 'Turned off' : undefined}
          error={asking === 'off' ? turnOff.error : start.error}
          onDismiss={dismissAsk}
          onConfirm={(password) => (asking === 'off' ? turnOff.mutate(password) : start.mutate(password))}
        />
      ) : null}
      {setup ? (
        <Dialog open onOpenChange={(open) => !open && closeSetup()}>
          <DialogContent
            icon={ShieldCheck}
            title="Two factor"
            description="Scan the QR code with your authenticator app, then type the code it shows."
          >
            <TotpSetup setup={setup} code={code} onCode={setCode} error={confirm.error} />
            <DialogFooter>
              <Button type="button" variant="outline" onClick={closeSetup}>
                Cancel
              </Button>
              <Button
                type="button"
                disabled={code.length !== 6}
                busy={confirm.isPending}
                failed={confirm.isError}
                busyLabel="Confirming"
                doneLabel="Turned on"
                onClick={() => confirm.mutate()}
              >
                Confirm
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      ) : null}
    </Row>
  )
}
