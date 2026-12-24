import { ChevronDown, Download, ScrollText, X } from 'lucide-react'
import { useState } from 'react'

import { FAN_CONTENT } from '@/components/aethertap'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { useApp } from '@/lib/app'
import { CREDITS, type CreditGroup } from '@/lib/attributions'
import { APP_NEEDED, VERSION, appIsBehind } from '@/lib/version'
import { cn } from '@/lib/utils'

/** The version of the pages, and the Android app's own when that is another. */
export function VersionLine() {
  const { version } = useApp()
  return (
    <>
      Aethertap {VERSION}
      {version && version !== VERSION ? `, app ${version}` : null}
    </>
  )
}

const DISMISSED = 'aethertap-app-notice'

/** Over the page's foot in an Android app too old for these pages. Closed, it stays away until they
 * need a newer app again. */
export function AppBehind() {
  const app = useApp()
  const [closed, setClosed] = useState(() => {
    try {
      return localStorage.getItem(DISMISSED) === APP_NEEDED
    } catch {
      return false
    }
  })
  if (closed || !appIsBehind(app)) return null
  const close = () => {
    setClosed(true)
    try {
      localStorage.setItem(DISMISSED, APP_NEEDED)
    } catch {
      // Storage may be off; the notice still closes.
    }
  }
  return (
    <div
      role="status"
      className="pointer-events-auto flex w-full items-center gap-3 rounded-lg border border-line-strong bg-raised py-2 pr-2 pl-3.5 shadow-overlay md:w-95"
    >
      <Download aria-hidden className="size-4.5 shrink-0 text-highlight" />
      <span className="min-w-0 grow text-sm">Update the Android app.</span>
      <Button variant="ghost" size="icon" aria-label="Close" className="size-11 text-ink-faint" onClick={close}>
        <X className="size-4.5" />
      </Button>
    </div>
  )
}

/** The link to everything Aethertap is made with, and its window. */
export function Attributions() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="inline-flex min-h-8 items-center rounded-md px-2 text-accent-hi outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11 pointer-coarse:min-h-11"
      >
        Attributions
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          icon={ScrollText}
          title="Attributions"
          className="sm:max-w-150 md:h-[min(86svh,47.5rem)]"
          bodyClassName="gap-0 pt-0"
        >
          {CREDITS.map((group, i) => (
            <Credits key={group.title} group={group} startsOpen={i === 0} />
          ))}
          <p className="pt-5 text-xs text-ink-faint">{FAN_CONTENT}</p>
        </DialogContent>
      </Dialog>
    </>
  )
}

function Credits({ group, startsOpen }: { group: CreditGroup; startsOpen: boolean }) {
  const [open, setOpen] = useState(startsOpen)
  return (
    <section className="border-b border-line">
      <h3>
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="-mx-2 flex min-h-13 w-[calc(100%+1rem)] items-center gap-2.5 rounded-md px-2 text-left text-base font-medium text-ink outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
        >
          <span className="grow">{group.title}</span>
          <span className="text-xs font-semibold text-highlight">{group.credits.length}</span>
          <ChevronDown
            aria-hidden
            className={cn('size-4 shrink-0 text-ink-faint transition-transform', !open && '-rotate-90')}
          />
        </button>
      </h3>
      {open ? (
        <>
          {group.note ? <p className="pb-2 text-sm text-ink-dim">{group.note}</p> : null}
          <ul>
            {group.credits.map((c) => (
              <li key={c.name} className="flex flex-wrap items-baseline gap-x-3 border-t border-line py-2.5 text-sm">
                <a
                  href={c.url}
                  target="_blank"
                  rel="noreferrer"
                  className="min-w-0 grow font-medium text-accent-hi hover:underline"
                >
                  {c.name}
                </a>
                {c.license ? <span className="text-xs text-ink-faint">{c.license}</span> : null}
                <span className="w-full text-ink-dim">{c.author}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  )
}
