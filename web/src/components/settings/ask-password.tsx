import { KeyRound } from 'lucide-react'
import { useState } from 'react'

import { Notice } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { errorText } from '@/lib/api'
import { useCloseWhenDone } from '@/lib/done'

/** A dialog that asks for the password again before the action goes ahead: anything that changes
 * how the app is entered asks for it. Mount it only while it is open, so what was
 * typed in it is gone once it closes. */
export function AskPassword({
  title,
  action,
  askName,
  onConfirm,
  onDismiss,
  pending,
  done = false,
  doneLabel,
  error,
}: {
  title: string
  action: string
  /** Also asks for a name: a new passkey needs one to tell it from the others. */
  askName: boolean
  onConfirm: (password: string, name: string) => void
  onDismiss: () => void
  pending: boolean
  /** The action went through: the button says `doneLabel`, then the dialog dismisses itself. */
  done?: boolean
  doneLabel?: string
  error: unknown
}) {
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  /** The one rule for going ahead: a password, and a name when the action asks for one. */
  const ready = password !== '' && (!askName || name.trim() !== '')
  useCloseWhenDone(done, onDismiss)
  return (
    <Dialog open onOpenChange={(open) => !open && onDismiss()}>
      <DialogContent icon={KeyRound} title={title} description="Your password again, to confirm it is you.">
        <form
          className="space-y-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (ready && !done) onConfirm(password, name.trim())
          }}
        >
          <FieldGroup>
            {askName ? (
              <Field>
                <FieldLabel htmlFor="passkey-name" className="text-xs text-ink-dim">
                  Name
                </FieldLabel>
                <Input
                  id="passkey-name"
                  className="max-md:text-base"
                  autoComplete="off"
                  placeholder="This laptop"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </Field>
            ) : null}
            <Field>
              <FieldLabel htmlFor="ask-password" className="text-xs text-ink-dim">
                Password
              </FieldLabel>
              <Input
                id="ask-password"
                className="max-md:text-base"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />
            </Field>
            {error ? <Notice tone="bad">{errorText(error)}</Notice> : null}
          </FieldGroup>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onDismiss}>
              Cancel
            </Button>
            <Button
              type="submit"
              disabled={!password || (askName && !name.trim())}
              busy={pending}
              failed={Boolean(error)}
              doneLabel={doneLabel}
            >
              {action}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
