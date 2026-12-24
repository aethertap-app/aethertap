import type { LucideIcon } from 'lucide-react'

import { cn } from '@/lib/utils'
import { windowHeaderClass, windowIconClass } from '@/lib/window'

/** A window or panel header bar: the accent icon, the title, then the window's own actions and
 * the closing X at the right end. A long title truncates; it never pushes the X out. The dialog and
 * the sheet draw theirs through this; Panel draws its own bar with the same shared classes. */
export function WindowHeader({
  icon: Icon,
  title,
  actions,
  close,
  className,
  ...props
}: {
  icon?: LucideIcon
  title: React.ReactNode
  /** Buttons that sit in the header beside the X, like a window's Refresh. */
  actions?: React.ReactNode
  /** The closing button, drawn by the dialog or the sheet that owns it. */
  close?: React.ReactNode
  className?: string
} & Omit<React.ComponentProps<'div'>, 'title'>) {
  return (
    <div data-slot="window-header" className={cn(windowHeaderClass, 'border-b border-line', className)} {...props}>
      {Icon ? <Icon className={windowIconClass} /> : null}
      {title}
      {actions || close ? (
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {actions}
          {close}
        </div>
      ) : null}
    </div>
  )
}
