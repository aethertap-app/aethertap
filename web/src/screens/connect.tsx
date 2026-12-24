import { useMutation } from '@tanstack/react-query'
import { useState } from 'react'

import { FAN_CONTENT, MotionMark, Wordmark } from '@/components/aethertap'
import { AppNotice } from '@/components/app-parts'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { change, inApp, useApp } from '@/lib/app'

/** The Android app's first screen: which server it belongs to. The sign in follows. */
export function Connect() {
  const [address, setAddress] = useState('')
  const connect = useMutation({
    mutationFn: (server: string) => change('connect', { address: server }),
  })
  return (
    <main className="isolate flex min-h-svh flex-col items-center justify-between gap-6 bg-ground px-5 pt-[calc(3.5rem+var(--edge-top))] pb-[calc(1.5rem+var(--edge-bottom))] md:justify-center md:gap-16">
      <div className="flex w-full flex-col gap-8 md:max-w-100">
        <div className="flex flex-col items-center gap-5">
          <MotionMark motion="reveal" className="block size-20" />
          <h1 className="text-3xl">
            <Wordmark className="reveal-word inline-block" />
          </h1>
        </div>
        <form
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault()
            if (address.trim() && !connect.isPending) connect.mutate(address.trim())
          }}
        >
          <Field className="gap-2">
            <FieldLabel htmlFor="address" className="text-xs text-ink-dim">
              Server address
            </FieldLabel>
            <Input
              id="address"
              className="h-12 text-base"
              inputMode="url"
              enterKeyHint="go"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              aria-invalid={connect.isError || undefined}
              value={address}
              onChange={(e) => {
                setAddress(e.target.value)
                connect.reset()
              }}
            />
          </Field>
          {connect.error ? (
            <div role="alert">
              <AppNotice>{connect.error.message}</AppNotice>
            </div>
          ) : null}
          <Button
            type="submit"
            className="h-12 w-full text-base"
            disabled={address.trim() === ''}
            busy={connect.isPending}
            failed={connect.isError}
            busyLabel="Connecting"
          >
            Connect
          </Button>
        </form>
      </div>
      <p className="max-w-100 text-center text-2xs text-ink-faint">{FAN_CONTENT}</p>
    </main>
  )
}

/** In the Android app, the first screen until it has a server; everything else after. */
export function NeedsServer({ children }: { children: React.ReactNode }) {
  const { server } = useApp()
  return inApp && server === null ? <Connect /> : children
}
