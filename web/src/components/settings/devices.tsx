import { useMutation } from '@tanstack/react-query'
import { Fingerprint, Plus, Smartphone } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { Box, Notice, PanelBody } from '@/components/layout'
import { AskPassword } from '@/components/settings/ask-password'
import { Things } from '@/components/settings/parts'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  DEVICES,
  METHODS,
  api,
  errorText,
  queryClient,
  useDevices,
  useMethods,
  type Device,
  type Passkey,
} from '@/lib/api'
import { isoDate } from '@/lib/dates'
import { addPasskey, passkeyCancelled } from '@/lib/passkeys'

/** The signed in user's own passkeys. Shown only where the browser can hold one. */
export function Passkeys() {
  const methods = useMethods()
  const [adding, setAdding] = useState(false)
  const [removing, setRemoving] = useState<Passkey | null>(null)
  const refresh = () => void queryClient.invalidateQueries({ queryKey: METHODS })
  const add = useMutation({
    mutationFn: ({ name, password }: { name: string; password: string }) => addPasskey(name, password),
    onSuccess: refresh,
  })
  const remove = useMutation({
    mutationFn: ({ id, password }: { id: number; password: string }) =>
      api<void>(`/api/auth/passkeys/${id}`, { method: 'DELETE', body: { password } }),
    onSuccess: () => {
      setRemoving(null)
      refresh()
      toast.success('Passkey removed')
    },
  })
  const list = methods.data?.passkeys ?? []
  /** Closing the browser's prompt is not a failure, so it shows nothing. */
  const addError = add.isError && !passkeyCancelled(add.error) ? add.error : null
  /** Closing a dialog also forgets what it said, so the next one starts clean. */
  const dismissAdd = () => {
    setAdding(false)
    add.reset()
  }
  const dismissRemove = () => {
    setRemoving(null)
    remove.reset()
  }
  return (
    <Box
      title="Passkeys"
      icon={Fingerprint}
      count={list.length}
      aside={
        <Button size="sm" variant="outline" disabled={add.isPending} onClick={() => setAdding(true)}>
          <Plus />
          Add passkey
        </Button>
      }
    >
      {methods.isError ? (
        <PanelBody>
          <Notice tone="bad">{errorText(methods.error)}</Notice>
        </PanelBody>
      ) : list.length === 0 ? (
        <p className="px-4 py-5 text-sm text-ink-dim md:px-6">
          No passkeys yet. With one you sign in by fingerprint, face or PIN instead of your password.
        </p>
      ) : (
        <Things
          columns={['Added', 'Last used']}
          rows={list.map((passkey) => ({
            id: passkey.id,
            name: passkey.name,
            dates: [
              isoDate(passkey.created_at),
              passkey.last_used_at === null ? 'Never' : isoDate(passkey.last_used_at),
            ],
          }))}
          onRemove={(id) => setRemoving(list.find((passkey) => passkey.id === id) ?? null)}
        />
      )}
      {adding ? (
        <AskPassword
          title="Add passkey"
          action="Add passkey"
          askName
          pending={add.isPending}
          done={add.isSuccess}
          // Only a passkey that was made says so: closing the browser's prompt is no success.
          doneLabel={add.isSuccess ? 'Added' : undefined}
          error={addError}
          onDismiss={dismissAdd}
          onConfirm={(password, name) => add.mutate({ name, password })}
        />
      ) : null}
      {removing ? (
        <AskPassword
          title={`Remove ${removing.name}?`}
          action="Remove"
          askName={false}
          pending={remove.isPending}
          error={remove.error}
          onDismiss={dismissRemove}
          onConfirm={(password) => remove.mutate({ id: removing.id, password })}
        />
      ) : null}
    </Box>
  )
}

/** The signed in user's phones and tablets. Each is a session under the name the Android app signed
 * in with, and removing one ends it at once. */
export function Devices() {
  const devices = useDevices()
  const list = devices.data ?? []
  const [removing, setRemoving] = useState<Device | null>(null)
  const remove = useMutation({
    mutationFn: (id: number) => api<void>(`/api/devices/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setRemoving(null)
      void queryClient.invalidateQueries({ queryKey: DEVICES })
      toast.success('Device removed')
    },
    onError: (error) => toast.error(errorText(error)),
  })
  const dismissRemove = () => {
    setRemoving(null)
    remove.reset()
  }
  return (
    <Box title="Phones and tablets" icon={Smartphone} count={list.length}>
      {devices.isError ? (
        <PanelBody>
          <Notice tone="bad">{errorText(devices.error)}</Notice>
        </PanelBody>
      ) : null}
      {list.length === 0 ? (
        <p className="px-4 py-5 text-sm text-ink-dim md:px-6">No device connected</p>
      ) : (
        <Things
          columns={['Last used']}
          rows={list.map((device) => ({ id: device.id, name: device.name, dates: [isoDate(device.last_used_at)] }))}
          onRemove={(id) => setRemoving(list.find((device) => device.id === id) ?? null)}
        />
      )}
      {removing ? (
        <AlertDialog open onOpenChange={(open) => !open && dismissRemove()}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Remove {removing.name}?</AlertDialogTitle>
              <AlertDialogDescription>
                Its session ends at once; the phone would have to sign in again.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={() => remove.mutate(removing.id)}>
                Remove
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </Box>
  )
}
