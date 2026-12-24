import { useMutation } from '@tanstack/react-query'
import { Archive, Check, Download, KeyRound, SlidersHorizontal, Trash2, X } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { Loading } from '@/components/aethertap'
import { Box, Notice } from '@/components/layout'
import { State } from '@/components/settings/parts'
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
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field'
import { Input } from '@/components/ui/input'
import { api, errorText, queryClient } from '@/lib/api'
import {
  BACKUPS,
  KEEP_MAX,
  PASSPHRASE_FIELD,
  PASSPHRASE_MIN,
  lastDays,
  makeBackup,
  nextText,
  sizeText,
  useBackups,
  type Backup,
  type BackupDay,
  type Backups as View,
} from '@/lib/backups'
import { agoText, isoDateTime } from '@/lib/dates'
import { useCloseWhenDone } from '@/lib/done'
import { cn } from '@/lib/utils'

const keepView = (view: View) => queryClient.setQueryData(BACKUPS, view)
const fileUrl = (name: string) => `/api/backups/${name}`

/** The daily backups: how the last week went, the files kept, and the passphrase that opens them. */
export function Backups() {
  const query = useBackups()
  if (query.isError) return <Notice tone="bad">{errorText(query.error)}</Notice>
  if (!query.data) return <Loading label="Opening backups" />
  const view = query.data
  if (!view.on) return <Start />
  return (
    <>
      <Week view={view} />
      <div className="grid items-start gap-4 md:gap-6 xl:grid-cols-[minmax(0,1fr)_19rem]">
        {view.backups.length > 0 ? <Kept backups={view.backups} /> : null}
        <Box title="Settings" icon={SlidersHorizontal}>
          <div className="divide-y divide-line">
            <Passphrase />
            <Keep keep={view.keep} />
          </div>
        </Box>
      </div>
    </>
  )
}

/** The passphrase typed twice, and the account password: the form that starts the backups and the
 * one that changes the passphrase. */
function PassphraseForm({
  children,
  error,
  onSubmit,
}: {
  /** The buttons, told whether the form can be sent. */
  children: (ready: boolean) => React.ReactNode
  error: unknown
  onSubmit: (body: { passphrase: string; password: string }) => void
}) {
  const [passphrase, setPassphrase] = useState('')
  const [again, setAgain] = useState('')
  const [password, setPassword] = useState('')
  const differs = again !== '' && again !== passphrase
  const ready = [...passphrase].length >= PASSPHRASE_MIN && again === passphrase && password !== ''
  const field = (id: string, label: string, value: string, set: (v: string) => void, complete: string) => (
    <Field className="sm:max-w-72">
      <FieldLabel htmlFor={id} className="text-xs text-ink-dim">
        {label}
      </FieldLabel>
      <Input
        id={id}
        className="max-md:text-base"
        type="password"
        autoComplete={complete}
        value={value}
        onChange={(e) => set(e.target.value)}
        aria-invalid={id === 'passphrase-again' && differs}
      />
    </Field>
  )
  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault()
        if (ready) onSubmit({ passphrase, password })
      }}
    >
      <FieldGroup className="gap-4">
        <div className="flex gap-3 max-sm:flex-col">
          {field(
            'passphrase',
            `Passphrase, ${PASSPHRASE_MIN} characters or more`,
            passphrase,
            setPassphrase,
            PASSPHRASE_FIELD,
          )}
          {field('passphrase-again', 'Passphrase again', again, setAgain, PASSPHRASE_FIELD)}
        </div>
        {field('backup-password', 'Your account password', password, setPassword, 'current-password')}
        {error ? <Notice tone="bad">{errorText(error)}</Notice> : null}
      </FieldGroup>
      <p className="text-sm text-ink-dim">Without the passphrase nobody can open a backup.</p>
      {children(ready)}
    </form>
  )
}

const savePassphrase = (body: { passphrase: string; password: string }) =>
  api<View>('/api/backups', { method: 'PUT', body })

