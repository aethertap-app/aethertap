import { Check as CheckIcon, ChevronLeft, TriangleAlert, type LucideIcon } from 'lucide-react'
import { Children, Fragment, useLayoutEffect, useRef, useState } from 'react'

import { FAN_CONTENT, Mark, PRINT_USE } from '@/components/aethertap'
import { Alert, AlertTitle } from '@/components/ui/alert'
import { Card, CardHeader, CardTitle } from '@/components/ui/card'
import { Empty, EmptyHeader, EmptyMedia, EmptyTitle } from '@/components/ui/empty'
import { Separator } from '@/components/ui/separator'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { tipStealsTap } from '@/lib/tip'
import { cn } from '@/lib/utils'
import { Link } from 'react-router'

const canHover = () => window.matchMedia('(hover: hover)').matches

/**
 * Every tooltip goes through here. Hover opens it on a desktop; a tap opens it where nothing can
 * hover, without also triggering what it sits on.
 */
export function Tip({
  content,
  bare = false,
  tapThrough = false,
  side,
  children,
}: {
  content: React.ReactNode
  /** No box around the content, for a picture such as a card. */
  bare?: boolean
  /** Let the tap reach what it sits on instead of opening the tooltip, where nothing hovers:
   * the tap selects there, as a print does in the card preview. No tooltip is then opened by tap. */
  tapThrough?: boolean
  side?: React.ComponentProps<typeof TooltipContent>['side']
  children: React.ReactElement
}) {
  const [open, setOpen] = useState(false)
  // Pressing closes an open tooltip before the tap arrives, so the tap goes by how it stood then.
  const wasOpen = useRef(false)
  return (
    // Where nothing can hover only the tap below opens it: a tap also focuses its button, and opening
    // on that focus would let the very same tap close it again.
    <Tooltip open={open} onOpenChange={(next) => setOpen(next && canHover())}>
      <TooltipTrigger
        asChild
        onPointerDownCapture={() => {
          wasOpen.current = open
        }}
        onClickCapture={(e) => {
          if (tipStealsTap(canHover(), tapThrough)) {
            e.preventDefault()
            e.stopPropagation()
            setOpen(!wasOpen.current)
          }
        }}
      >
        {children}
      </TooltipTrigger>
      <TooltipContent bare={bare} side={side} sideOffset={bare ? 6 : 0}>
        {content}
      </TooltipContent>
    </Tooltip>
  )
}

/** Text on one line; when it is cut, the whole of it shows in a tooltip. On a phone it wraps instead
 * of being cut, so nothing there depends on the tooltip a hover would open. */
export function Clip({ children }: { children: React.ReactNode }) {
  const ref = useRef<HTMLSpanElement>(null)
  const [cut, setCut] = useState(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    const measure = () => setCut(el.scrollWidth > el.clientWidth)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [children])
  const span = (
    <span ref={ref} className="block min-w-0 truncate max-md:break-words max-md:whitespace-normal">
      {children}
    </span>
  )
  return cut ? <Tip content={children}>{span}</Tip> : span
}

