import { useQuery } from '@tanstack/react-query'
import { CircleArrowUp, Copy } from 'lucide-react'
import { useRef, useState } from 'react'

import { Tip } from '@/components/layout'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Sheet, SheetContent, SheetTrigger } from '@/components/ui/sheet'
import { useIsMobile } from '@/hooks/use-mobile'
import { api, useMe } from '@/lib/api'
import { copyText } from '@/lib/share'
import { UPDATE_COMMAND } from '@/lib/version'

/** A version newer than the server's own, and what changed in it, a line each. */
export interface Newer {
  version: string
  notes: string[]
}

/** The mark beside the version while a newer Aethertap is out, for who can update the server. It opens
 * what changed and the command. Folded, as in the narrow sidebar, only its arrow shows. */
export function UpdateNotice({ folded = false }: { folded?: boolean }) {
  const admin = useMe().data?.is_admin ?? false
  const newer = useQuery({
    queryKey: ['update'],
    enabled: admin,
    staleTime: 12 * 60 * 60 * 1000,
    retry: false,
    queryFn: () => api<Newer | null>('/api/update'),
  })
  // Not known is not worth a word: the mark is missing, and nothing else depends on it.
  return admin && newer.data ? <UpdateMark newer={newer.data} folded={folded} /> : null
}

function UpdateMark({ newer, folded }: { newer: Newer; folded: boolean }) {
  const phone = useIsMobile()
  const title = `Aethertap ${newer.version} is out`
  const mark = (
    <button
      type="button"
      aria-label={title}
      className="group/mark inline-flex min-h-8 items-center justify-center rounded-md px-0.5 outline-none focus-visible:ring-2 focus-visible:ring-ring max-md:min-h-11 max-md:min-w-11 pointer-coarse:min-h-11"
    >
      {folded ? (
        <CircleArrowUp aria-hidden className="size-4 text-accent-hi" />
      ) : (
        <span className="rounded-full bg-accent px-2 py-0.5 text-xs font-medium text-primary-foreground group-hover/mark:bg-accent/90">
          Update
        </span>
      )}
    </button>
  )
  if (phone)
    return (
      <Sheet>
        <SheetTrigger asChild>{mark}</SheetTrigger>
        <SheetContent
          side="bottom"
          icon={CircleArrowUp}
          title={title}
          aria-describedby={undefined}
          className="max-h-[85svh] rounded-t-2xl [--edge-top:0px]"
        >
          <div className="overflow-y-auto p-4 pb-[calc(1rem+var(--edge-bottom))]">
            <UpdateSteps notes={newer.notes} />
          </div>
        </SheetContent>
      </Sheet>
    )
  return (
    <Popover>
      {folded ? (
        <Tip content={title} side="right" tapThrough>
          <PopoverTrigger asChild>{mark}</PopoverTrigger>
        </Tip>
      ) : (
        <PopoverTrigger asChild>{mark}</PopoverTrigger>
      )}
      <PopoverContent
        side="top"
        align="start"
        collisionPadding={12}
        aria-label={title}
        className="max-h-[80svh] w-95 overflow-y-auto"
      >
        <h2 className="pb-3 text-base font-semibold">{title}</h2>
        <UpdateSteps notes={newer.notes} />
      </PopoverContent>
    </Popover>
  )
}

export function UpdateSteps({ notes }: { notes: string[] }) {
  const command = useRef<HTMLElement>(null)
  const [copying, setCopying] = useState(false)
  const [failed, setFailed] = useState(false)
  const copy = async () => {
    setCopying(true)
    const ok = await copyText(UPDATE_COMMAND)
    setFailed(!ok)
    setCopying(false)
    // Plain HTTP leaves the clipboard out: select the command so it can be copied by hand.
    if (!ok && command.current) window.getSelection()?.selectAllChildren(command.current)
  }
  return (
    <div className="flex flex-col gap-3.5 text-sm">
      {notes.length > 0 ? (
        <section>
          <h3 className="pb-2 text-xs font-semibold text-ink-faint">What changed</h3>
          <ul className="list-disc space-y-1.5 pl-4.5">
            {notes.map((note) => (
              <li key={note} className="wrap-break-word">
                {note}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      <section>
        <h3 className="pb-2 text-xs font-semibold text-ink-faint">To update, run this where Aethertap runs</h3>
        <code
          ref={command}
          className="block rounded-md border border-line bg-raised/40 p-3 font-mono text-xs wrap-break-word select-all"
        >
          {UPDATE_COMMAND}
        </code>
      </section>
      <Button
        type="button"
        size="lg"
        className="w-full"
        busy={copying}
        failed={failed}
        doneLabel="Copied"
        onClick={() => void copy()}
      >
        <Copy />
        Copy the command
      </Button>
      {failed ? <p className="text-xs text-ink-dim">Copy the selected command yourself</p> : null}
      <p className="text-xs text-ink-faint">Aethertap makes no change by itself. Back up first in Settings.</p>
    </div>
  )
}
