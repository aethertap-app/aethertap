/** A Magic card is 63 mm wide and 88 mm tall. */
const CARD_HEIGHT_RATIO = 88 / 63

/** Corner rounding shared with the card tiles. */
const CARD_RADIUS = 'rounded-[4.75%/3.5%]'

/** Pixels off the left and top edges where the drag image is parked while it is set. */
const OFF_SCREEN = '-9999px'

/**
 * Where the pointer sits inside a `width`-pixel card picture, clamped to the picture;
 * the picture's centre when no grab point is given.
 */
export function dragImageOffset(width: number, grab?: { x: number; y: number }): { x: number; y: number } {
  const height = width * CARD_HEIGHT_RATIO
  const clamp = (v: number, max: number) => Math.min(Math.max(v, 0), max)
  return {
    x: clamp(grab?.x ?? width / 2, width),
    y: clamp(grab?.y ?? height / 2, height),
  }
}

/**
 * Show a card-shaped picture of `src` under the pointer while dragging, in place of the
 * browser's snapshot. `grab` is the pointer's position inside the picture in CSS pixels;
 * the picture's centre when not given. Does nothing when there is no `src`.
 */
export function setCardDragImage(
  e: React.DragEvent,
  src: string | undefined,
  width: number,
  grab?: { x: number; y: number },
) {
  if (!src) return
  const img = document.createElement('img')
  img.src = src
  img.alt = ''
  img.className = CARD_RADIUS
  img.style.position = 'fixed'
  img.style.left = OFF_SCREEN
  img.style.top = OFF_SCREEN
  img.style.width = `${width}px`
  img.style.height = `${width * CARD_HEIGHT_RATIO}px`
  img.style.pointerEvents = 'none'
  document.body.appendChild(img)
  if (!img.complete || img.naturalWidth === 0) {
    // Chrome only draws an already-loaded picture; let the browser's own drag image stand,
    // and warm the cache so the next drag has the picture.
    img.remove()
    new Image().src = src
    return
  }
  const { x, y } = dragImageOffset(width, grab)
  e.dataTransfer.setDragImage(img, x, y)
  requestAnimationFrame(() => img.remove())
}
