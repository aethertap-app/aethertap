import { placeStyle, placed, type ArtWindow } from '@/lib/art-crop'
import { cn } from '@/lib/utils'

/** A card's art alone, for covers and thumbnails: the part of the picture a deck's owner chose, or the
 * art box of an MPC Autofill scan. `window` names the place, which may have a position of its own. */
export function ArtImg({
  src,
  className,
  window,
}: {
  src: string | null | undefined
  className?: string
  window?: ArtWindow
}) {
  if (!src) return null
  const art = placed(src)
  if (!art) return <img src={src} alt="" loading="lazy" className={className} />
  return (
    <span className={cn('[container-type:size] relative block overflow-hidden', className)}>
      <img src={art.src} alt="" loading="lazy" draggable={false} style={placeStyle(art, window)} />
    </span>
  )
}
