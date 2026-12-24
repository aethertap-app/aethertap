import { ManaSymbol } from '@/components/mana'
import { CounterGlyph } from '@/lib/counter-glyph'
import type { Seat } from '@/lib/game'
import type { TileSel } from '@/lib/game-table'
import { colourHex } from '@/lib/players'

/** What one counter on a tile looks like: its glyph, a mana symbol, or for commander damage a disc in
 * the dealing player's colour, lettered where that player leads with two commanders. */
export function SelGlyph({
  seats,
  sel,
  palette,
  size,
}: {
  seats: readonly Seat[]
  sel: TileSel
  palette: readonly string[]
  size: string
}) {
  if (sel.kind === 'pool') {
    return (
      <span className="inline-flex shrink-0" style={{ width: size, height: size }}>
        <ManaSymbol symbol={`{${sel.color}}`} className="size-full" />
      </span>
    )
  }
  if (sel.kind === 'damage') {
    const from = seats[sel.from]
    return (
      <span
        aria-hidden
        className="grid shrink-0 place-items-center rounded-full font-sans text-2xs leading-none font-bold text-ink"
        style={{ width: size, height: size, backgroundColor: palette[sel.from] ?? colourHex(from?.colour ?? 'slate') }}
      >
        {from && from.commanders.length > 1 ? from.commanders[sel.commander]?.charAt(0) : null}
      </span>
    )
  }
  return <CounterGlyph kind={sel.counter} size={size} />
}
