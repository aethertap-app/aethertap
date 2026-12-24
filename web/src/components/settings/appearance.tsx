import { Check, SunMoon } from 'lucide-react'
import { RadioGroup } from 'radix-ui'

import { Box } from '@/components/layout'
import { useMe } from '@/lib/api'
import { useSaveLook, type Look } from '@/lib/look'
import { cn } from '@/lib/utils'

const LOOKS: { value: Look; label: string }[] = [
  { value: 'dark', label: 'Dark' },
  { value: 'light', label: 'Light' },
  { value: 'device', label: 'Same as device' },
]

/** Dark, light or whatever the device wears, each shown as a small picture of the app. */
export function Appearance() {
  const me = useMe()
  const save = useSaveLook()
  return (
    <Box title="Theme" icon={SunMoon}>
      <RadioGroup.Root
        aria-label="Theme"
        value={me.data?.look ?? 'device'}
        onValueChange={(v) => save.mutate(v as Look)}
        className="grid grid-cols-3 gap-2 p-3 md:gap-4 md:p-4"
      >
        {LOOKS.map(({ value, label }) => (
          <RadioGroup.Item
            key={value}
            value={value}
            className="group flex min-w-0 flex-col gap-2 rounded-lg border-2 border-line-strong p-1.5 text-left outline-none hover:border-ink-faint focus-visible:ring-2 focus-visible:ring-ring data-[state=checked]:border-accent md:p-2.5"
          >
            <span
              aria-hidden
              className="relative block h-20 w-full overflow-hidden rounded-md border border-line md:h-29"
            >
              <Picture look={value === 'dark' ? 'dark' : 'light'} />
              {value === 'device' ? (
                <Picture look="dark" className="[clip-path:polygon(100%_0,100%_100%,0_100%)]" />
              ) : null}
            </span>
            <span className="flex w-full items-center gap-1.5 text-sm font-medium text-ink max-md:text-xs">
              {label}
              <Check
                aria-hidden
                className="ml-auto size-4 shrink-0 text-accent opacity-0 group-data-[state=checked]:opacity-100"
              />
            </span>
          </RadioGroup.Item>
        ))}
      </RadioGroup.Root>
    </Box>
  )
}

/** The app in small, in its own colours whatever the page around it wears. */
function Picture({ look, className }: { look: 'dark' | 'light'; className?: string }) {
  return (
    <span data-look={look} className={cn('absolute inset-0 flex bg-ground', className)}>
      <span className="w-1/4 border-r border-line bg-surface" />
      <span className="m-2 flex flex-1 flex-col gap-1.5 rounded-sm border border-line bg-surface p-2 md:m-3.5">
        <span className="h-1.5 w-3/4 rounded-full bg-ink-faint" />
        <span className="h-1.5 w-1/2 rounded-full bg-highlight" />
        <span className="mt-auto h-3 w-1/2 rounded-xs bg-accent" />
      </span>
    </span>
  )
}
