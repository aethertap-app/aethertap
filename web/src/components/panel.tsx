import { ChevronDown, Lock, type LucideIcon } from 'lucide-react'
import { useState } from 'react'

import { Card, CardHeader, CardTitle } from '@/components/ui/card'
import { cn } from '@/lib/utils'
import { windowHeaderClass, windowIconClass, windowTitleClass } from '@/lib/window'

const OPEN_KEY = 'aethertap-panels-open'

/** Which panels this browser opened or closed, by id; one never touched keeps its default. */
function remembered(): Record<string, boolean> {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(OPEN_KEY) ?? '{}')
    return saved && typeof saved === 'object' && !Array.isArray(saved) ? (saved as Record<string, boolean>) : {}
  } catch {
    return {}
  }
}

/** A panel of a settings column; a click on its header opens or closes it, remembered in this browser. */
export function Panel({
  id,
  title,
  icon: Icon,
  defaultOpen = false,
  count = 0,
  lock = null,
  children,
}: {
  id: string
  title: string
  icon: LucideIcon
  defaultOpen?: boolean
  /** How many of its settings are in use, shown while it is closed. */
  count?: number
  /** The name of what holds its settings still; the panel greys and says it. */
  lock?: string | null
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(() => remembered()[id] ?? defaultOpen)
  const toggle = () => {
    const next = !open
    setOpen(next)
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify({ ...remembered(), [id]: next }))
    } catch {
      // Storage may be off; the panel still opens and closes.
    }
  }
  return (
    <Card className="gap-0 bg-surface py-0 shadow-raised">
      <CardHeader
        role="button"
        tabIndex={0}
        aria-expanded={open}
        className={cn(
          windowHeaderClass,
          'cursor-pointer select-none hover:bg-raised/70',
          open && 'border-b border-line [.border-b]:pb-2.5',
        )}
        onClick={toggle}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            toggle()
          }
        }}
      >
        <Icon className={cn(windowIconClass, lock && 'text-ink-faint')} />
        <CardTitle className={cn(windowTitleClass, lock && 'text-ink-faint')}>
          <h3>{title}</h3>
        </CardTitle>
        {!open && count > 0 ? (
          <span className="rounded-full bg-accent/15 px-1.5 text-2xs font-semibold text-accent">{count}</span>
        ) : null}
        {lock ? (
          <span className="ml-auto flex min-w-0 items-center gap-1.5 text-2xs text-ink-faint">
            <Lock aria-hidden className="size-3 shrink-0" />
            <span className="sr-only">Locked by</span>
            <span className="truncate">{lock}</span>
          </span>
        ) : null}
        <ChevronDown
          className={`${lock ? '' : 'ml-auto'} size-3.5 text-ink-faint transition-transform ${open ? '' : '-rotate-90'}`}
        />
      </CardHeader>
      {open ? <div className="space-y-4 p-4">{children}</div> : null}
    </Card>
  )
}

/** One option: its own heading, then its control. */
export function Option({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="mb-1.5 text-2xs tracking-wide text-ink-faint uppercase">{title}</div>
      {children}
    </div>
  )
}
