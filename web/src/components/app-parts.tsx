/** What only the Android app shows: that the server is out of reach, what waits for it,
 * and the files it saved. A browser shows none of it. */

import { CircleAlert, CloudOff, Layers, Printer, Smartphone, Swords, type LucideIcon } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'

import { Box } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { change, deckWaits, useApp, type WaitingChange } from '@/lib/app'
import { clockTime } from '@/lib/dates'
import { megabytes } from '@/lib/exporting'
import { cn } from '@/lib/utils'

const say = (error: unknown) => toast.error(error instanceof Error ? error.message : String(error))

/** The pill that says the server is out of reach. `floating` over a page's foot, which then leaves it room. */
export function OfflineTag({ className, floating = false }: { className?: string; floating?: boolean }) {
  const { offline } = useApp()
  if (!offline) return null
  return (
    <div
      role="status"
      data-offline-pill={floating || undefined}
      className={cn(
        'inline-flex h-7.5 shrink-0 items-center gap-1.5 rounded-full bg-raised px-2.5 text-sm font-medium text-ink',
        className,
      )}
    >
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-wait" />
      Offline
    </div>
  )
}

const KIND_ICONS: Record<WaitingChange['kind'], LucideIcon> = { deck: Layers, print: Printer, game: Swords }

/** The bar over the page's foot while changes wait, and the window that lists them. */
export function WaitingBar() {
  const { waiting } = useApp()
  const [open, setOpen] = useState(false)
  const n = waiting.length
  return (
    <>
      {n > 0 ? (
        <div
          role="status"
          data-waiting-bar
          className="pointer-events-auto flex w-full items-center gap-3 rounded-lg border border-line-strong bg-raised py-2 pr-2 pl-3.5 shadow-overlay md:w-95"
        >
          <CloudOff aria-hidden className="size-4.5 shrink-0 text-wait" />
          <span className="min-w-0 grow text-sm">
            {n} {n === 1 ? 'change' : 'changes'} pending online sync
          </span>
          <Button variant="ghost" className="min-h-11 px-3 text-accent-hi" onClick={() => setOpen(true)}>
            Show
          </Button>
        </div>
      ) : null}
      <Dialog open={open && n > 0} onOpenChange={setOpen}>
        <DialogContent icon={CloudOff} title="Changes waiting">
          <p className="text-base text-ink-dim">Sent by themselves when your server answers.</p>
          <ul className="mt-4 divide-y divide-line rounded-md bg-surface">
            {waiting.map((w) => {
              const Icon = KIND_ICONS[w.kind]
              return (
                <li key={w.id} className="flex items-center gap-3 px-3.5 py-3">
                  <Icon aria-hidden className="size-4.5 shrink-0 text-accent-hi" />
                  <div className="min-w-0 grow">
                    <p className="truncate text-base font-medium">{w.about}</p>
                    <p className="text-xs text-ink-dim">
                      {w.detail}, {clockTime(w.at)}
                    </p>
                  </div>
                </li>
              )
            })}
          </ul>
        </DialogContent>
      </Dialog>
    </>
  )
}

/** The window that asks before Sign out, or a change of the server, forgets what the app kept while
 * changes wait: the three Sign out buttons and the sign-in screen's change link use it. */
export function LeaveAsk({
  ask,
  title = 'Sign out',
  action = 'Sign out',
}: {
  ask: { open: boolean; setOpen: (open: boolean) => void; go: () => void }
  title?: string
  action?: string
}) {
  const { server, waiting } = useApp()
  return (
    <Dialog open={ask.open} onOpenChange={ask.setOpen}>
      <DialogContent icon={Smartphone} title={title}>
        <p className="text-base text-ink-dim">
          The app forgets what it kept from {server}.
          {waiting.length > 0
            ? ` ${waiting.length} ${waiting.length === 1 ? 'change was' : 'changes were'} not sent yet and would be lost.`
            : ''}
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="outline" onClick={() => ask.setOpen(false)}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={ask.go}>
            {action}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/** After a deck's format, while changes to it wait. */
export function DeckWaits({ deck }: { deck: number }) {
  const { waiting } = useApp()
  if (!deckWaits(waiting, deck)) return null
  return (
    <>
      {' · '}
      <span className="text-wait">online sync pending</span>
    </>
  )
}

/** A failure on the ground, where the page's own notice would be see-through. */
export function AppNotice({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-2.5 rounded-md border border-alarm-line bg-alarm px-3.5 py-3 text-sm text-alarm-ink">
      <CircleAlert aria-hidden className="mt-0.5 size-4.5 shrink-0" />
      <span>{children}</span>
    </p>
  )
}

/** Settings' own panel for the app: its server and the pictures it keeps. */
export function ThisApp() {
  const { server, pictures, waiting } = useApp()
  const [leaving, setLeaving] = useState(false)
  return (
    <Box title="This app" icon={Smartphone}>
      <dl className="divide-y divide-line text-sm">
        <div className="flex min-h-14 items-center gap-3 px-4 py-2">
          <div className="min-w-0 grow">
            <dt className="text-xs text-ink-dim">Server</dt>
            <dd className="truncate">{server}</dd>
          </div>
          <Button variant="outline" className="min-h-11" onClick={() => setLeaving(true)}>
            Change
          </Button>
        </div>
        <div className="flex min-h-14 items-center gap-3 px-4 py-2">
          <div className="min-w-0 grow">
            <dt className="text-xs text-ink-dim">Card pictures kept here</dt>
            <dd className="tabular-nums">{megabytes(pictures)}</dd>
          </div>
          <Button
            variant="outline"
            className="min-h-11"
            disabled={pictures === 0}
            onClick={() => void change('clearPictures').catch(say)}
          >
            Clear
          </Button>
        </div>
      </dl>
      <Dialog open={leaving} onOpenChange={setLeaving}>
        <DialogContent icon={Smartphone} title="Change the server">
          <p className="text-base text-ink-dim">
            The app signs out and forgets what it kept from {server}.
            {waiting.length > 0
              ? ` ${waiting.length} ${waiting.length === 1 ? 'change was' : 'changes were'} not sent yet and would be lost.`
              : ''}
          </p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="outline" onClick={() => setLeaving(false)}>
              Cancel
            </Button>
            <Button variant="destructive" onClick={() => void change('disconnect').catch(say)}>
              Change server
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </Box>
  )
}