function Start() {
  const start = useMutation({
    mutationFn: savePassphrase,
    onSuccess: (view) => {
      keepView(view)
      // The first one at once, not at the server's next hourly check; a failure shows in the view.
      void makeBackup().then(keepView, (error: unknown) => toast.error(errorText(error)))
    },
  })
  return (
    <Card className="gap-4 bg-surface p-4 shadow-raised md:p-6">
      <h2 className="text-xl font-semibold tracking-tight text-ink">No backups yet</h2>
      <PassphraseForm error={start.error} onSubmit={(body) => start.mutate(body)}>
        {(ready) => (
          <Button
            type="submit"
            className="max-md:w-full"
            disabled={!ready}
            busy={start.isPending}
            failed={start.isError}
            busyLabel="Starting"
          >
            <Archive />
            Start backups
          </Button>
        )}
      </PassphraseForm>
    </Card>
  )
}

const DAY_LOOK: Record<BackupDay['state'], { className: string; icon: React.ReactNode; words: string }> = {
  kept: { className: 'border-accent bg-accent text-ground', icon: <Check />, words: 'backed up' },
  failed: { className: 'border-bad text-bad', icon: <X />, words: 'failed' },
  none: { className: 'border-line-strong', icon: null, words: 'none kept' },
}

function Week({ view }: { view: View }) {
  const run = useMutation({
    mutationFn: makeBackup,
    onSuccess: keepView,
    onError: (error) => toast.error(errorText(error)),
  })
  const newest = view.backups[0]
  const days = lastDays(view)
  const title = view.failed
    ? days[6]?.state === 'failed'
      ? "Today's backup failed"
      : 'The last backup failed'
    : newest
      ? `Backed up ${agoText(newest.created_at)}`
      : 'No backups yet'
  return (
    <Card className="gap-5 bg-surface p-4 shadow-raised md:p-6">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-4">
        <div className="min-w-0 grow max-md:w-full">
          <h2 className="text-xl font-semibold tracking-tight text-ink">{title}</h2>
          <p className="text-sm text-ink-dim">
            {view.failed ? `${view.failed.error}. Tried again every hour.` : nextText(view.backups)}
          </p>
        </div>
        {newest ? (
          <Button asChild variant="outline" className="max-md:order-2 max-md:flex-1">
            <a href={fileUrl(newest.name)} download>
              <Download />
              Download latest
            </a>
          </Button>
        ) : null}
        <Button
          className="max-md:order-2 max-md:flex-1"
          busy={run.isPending}
          failed={run.isError || Boolean(run.data?.failed)}
          busyLabel="Backing up"
          doneLabel="Backed up"
          onClick={() => run.mutate()}
        >
          <Archive />
          Back up now
        </Button>
        <ol className="flex w-full gap-1.5 max-md:order-1 md:gap-2" aria-label="The last seven days">
          {days.map((day) => (
            <li key={day.date} className="min-w-0 flex-1 space-y-1.5 text-center text-xs text-ink-dim">
              <div
                aria-hidden
                className={cn(
                  'grid h-9 place-items-center rounded-sm border [&_svg]:size-4',
                  DAY_LOOK[day.state].className,
                )}
              >
                {DAY_LOOK[day.state].icon}
              </div>
              <span className="max-md:hidden">{day.weekday} </span>
              {day.day}
              <span className="sr-only">, {DAY_LOOK[day.state].words}</span>
            </li>
          ))}
        </ol>
      </div>
    </Card>
  )
}

