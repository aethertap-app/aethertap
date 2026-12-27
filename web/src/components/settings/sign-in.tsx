import { useMutation } from '@tanstack/react-query'
import { KeyRound, LogOut, ShieldCheck } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { Box, Notice } from '@/components/layout'
import { PasswordOwner, StrengthBar } from '@/components/password-strength'
import { Foot, Row } from '@/components/settings/parts'
import { TwoFactor } from '@/components/settings/two-factor'
import { Button } from '@/components/ui/button'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { DEVICES, ME, api, errorText, queryClient, signedOut, useMe, type Me } from '@/lib/api'
import { usePasswordStrength } from '@/lib/strength'

/** The signed in user's password. */
export function Password() {
  const me = useMe()
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const { strength, ok } = usePasswordStrength(next)
  const change = useMutation({
    mutationFn: () => api<Me>('/api/auth/password', { method: 'POST', body: { current, new: next } }),
    onSuccess: (me) => {
      queryClient.setQueryData(ME, me)
      // The change signed every other device out: the list must not still show them.
      void queryClient.invalidateQueries({ queryKey: DEVICES })
      setCurrent('')
      setNext('')
    },
  })
  return (
    <Box
      title="Password"
      icon={KeyRound}
      aside={
        me.data?.username ? (
          <span className="text-xs text-ink-faint">
            Signed in as <span className="font-medium text-ink">{me.data.username}</span>
          </span>
        ) : null
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault()
          change.mutate()
        }}
      >
        <Row title="Change it" help="At least 12 characters, including a symbol such as ! or ?">
          <FieldGroup className="max-w-md">
            <PasswordOwner username={me.data?.username} />
            <Field>
              <FieldLabel htmlFor="current" className="text-xs text-ink-dim">
                Current password
              </FieldLabel>
              {/* 16 px text: a phone zooms the page in when a focused field's text is smaller. */}
              <Input
                id="current"
                className="max-md:text-base"
                type="password"
                autoComplete="current-password"
                value={current}
                onChange={(e) => setCurrent(e.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="next" className="text-xs text-ink-dim">
                New password
              </FieldLabel>
              <Input
                id="next"
                className="max-md:text-base"
                type="password"
                autoComplete="new-password"
                value={next}
                onChange={(e) => setNext(e.target.value)}
                aria-invalid={strength !== null && strength.problems.length > 0}
              />
              <StrengthBar strength={strength} />
            </Field>
            {change.isError ? <Notice tone="bad">{errorText(change.error)}</Notice> : null}
          </FieldGroup>
        </Row>
        <Foot note="Logs you out from all other devices">
          <Button
            type="submit"
            disabled={!current || !ok}
            busy={change.isPending}
            failed={change.isError}
            busyLabel="Changing"
            doneLabel="Changed"
          >
            <KeyRound />
            Change password
          </Button>
        </Foot>
      </form>
    </Box>
  )
}

/** What guards the account besides the password, and the way to end every session at once. */
export function Protection() {
  const everywhere = useMutation({
    mutationFn: () => api<Me>('/api/auth/sign-out-everywhere', { method: 'POST' }),
    onSuccess: signedOut,
    onError: (error) => toast.error(errorText(error)),
  })
  return (
    <Box title="Protection" icon={ShieldCheck}>
      <div className="divide-y divide-line">
        <TwoFactor />
        <Row title="Sessions" help="Every browser and phone signed in as you, this one too.">
          <div className="flex lg:justify-end">
            <Button size="sm" variant="outline" onClick={() => everywhere.mutate()} disabled={everywhere.isPending}>
              <LogOut />
              Sign out everywhere
            </Button>
          </div>
        </Row>
      </div>
    </Box>
  )
}
