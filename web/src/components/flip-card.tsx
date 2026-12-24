import { Repeat2 } from 'lucide-react'
import { useState } from 'react'

import { Tip } from '@/components/layout'
import { cn } from '@/lib/utils'

/**
 * A card's picture with everything a page draws over it, inside the button that opens the card.
 * A double faced card (a `back` picture) turns over in 3D when its badge is pressed. The badge is
 * a sibling of that button, never inside it: a button inside a button is invalid HTML.
 */
export function CardPicture({
  front,
  back,
  alt,
  className,
  imgClassName,
  onOpen,
  buttonProps,
  children,
}: {
  front: string | null
  back: string | null
  alt: string
  /** Classes for the root, such as shrinking it to the picture's own width. */
  className?: string
  /** Classes for each face's `<img>`: the size, rounding and border of the picture. */
  imgClassName?: string
  onOpen?: () => void
  /** Spread onto the opening button, so a page can replace its onClick and add role or aria. */
  buttonProps?: React.HTMLAttributes<HTMLElement>
  children?: React.ReactNode
}) {
  // Turns are counted so the card always turns the same way, as a real card is turned over.
  const [turns, setTurns] = useState(0)
  const flipped = turns % 2 === 1
  const body = (
    <>
      {!front ? (
        <div className="aspect-[63/88] w-full rounded-card bg-raised" />
      ) : back ? (
        <div className="w-full [perspective:1200px]">
          <div
            className={cn(
              'relative w-full transition-transform duration-[650ms] ease-[var(--ease-out)] [transform-style:preserve-3d] motion-reduce:transition-none',
            )}
            style={{ transform: `rotateY(${turns * 180}deg)` }}
          >
            {/* The face not shown is hidden from screen readers, so the name is heard once.
                The amber ring marks the double faced card; a page's ring in imgClassName comes
                later, so it wins, as a deck selection's accent ring must. */}
            <img
              src={front}
              alt={alt}
              loading="lazy"
              aria-hidden={flipped ? true : undefined}
              className={cn('ring-2 ring-wait [backface-visibility:hidden]', imgClassName)}
            />
            <img
              src={back}
              alt={alt}
              loading="lazy"
              aria-hidden={flipped ? undefined : true}
              className={cn(
                'absolute inset-0 [transform:rotateY(180deg)] ring-2 ring-wait [backface-visibility:hidden]',
                imgClassName,
              )}
            />
          </div>
        </div>
      ) : (
        <img src={front} alt={alt} loading="lazy" className={imgClassName} />
      )}
      {children}
    </>
  )
  return (
    <div className={cn('relative', className)}>
      {onOpen || buttonProps?.onClick ? (
        <button type="button" onClick={onOpen} {...buttonProps}>
          {body}
        </button>
      ) : (
        // Nothing to open: a plain div, so the keyboard never lands on an empty button.
        <div {...buttonProps}>{body}</div>
      )}
      {front && back ? (
        <button
          type="button"
          aria-label={flipped ? `Show the front of ${alt}` : `Show the back of ${alt}`}
          className="absolute top-1 right-1 flex cursor-pointer items-center gap-1 rounded bg-wait px-1.5 py-0.5 text-2xs font-semibold text-surface"
          onClick={(e) => {
            // The badge turns the card over only: it never opens the card or ticks it.
            e.stopPropagation()
            setTurns((t) => t + 1)
          }}
        >
          <Repeat2 className="size-3" />
          {flipped ? 'Back' : 'Front'}
        </button>
      ) : null}
    </div>
  )
}

/** The amber mark for a double faced card where no picture can show. */
export function TwoFaced({ className, tip = true }: { className?: string; tip?: boolean }) {
  const icon = <Repeat2 role="img" aria-label="Double-faced" className={cn('size-3.5 shrink-0 text-wait', className)} />
  return tip ? <Tip content="Double-faced">{icon}</Tip> : icon
}