function Kept({ backups }: { backups: Backup[] }) {
  const [removing, setRemoving] = useState<Backup | null>(null)
  const remove = useMutation({
    mutationFn: (name: string) => api<void>(fileUrl(name), { method: 'DELETE' }),
    onSettled: () => queryClient.invalidateQueries({ queryKey: BACKUPS }),
    onError: (error) => toast.error(errorText(error)),
  })
  return (
    <Box title="Kept" icon={Archive} count={backups.length}>
      <ul className="divide-y divide-line">
        {backups.map((backup) => {
          const when = isoDateTime(backup.created_at)
          return (
            <li key={backup.name} className="flex min-h-13 items-center gap-1 pr-2 pl-4 text-sm md:pr-3 md:pl-6">
              <span className="grow font-medium text-ink tabular-nums">{when}</span>
              <span className="mr-2 text-ink-dim tabular-nums">{sizeText(backup.size)}</span>
              <Button asChild size="icon" variant="ghost" className="text-ink-faint max-md:size-11">
                <a href={fileUrl(backup.name)} download aria-label={`Download the backup of ${when}`}>
                  <Download />
                </a>
              </Button>
              <Button
                size="icon"
                variant="ghost"
                className="text-ink-faint hover:text-bad max-md:size-11"
                aria-label={`Delete the backup of ${when}`}
                onClick={() => setRemoving(backup)}
              >
                <Trash2 />
              </Button>
            </li>
          )
        })}
      </ul>
      {removing ? (
        <AlertDialog open onOpenChange={(open) => !open && setRemoving(null)}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>Delete this backup?</AlertDialogTitle>
              <AlertDialogDescription>
                The one of {isoDateTime(removing.created_at)}. It cannot be brought back.
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>Cancel</AlertDialogCancel>
              <AlertDialogAction variant="destructive" onClick={() => remove.mutate(removing.name)}>
                Delete
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </Box>
  )
}

/** A setting in the narrow column: its name and what it does over its control. */
function Setting({ title, help, children }: { title: string; help: string; children: React.ReactNode }) {
  return (
    <div className="space-y-3 p-4">
      <div className="space-y-1">
        <h3 className="text-sm font-medium text-ink">{title}</h3>
        <p className="text-xs text-ink-dim">{help}</p>
      </div>
      {children}
    </div>
  )
}

function Passphrase() {
  const [open, setOpen] = useState(false)
  return (
    <Setting title="Passphrase" help="Without it nobody can open a backup.">
      <div className="flex items-center gap-3">
        <State on>Set</State>
        <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
          Change passphrase
        </Button>
      </div>
      {open ? <ChangePassphrase onClose={() => setOpen(false)} /> : null}
    </Setting>
  )
}

function ChangePassphrase({ onClose }: { onClose: () => void }) {
  const change = useMutation({ mutationFn: savePassphrase, onSuccess: keepView })
  useCloseWhenDone(change.isSuccess, onClose)
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        icon={KeyRound}
        title="Change passphrase"
        description="Backups already made still open with the old one."
      >
        <PassphraseForm error={change.error} onSubmit={(body) => change.mutate(body)}>
          {(ready) => (
            <DialogFooter>
              <Button type="button" variant="outline" onClick={onClose}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={!ready}
                busy={change.isPending}
                failed={change.isError}
                busyLabel="Changing"
                doneLabel="Changed"
              >
                Change passphrase
              </Button>
            </DialogFooter>
          )}
        </PassphraseForm>
      </DialogContent>
    </Dialog>
  )
}

/** How many files stay; saved on leaving the field or on Enter. */
function Keep({ keep }: { keep: number }) {
  const [text, setText] = useState(String(keep))
  const save = useMutation({
    mutationFn: (next: number) => api<View>('/api/backups', { method: 'PUT', body: { keep: next } }),
    onSuccess: keepView,
    onError: (error) => {
      setText(String(keep))
      toast.error(errorText(error))
    },
  })
  const commit = () => {
    const next = Number(text)
    if (!Number.isInteger(next) || next < 1 || next > KEEP_MAX) setText(String(keep))
    else if (next !== keep) save.mutate(next)
  }
  return (
    <Setting title="Keep" help="One backup a day, the oldest deleted first.">
      <form
        onSubmit={(e) => {
          e.preventDefault()
          commit()
        }}
      >
        <Input
          aria-label="Backups to keep"
          className="w-24 max-md:text-base"
          type="number"
          inputMode="numeric"
          min={1}
          max={KEEP_MAX}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={commit}
        />
      </form>
    </Setting>
  )
}
