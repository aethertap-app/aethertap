import { cn } from '@/lib/utils'

/** Every control in a page header, and any small action that looks like one. On a phone it grows
 * to a 44 px touch target and centres its content, so an icon-only control is not left-heavy. */
export function controlClass(active = false) {
  return cn(
    'inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 text-xs transition-colors disabled:pointer-events-none disabled:opacity-40 max-md:min-h-11 max-md:min-w-11 max-md:justify-center',
    active
      ? 'border-accent/60 bg-accent/12 text-accent'
      : 'border-line bg-surface text-ink-dim hover:border-line-strong hover:text-ink',
  )
}
