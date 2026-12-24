import { useState } from 'react'

import { Mark } from '@/components/aethertap'
import { cn } from '@/lib/utils'

/** A story's picture over the mark, which stays when the outlet's picture cannot be had. */
export function StoryPicture({ src, className }: { src: string; className?: string }) {
  const [failed, setFailed] = useState(false)
  return (
    <span aria-hidden className={cn('relative grid place-items-center overflow-hidden bg-raised', className)}>
      <Mark className="size-16 text-line-strong" />
      {failed ? null : (
        <img
          src={src}
          alt=""
          loading="lazy"
          onError={() => setFailed(true)}
          // A picture of a pixel or two is a tracker, not part of the story.
          onLoad={(e) => e.currentTarget.naturalWidth <= 2 && setFailed(true)}
          className="absolute inset-0 size-full object-cover"
        />
      )}
    </span>
  )
}

/** On a story its outlet files as satire. */
export function StoryTag({ className }: { className?: string }) {
  return (
    <span
      className={cn(
        'inline-flex h-5 items-center rounded border border-line-strong bg-raised px-1.5 align-middle text-2xs font-medium text-ink-dim',
        className,
      )}
    >
      Satire
    </span>
  )
}