/** A choice of a few. */
export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
  fill = false,
}: {
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (value: T) => void
  label: string
  /** Fills the width on a phone, the choices sharing it equally. */
  fill?: boolean
}) {
  return (
    <ToggleGroup
      type="single"
      variant="outline"
      size="sm"
      aria-label={label}
      className={cn(fill && 'max-md:w-full')}
      value={value}
      onValueChange={(v) => {
        if (v) onChange(v as T)
      }}
    >
      {options.map((o) => (
        <ToggleGroupItem
          key={o.value}
          value={o.value}
          className={cn(
            'h-7 px-3 text-xs data-[state=on]:text-accent max-md:min-h-11 max-md:min-w-11 pointer-coarse:min-h-11',
            fill && 'max-md:flex-1',
          )}
        >
          {o.label}
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  )
}

/** The page template every route uses: a header, sections, then Wizards' notice. On a phone it starts under the camera's
 * row, which only the header's title fills, and its end clears the bar at the foot and the home bar. */
export function Page({
  foot,
  children,
}: {
  /** What a page adds under the notice, as Settings does. */
  foot?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <div className="px-4 py-6 max-md:pt-[max(0.75rem,var(--edge-top))] max-md:pb-[calc(1.5rem+var(--under)+var(--edge-bottom))] sm:px-6 md:pt-[max(1.5rem,var(--edge-top))] md:pb-[calc(1.5rem+var(--edge-bottom))]">
      {children}
      {/* The room under the words is the button's that goes back up the page. */}
      <footer className="mt-13 space-y-2 border-t border-line pt-5 pb-14 text-center text-xs text-ink-faint">
        <p className="mx-auto max-w-184">{FAN_CONTENT}</p>
        <p>Print sheets are for {PRINT_USE}</p>
        {foot}
      </footer>
    </div>
  )
}

/** The icon and the title, then the controls used on every visit, the page's Options last. On a phone the
 * title stands in the camera's row, beside the camera, and the controls under it: Android keeps the
 * taps of that row for itself, so nothing to press may stand there. */
export function PageHeader({
  title,
  icon: Icon,
  parent,
  brief,
  under,
  children,
}: {
  title: string
  icon: LucideIcon
  /** The page this one sits under, linked before the title. */
  parent?: { label: string; to: string }
  /** A few words for the camera's row on a phone, for a title too long to stand there: the title and the
   * way back then stand under them. */
  brief?: string
  /** A line under the title, in line with its words. */
  under?: React.ReactNode
  children?: React.ReactNode
}) {
  const groups = Children.toArray(children)
  const beside =
    'max-md:-mt-[max(0.75rem,var(--edge-top))] max-md:w-full max-md:max-w-[calc(var(--title-end)-1rem)] max-md:pl-[max(0px,calc(var(--title-start)-1rem))]'
  return (
    <header className="mb-6 flex flex-wrap items-center gap-x-4 gap-y-3 max-md:mb-3">
      {brief ? (
        <p className={cn(beside, 'flex h-[max(2.25rem,var(--edge-top))] items-center text-sm text-ink-dim md:hidden')}>
          <span className="truncate">{brief}</span>
        </p>
      ) : null}
      <h1
        className={cn(
          'flex min-w-0 grow items-center gap-2.5 text-xl font-semibold tracking-tight text-ink',
          brief ? 'max-md:-mt-2 max-md:w-full' : cn(beside, 'max-md:h-[max(3.25rem,var(--edge-top))]'),
        )}
      >
        <Icon className={cn('size-5 shrink-0 text-ink-faint', brief && 'max-md:hidden')} />
        {parent ? (
          <>
            <Link
              to={parent.to}
              className={cn(
                'max-w-[40%] shrink-0 font-normal text-ink-dim hover:text-accent',
                brief ? 'max-md:flex max-md:min-h-11 max-md:items-center' : 'max-md:hidden',
              )}
            >
              <Clip>{parent.label}</Clip>
            </Link>
            <span className={cn('font-normal text-ink-faint', !brief && 'max-md:hidden')}>/</span>
          </>
        ) : null}
        <Clip>{title}</Clip>
      </h1>
      {parent && !brief ? (
        <Link
          to={parent.to}
          className="-my-1 flex min-h-11 w-full items-center gap-1.5 text-sm text-ink-dim hover:text-accent md:hidden"
        >
          <ChevronLeft aria-hidden className="size-4" />
          {parent.label}
        </Link>
      ) : null}
      {groups.length ? (
        <div className="ml-auto flex items-center gap-2 max-md:w-full max-md:flex-wrap max-md:justify-start">
          {groups.map((group, i) => (
            <Fragment key={i}>
              {i ? (
                <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-5 max-md:hidden" />
              ) : null}
              {group}
            </Fragment>
          ))}
        </div>
      ) : null}
      {under ? <div className="w-full pl-7.5 max-md:order-none max-md:pl-0">{under}</div> : null}
    </header>
  )
}

/** Header controls that make one group. */
export function ControlGroup({
  fill = false,
  children,
}: {
  /** Fills the width on a phone, for buttons that share it. */
  fill?: boolean
  children: React.ReactNode
}) {
  return <div className={cn('flex items-center gap-2 max-md:flex-wrap', fill && 'max-md:w-full')}>{children}</div>
}

/** A tick box for choosing several things at once. The row or tile around it is the control, so
 * this says nothing itself. On a phone its hit area grows to 44 px without the box being drawn bigger. */
export function Check({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden
      className={`relative grid size-4 shrink-0 place-items-center rounded border max-md:after:absolute max-md:after:-inset-3.5 max-md:after:content-[''] ${on ? 'border-accent bg-accent text-surface' : 'border-line-strong bg-surface'}`}
    >
      {on ? <CheckIcon className="size-3" strokeWidth={3} aria-hidden /> : ''}
    </span>
  )
}

/** A raised panel: icon in accent, title, count in accent, then a note or an action at the right. */
export function Section({
  title,
  icon: Icon,
  count,
  note,
  action,
  children,
}: {
  title: React.ReactNode
  icon?: LucideIcon
  count?: number
  note?: React.ReactNode
  action?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <Card className="gap-0 bg-surface py-0 shadow-raised">
      <CardHeader className="flex items-center gap-2.5 border-b border-line bg-raised/40 px-4 py-2.5 [.border-b]:pb-2.5">
        {Icon ? <Icon className="size-3.5 shrink-0 text-accent" /> : null}
        <CardTitle className="text-xs font-semibold tracking-wider text-ink-dim uppercase">
          <h3>{title}</h3>
        </CardTitle>
        {count !== undefined ? <span className="text-xs font-medium text-accent">{count}</span> : null}
        {note ? (
          <span className="ml-auto min-w-0 text-2xs text-ink-faint">
            <Clip>{note}</Clip>
          </span>
        ) : null}
        {action ? <div className={cn(!note && 'ml-auto')}>{action}</div> : null}
      </CardHeader>
      {children}
    </Card>
  )
}

/** A panel of the redesigned pages (Games, Statistics, Decks): a tinted bar with the icon in violet,
 * the title in plain case and the count in orange, then what it holds. */
export function Box({
  title,
  icon: Icon,
  count,
  aside,
  className,
  children,
}: {
  title: string
  icon: LucideIcon
  count?: number
  /** What sits at the bar's right end: a filter, a legend or a line. */
  aside?: React.ReactNode
  className?: string
  children: React.ReactNode
}) {
  return (
    <Card
      role="region"
      aria-label={title}
      className={cn('min-w-0 gap-0 overflow-hidden bg-surface py-0 shadow-raised', className)}
    >
      <CardHeader className="flex min-h-11 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line bg-raised/40 px-4 py-2 [.border-b]:pb-2">
        <Icon className="size-4 shrink-0 text-accent" aria-hidden />
        <CardTitle className="text-sm font-semibold text-ink">
          <h2>{title}</h2>
        </CardTitle>
        {count !== undefined ? <span className="text-sm font-semibold text-highlight">{count}</span> : null}
        {aside ? <div className="ml-auto min-w-0">{aside}</div> : null}
      </CardHeader>
      {children}
    </Card>
  )
}

export function PanelBody({ className, children }: { className?: string; children: React.ReactNode }) {
  return <div className={cn('p-4', className)}>{children}</div>
}

/** Vertical rhythm between panels; `dimmed` while what the controls ask for is on its way. */
export function Sections({ dimmed = false, children }: { dimmed?: boolean; children: React.ReactNode }) {
  return <div className={cn('space-y-6 transition-opacity', dimmed && 'opacity-50')}>{children}</div>
}

/** Empty states and failures, in place of the content they stand for. */
export function Notice({ tone = 'neutral', children }: { tone?: 'neutral' | 'bad'; children: React.ReactNode }) {
  if (tone === 'bad') {
    return (
      <Alert variant="destructive" className="rounded-card border-bad/30 bg-bad/8 text-bad">
        <TriangleAlert />
        <AlertTitle className="line-clamp-none">{children}</AlertTitle>
      </Alert>
    )
  }
  return (
    <Empty className="rounded-card border border-line bg-surface shadow-raised md:p-10">
      <EmptyHeader>
        <EmptyMedia variant="icon" className="size-12 bg-raised text-ink-faint">
          <Mark className="size-7!" />
        </EmptyMedia>
        <EmptyTitle className="text-sm font-medium text-ink-dim">{children}</EmptyTitle>
      </EmptyHeader>
    </Empty>
  )
}
