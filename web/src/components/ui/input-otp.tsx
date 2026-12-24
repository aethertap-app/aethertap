import { OTPInput, OTPInputContext } from 'input-otp'
import * as React from 'react'

import { cn } from '@/lib/utils'

/** shadcn's input-otp, styled like the app's Input: the same border, focus ring, invalid and
 * disabled looks. The library renders one hidden input (so `id`, `autoComplete` and the rest land
 * on a real control the label can point at) and the slots below draw the digits. */
function InputOTP({ className, containerClassName, ...props }: React.ComponentProps<typeof OTPInput>) {
  return (
    <OTPInput
      data-slot="input-otp"
      containerClassName={cn('group/input-otp flex items-center has-[:disabled]:opacity-50', containerClassName)}
      className={cn('disabled:cursor-not-allowed', className)}
      {...props}
    />
  )
}

function InputOTPGroup({ className, ...props }: React.ComponentProps<'div'>) {
  return <div data-slot="input-otp-group" className={cn('flex items-center', className)} {...props} />
}

function InputOTPSlot({ index, className, ...props }: React.ComponentProps<'div'> & { index: number }) {
  const context = React.useContext(OTPInputContext)
  const { char, hasFakeCaret, isActive } = context?.slots[index] ?? {}

  return (
    <div
      data-slot="input-otp-slot"
      data-active={isActive}
      className={cn(
        'relative flex h-9 w-9 items-center justify-center border-y border-r border-input text-sm shadow-xs transition-all outline-none first:rounded-l-md first:border-l last:rounded-r-md',
        'group-has-[[aria-invalid=true]]/input-otp:border-destructive group-has-[[aria-invalid=true]]/input-otp:ring-destructive/20 dark:group-has-[[aria-invalid=true]]/input-otp:ring-destructive/40',
        isActive && 'z-10 border-ring ring-[3px] ring-ring/50',
        className,
      )}
      {...props}
    >
      {char}
      {hasFakeCaret ? (
        // The blinking caret the library reports for the slot the hidden input rests in.
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="h-4 w-px animate-caret-blink bg-foreground duration-1000" />
        </div>
      ) : null}
    </div>
  )
}

export { InputOTP, InputOTPGroup, InputOTPSlot }
