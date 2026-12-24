import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from '@/lib/utils'
import { Slot } from 'radix-ui'

import { TapIcon } from '@/components/aethertap'

const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 rounded-md text-sm font-medium whitespace-nowrap transition-all outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 max-md:min-h-11",
  {
    variants: {
      variant: {
        default: 'bg-primary text-primary-foreground hover:bg-primary/90',
        destructive:
          'bg-destructive text-white hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:bg-destructive/60 dark:focus-visible:ring-destructive/40',
        outline:
          'border border-line-strong bg-surface shadow-xs hover:bg-accent-bg hover:text-accent-foreground dark:border-input dark:bg-input/30 dark:hover:bg-input/50',
        secondary: 'bg-secondary text-secondary-foreground hover:bg-secondary/80',
        ghost: 'hover:bg-accent-bg hover:text-accent-foreground dark:hover:bg-accent-bg/50',
        link: 'text-primary underline-offset-4 hover:underline',
      },
      size: {
        default: 'h-9 px-4 py-2 has-[>svg]:px-3',
        xs: "h-6 gap-1 rounded-md px-2 text-xs has-[>svg]:px-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: 'h-8 gap-1.5 rounded-md px-3 has-[>svg]:px-2.5',
        lg: 'h-10 rounded-md px-6 has-[>svg]:px-4',
        icon: 'size-9 max-md:min-w-11',
        'icon-xs': "size-6 rounded-md [&_svg:not([class*='size-'])]:size-3 max-md:min-w-11",
        'icon-sm': 'size-8 max-md:min-w-11',
        'icon-lg': 'size-10',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

/** How long the done label and its light stay, ms. */
const DONE_MS = 1600

function Button({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  busy,
  failed,
  busyLabel,
  doneLabel,
  children,
  onClick,
  style,
  disabled,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
    /** The job this button started is running: the button says so and ignores clicks, but keeps
     * its focus. When it ends without `failed`, the button says `doneLabel` and lights up once. */
    busy?: boolean
    failed?: boolean
    /** What the button says while busy; a job that counts puts its count here ("Exporting 3 / 9"). */
    busyLabel?: React.ReactNode
    doneLabel?: React.ReactNode
  }) {
  const ref = React.useRef<HTMLButtonElement>(null)
  const idleWidth = React.useRef(0)
  const [prevBusy, setPrevBusy] = React.useState(Boolean(busy))
  const [done, setDone] = React.useState(false)
  // A job that ends without failing is done: the button says so for a moment.
  if (Boolean(busy) !== prevBusy) {
    setPrevBusy(Boolean(busy))
    if (!busy && !failed && doneLabel !== undefined) setDone(true)
  }
  React.useEffect(() => {
    if (!done) return
    const timer = setTimeout(() => setDone(false), DONE_MS)
    return () => clearTimeout(timer)
  }, [done])
  // The width it had while idle is held through the job and its done label, so nothing shifts.
  React.useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    if (busy || done) el.style.minWidth = `${idleWidth.current}px`
    else {
      el.style.minWidth = ''
      idleWidth.current = el.offsetWidth
    }
  })

  const state = busy ? 'busy' : done ? 'done' : undefined
  const Comp = asChild ? Slot.Root : 'button'
  return (
    <Comp
      ref={ref}
      data-slot="button"
      data-variant={variant}
      data-size={size}
      data-state={state}
      aria-busy={busy || undefined}
      // A busy or just-done button stays enabled so it keeps its focus; clicks wait until it is idle.
      disabled={state ? undefined : disabled}
      className={cn(buttonVariants({ variant, size, className }), state && 'busy-button')}
      style={style}
      onClick={(event: React.MouseEvent<HTMLButtonElement>) => {
        if (state) {
          event.preventDefault()
          return
        }
        onClick?.(event)
      }}
      {...props}
    >
      {state === 'busy' ? (
        // Untap, the one busy look: the button's card taps and untaps.
        <>
          <TapIcon className="busy-card" />
          <span aria-live="polite" className="tabular-nums">
            {busyLabel ?? children}
          </span>
        </>
      ) : state === 'done' ? (
        <>
          <span aria-hidden className="busy-ok" />
          <span aria-live="polite">{doneLabel}</span>
        </>
      ) : (
        children
      )}
    </Comp>
  )
}

export { Button, buttonVariants }
