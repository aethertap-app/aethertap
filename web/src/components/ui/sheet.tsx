'use client'

import * as React from 'react'
import { cn } from '@/lib/utils'
import { XIcon } from 'lucide-react'
import { Dialog as SheetPrimitive } from 'radix-ui'

import { WindowHeader } from '@/components/ui/window-header'
import { focusFirstInBody, windowCloseClass, windowTitleClass } from '@/lib/window'

function Sheet({ ...props }: React.ComponentProps<typeof SheetPrimitive.Root>) {
  return <SheetPrimitive.Root data-slot="sheet" {...props} />
}

function SheetTrigger({ ...props }: React.ComponentProps<typeof SheetPrimitive.Trigger>) {
  return <SheetPrimitive.Trigger data-slot="sheet-trigger" {...props} />
}

function SheetClose({ ...props }: React.ComponentProps<typeof SheetPrimitive.Close>) {
  return <SheetPrimitive.Close data-slot="sheet-close" {...props} />
}

function SheetPortal({ ...props }: React.ComponentProps<typeof SheetPrimitive.Portal>) {
  return <SheetPrimitive.Portal data-slot="sheet-portal" {...props} />
}

function SheetOverlay({ className, ...props }: React.ComponentProps<typeof SheetPrimitive.Overlay>) {
  return (
    <SheetPrimitive.Overlay
      data-slot="sheet-overlay"
      className={cn(
        'data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/50',
        className,
      )}
      {...props}
    />
  )
}

function SheetContent({
  className,
  children,
  side = 'right',
  showCloseButton = true,
  icon,
  title,
  onOpenAutoFocus,
  ...props
}: Omit<React.ComponentProps<typeof SheetPrimitive.Content>, 'title'> & {
  side?: 'top' | 'right' | 'bottom' | 'left'
  showCloseButton?: boolean
  /** With a title the sheet is a window: a fixed header bar with the title and the X at its end,
   * and the body scrolling below. Without one it keeps its plain look, as the sidebar's sheet does. */
  icon?: React.ComponentProps<typeof WindowHeader>['icon']
  title?: React.ReactNode
}) {
  return (
    <SheetPortal>
      <SheetOverlay />
      <SheetPrimitive.Content
        data-slot="sheet-content"
        className={cn(
          'data-[state=closed]:animate-out data-[state=open]:animate-in fixed z-50 flex flex-col bg-surface shadow-lg transition ease-[var(--ease-out)] ease-in-out data-[state=closed]:duration-[350ms] data-[state=open]:duration-[350ms] max-md:w-full dark:bg-background',
          side === 'right' &&
            'data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right inset-y-0 right-0 h-full w-3/4 border-l sm:max-w-sm',
          side === 'left' &&
            'data-[state=closed]:slide-out-to-left data-[state=open]:slide-in-from-left inset-y-0 left-0 h-full w-3/4 border-r sm:max-w-sm',
          side === 'top' &&
            'data-[state=closed]:slide-out-to-top data-[state=open]:slide-in-from-top inset-x-0 top-0 h-auto border-b',
          side === 'bottom' &&
            'data-[state=closed]:slide-out-to-bottom data-[state=open]:slide-in-from-bottom inset-x-0 bottom-0 h-auto border-t',
          className,
        )}
        // A window sheet lands focus in its body, not the header X; the sidebar's plain sheet keeps
        // Radix's default.
        onOpenAutoFocus={
          title === undefined
            ? onOpenAutoFocus
            : (event) => {
                onOpenAutoFocus?.(event)
                event.preventDefault()
                focusFirstInBody(event.currentTarget as HTMLElement | null)
              }
        }
        {...props}
      >
        {title !== undefined ? (
          <WindowHeader
            icon={icon}
            title={<SheetTitle className={windowTitleClass}>{title}</SheetTitle>}
            close={
              <SheetPrimitive.Close data-slot="sheet-close" className={windowCloseClass}>
                <XIcon />
                <span className="sr-only">Close</span>
              </SheetPrimitive.Close>
            }
            // The header clears the camera's row, where Android keeps the taps for itself.
            className="pt-[max(0.625rem,var(--edge-top))]"
          />
        ) : null}
        {children}
        {title === undefined && showCloseButton && (
          <SheetPrimitive.Close className="absolute top-[calc(1rem+var(--edge-top))] right-4 rounded-xs opacity-70 ring-offset-background transition-opacity hover:opacity-100 focus:ring-2 focus:ring-ring focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none data-[state=open]:bg-secondary max-md:grid max-md:size-11 max-md:place-items-center">
            <XIcon className="size-4" />
            <span className="sr-only">Close</span>
          </SheetPrimitive.Close>
        )}
      </SheetPrimitive.Content>
    </SheetPortal>
  )
}

function SheetHeader({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sheet-header" className={cn('flex flex-col gap-1.5 p-4', className)} {...props} />
}

function SheetFooter({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="sheet-footer" className={cn('mt-auto flex flex-col gap-2 p-4', className)} {...props} />
}

function SheetTitle({ className, ...props }: React.ComponentProps<typeof SheetPrimitive.Title>) {
  return (
    <SheetPrimitive.Title
      data-slot="sheet-title"
      className={cn('font-semibold text-foreground', className)}
      {...props}
    />
  )
}

function SheetDescription({ className, ...props }: React.ComponentProps<typeof SheetPrimitive.Description>) {
  return (
    <SheetPrimitive.Description
      data-slot="sheet-description"
      className={cn('text-sm text-muted-foreground', className)}
      {...props}
    />
  )
}

export { Sheet, SheetTrigger, SheetClose, SheetContent, SheetHeader, SheetFooter, SheetTitle, SheetDescription }
