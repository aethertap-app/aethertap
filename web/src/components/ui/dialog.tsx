'use client'

import * as React from 'react'
import { cn } from '@/lib/utils'
import { XIcon } from 'lucide-react'
import { Dialog as DialogPrimitive } from 'radix-ui'

import { Button } from '@/components/ui/button'
import { WindowHeader } from '@/components/ui/window-header'
import { focusFirstInBody, windowCloseClass, windowTitleClass } from '@/lib/window'

function Dialog({ ...props }: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}

function DialogTrigger({ ...props }: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({ ...props }: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({ ...props }: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Overlay>) {
  return (
    <DialogPrimitive.Overlay
      data-slot="dialog-overlay"
      className={cn(
        'data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/50',
        className,
      )}
      {...props}
    />
  )
}

/** A window's layout, drawn once for every dialog: the fixed header bar (title, actions and the
 * closing X) above a body that scrolls on its own, on every screen. Kept apart from the portal so
 * a test can render it. */
function DialogFrame({
  icon,
  title,
  description,
  actions,
  bodyClassName,
  children,
}: {
  icon?: React.ComponentProps<typeof WindowHeader>['icon']
  title: React.ReactNode
  /** The window's description text, kept at the top of the body. */
  description?: React.ReactNode
  actions?: React.ReactNode
  /** Overrides for the scrolling body, like the padding a two-column window draws itself. */
  bodyClassName?: string
  children: React.ReactNode
}) {
  return (
    <>
      <WindowHeader
        icon={icon}
        title={<DialogTitle className={windowTitleClass}>{title}</DialogTitle>}
        actions={actions}
        close={
          <DialogPrimitive.Close data-slot="dialog-close" className={windowCloseClass}>
            <XIcon />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        }
        // The header clears the notch on a phone; the body clears the home bar below.
        className="max-md:pt-[max(0.625rem,var(--edge-top))]"
      />
      <div
        data-slot="dialog-body"
        className={cn(
          'flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-6 max-md:pb-[calc(1.5rem+var(--edge-bottom))]',
          bodyClassName,
        )}
      >
        {description ? <DialogDescription>{description}</DialogDescription> : null}
        {children}
      </div>
    </>
  )
}

function DialogContent({
  icon,
  title,
  description,
  actions,
  bodyClassName,
  className,
  children,
  onOpenAutoFocus,
  ...props
}: Omit<React.ComponentProps<typeof DialogPrimitive.Content>, 'title'> & {
  /** The icon of the button that opens the window, or a fitting one. */
  icon?: React.ComponentProps<typeof WindowHeader>['icon']
  title: React.ReactNode
  description?: React.ReactNode
  /** Buttons that sit in the header beside the X. */
  actions?: React.ReactNode
  bodyClassName?: string
}) {
  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          'data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 fixed top-[50%] left-[50%] z-50 flex max-h-svh w-full max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-lg border bg-surface shadow-lg duration-200 outline-none sm:max-w-lg dark:bg-background',
          // On a phone the dialog fills the screen; the header and the body keep the notches clear.
          // The max-width and max-height carry ! because the desktop caps would otherwise still
          // apply; max-h-svh matches the phone h-svh, so a phone dialog is never capped short.
          'max-md:top-0 max-md:left-0 max-md:h-svh max-md:max-w-none! max-md:translate-x-0 max-md:translate-y-0 max-md:rounded-none',
          className,
        )}
        onOpenAutoFocus={(event) => {
          onOpenAutoFocus?.(event)
          if (event.defaultPrevented) return
          // The header is first in the DOM now, so land on the body's first field, not the X.
          event.preventDefault()
          focusFirstInBody(event.currentTarget as HTMLElement | null)
        }}
        {...props}
      >
        <DialogFrame
          icon={icon}
          title={title}
          description={description}
          actions={actions}
          bodyClassName={bodyClassName}
        >
          {children}
        </DialogFrame>
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<'div'> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn('flex flex-col-reverse gap-2 sm:flex-row sm:justify-end', className)}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close asChild>
          <Button variant="outline">Close</Button>
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn('text-lg leading-none font-semibold', className)}
      {...props}
    />
  )
}

function DialogDescription({ className, ...props }: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn('text-sm text-muted-foreground', className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogFrame,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
