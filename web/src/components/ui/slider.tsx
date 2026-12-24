import * as React from 'react'
import { Slider as SliderPrimitive } from 'radix-ui'

import { cn } from '@/lib/utils'

/** One value along a line. Its thumb takes the label, for that is what a screen reader reaches. */
function Slider({
  className,
  'aria-label': label,
  ...props
}: React.ComponentProps<typeof SliderPrimitive.Root> & { 'aria-label': string }) {
  return (
    <SliderPrimitive.Root
      data-slot="slider"
      className={cn(
        'relative flex h-8 w-full touch-none items-center select-none data-[disabled]:opacity-50 max-md:h-11 pointer-coarse:h-11',
        className,
      )}
      {...props}
    >
      <SliderPrimitive.Track
        data-slot="slider-track"
        className="relative h-1.5 w-full grow overflow-hidden rounded-full bg-line-strong"
      >
        <SliderPrimitive.Range data-slot="slider-range" className="absolute h-full bg-primary" />
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb
        data-slot="slider-thumb"
        aria-label={label}
        className="block size-4 shrink-0 rounded-full border border-primary bg-ink shadow-sm ring-ring/50 transition-[box-shadow] hover:ring-4 focus-visible:ring-4 focus-visible:outline-hidden"
      />
    </SliderPrimitive.Root>
  )
}

export { Slider }
