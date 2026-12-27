import { useMutation } from '@tanstack/react-query'
import { ArchiveRestore, ArrowRight, FileLock, Layers, type LucideIcon } from 'lucide-react'
import { useRef, useState } from 'react'

import { Logo } from '@/components/aethertap'
import { Notice } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { Field, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { ME, errorText, queryClient } from '@/lib/api'
import { inApp } from '@/lib/app'
import { PASSPHRASE_FIELD, restoreBackup, sizeText } from '@/lib/backups'
import { useSaveSettings } from '@/lib/settings'
import { cn } from '@/lib/utils'

/** Setup, once, on a fresh install: restore a backup or start fresh. Everything else lives in Settings. */
export function Setup() {
  const save = useSaveSettings()
  const picker = useRef<HTMLInputElement>(null)
  const [file, setFile] = useState<File | null>(null)
  const [passphrase, setPassphrase] = useState('')
  const restore = useMutation({
    mutationFn: (chosen: File) => restoreBackup(chosen, passphrase),
    // Every session ended with the restore, this one too: back to the sign in, with nothing of the
    // replaced account left.
    onSuccess: async () => {
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== ME[0] })
      await queryClient.invalidateQueries({ queryKey: ME })
    },
  })
  const choose = () => picker.current?.click()

  const back = () => {
    setFile(null)
    setPassphrase('')
    restore.reset()
  }

  return (
    // On a phone the content starts at the top and the page scrolls, so the keyboard never
    // buries the buttons, and the padding keeps it clear of the notch and the home bar.
    <main className="flex min-h-svh items-center justify-center bg-ground px-6 py-10 max-md:items-start max-md:px-5 max-md:pt-[calc(2.5rem+var(--edge-top))] max-md:pb-[calc(2.5rem+var(--edge-bottom))]">
      <div className="slide-in w-full max-w-180 space-y-8 max-md:space-y-6">
        <header className="flex items-center gap-3.5">
          <Logo className="size-11 shrink-0" />
          <div className="space-y-0.5">
            <h1 className="text-2xl font-semibold tracking-tight text-ink max-md:text-xl">Welcome to Aethertap.</h1>
            <p className="text-ink-dim max-md:text-sm">How shall we begin?</p>
          </div>
        </header>
        <input
          ref={picker}
          type="file"
          accept=".backup"
          className="hidden"
          aria-label="Backup file"
          onChange={(e) => {
            const chosen = e.target.files?.[0]
            // Cleared, so choosing the same file again still counts as a choice.
            e.target.value = ''
            if (!chosen) return
            setFile(chosen)
            restore.reset()
          }}
        />
        {file ? (
          <form
            className="space-y-4 rounded-xl border border-line-strong bg-surface p-7 max-md:p-5"
            onSubmit={(e) => {
              e.preventDefault()
              if (passphrase) restore.mutate(file)
            }}
          >
            <h2 className="text-lg font-semibold text-ink">Restore a backup</h2>
            <div className="flex min-h-13 items-center gap-3 rounded-md border border-line-strong bg-surface py-1.5 pr-2 pl-3.5 text-sm">
              <FileLock aria-hidden className="size-4.5 shrink-0 text-accent" />
              <span className="min-w-0 grow break-words text-ink">{file.name}</span>
              <span className="shrink-0 text-ink-dim">{sizeText(file.size)}</span>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="pointer-coarse:min-h-11"
                disabled={restore.isPending}
                onClick={choose}
              >
                Change
              </Button>
            </div>
            <Field>
              <FieldLabel htmlFor="restore-passphrase" className="text-xs text-ink-dim">
                Passphrase
              </FieldLabel>
              <Input
                id="restore-passphrase"
                className="h-11 max-md:text-base"
                type="password"
                autoComplete={PASSPHRASE_FIELD}
                autoFocus
                value={passphrase}
                onChange={(e) => setPassphrase(e.target.value)}
              />
            </Field>
            {restore.isError ? <Notice tone="bad">{errorText(restore.error)}</Notice> : null}
            <p className="text-xs text-ink-dim">Hope you didn't lose this one.</p>
            <div className="flex gap-2 max-md:flex-col">
              <Button
                type="submit"
                className="min-h-11 max-md:w-full"
                disabled={!passphrase}
                busy={restore.isPending}
                failed={restore.isError}
                busyLabel="Restoring"
              >
                <ArchiveRestore />
                Restore
              </Button>
              <Button
                type="button"
                variant="outline"
                className="min-h-11 max-md:w-full"
                disabled={restore.isPending}
                onClick={back}
              >
                Back
              </Button>
            </div>
          </form>
        ) : (
          <div className={cn('grid gap-4', !inApp && 'md:grid-cols-2')}>
            <Way icon={Layers} title="Start fresh" text="An empty Aethertap." leads>
              <Button
                type="button"
                className="min-h-11 w-full"
                onClick={() => save.mutate({ setup_done: true })}
                disabled={save.isPending}
              >
                Let&apos;s begin
                <ArrowRight />
              </Button>
            </Way>
            {/* Backups are on the web alone: the app cannot hand a file to the server as it is. */}
            {inApp ? null : (
              <Way
                icon={ArchiveRestore}
                title="Restore a backup"
                text="Use this if you need to restore data from a previous server."
              >
                <Button type="button" variant="outline" className="min-h-11 w-full" onClick={choose}>
                  <ArchiveRestore />
                  Choose backup
                </Button>
              </Way>
            )}
          </div>
        )}
      </div>
    </main>
  )
}

/** One way to begin, with its button; the one most people want leads. */
function Way({
  icon: Icon,
  title,
  text,
  leads = false,
  children,
}: {
  icon: LucideIcon
  title: string
  text: string
  leads?: boolean
  children: React.ReactNode
}) {
  return (
    <section
      className={cn(
        'flex flex-col gap-4.5 rounded-xl border bg-surface p-7 max-md:gap-3.5 max-md:p-5',
        leads ? 'border-accent' : 'border-line-strong',
      )}
    >
      <div className="grid size-11 place-items-center rounded-lg bg-raised">
        <Icon aria-hidden className={cn('size-5.5', leads ? 'text-accent' : 'text-ink-dim')} />
      </div>
      <div className="grow space-y-1.5">
        <h2 className="text-lg font-semibold text-ink">{title}</h2>
        <p className="text-sm text-ink-dim">{text}</p>
      </div>
      {children}
    </section>
  )
}
