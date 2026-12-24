import { InputOTP, InputOTPGroup, InputOTPSlot } from '@/components/ui/input-otp'
import { cleanCode, codePattern } from '@/lib/code'

/** The 6 digits of an authenticator app, one large box each, across the whole width. */
export function CodeField({
  id,
  value,
  onChange,
  autoFocus,
}: {
  id: string
  value: string
  onChange: (code: string) => void
  autoFocus?: boolean
}) {
  return (
    // The pattern lets a short code through while it is typed and drops anything else; the paste
    // cleaner keeps a copied code's digits only.
    <InputOTP
      id={id}
      maxLength={6}
      inputMode="numeric"
      autoComplete="one-time-code"
      pattern={codePattern}
      pasteTransformer={cleanCode}
      autoFocus={autoFocus}
      containerClassName="w-full"
      value={value}
      onChange={onChange}
    >
      <InputOTPGroup className="w-full gap-2 sm:gap-2.5">
        {Array.from({ length: 6 }, (_, index) => (
          <InputOTPSlot
            key={index}
            index={index}
            className="h-14 w-auto min-w-0 flex-1 rounded-md border bg-popover text-2xl font-medium first:rounded-md last:rounded-md sm:h-16"
          />
        ))}
      </InputOTPGroup>
    </InputOTP>
  )
}
