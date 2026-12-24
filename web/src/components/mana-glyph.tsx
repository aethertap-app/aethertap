import { MANA_GLYPHS, type ManaGlyphName } from '@/lib/mana-glyphs'
import { cn } from '@/lib/utils'

/** One of the table's glyphs from the Mana font, in the text's colour, inside a square box. */
export function ManaGlyph({
  name,
  className,
  style,
}: {
  name: ManaGlyphName
  className?: string
  style?: React.CSSProperties
}) {
  const glyph = MANA_GLYPHS[name]
  return (
    <svg viewBox={glyph.box} fill="currentColor" aria-hidden className={cn('shrink-0', className)} style={style}>
      <path d={glyph.d} />
    </svg>
  )
}
