/** One counter's glyph, as the tiles, the counter window and the Playing now cards draw it: Magic's own
 * from the Mana font where it has one, a lucide icon where it has none, and the pencil for a counter the
 * player named. */

import { ManaGlyph } from '@/components/mana-glyph'
import { COUNTER_GLYPHS, COUNTER_ICONS } from '@/lib/counter-icons'
import type { CounterKind } from '@/lib/game'

export function CounterGlyph({ kind, size }: { kind: CounterKind; size: string }) {
  const glyph = COUNTER_GLYPHS[kind]
  if (glyph) return <ManaGlyph name={glyph} style={{ width: size, height: size }} />
  const Icon = COUNTER_ICONS[kind]
  return Icon ? <Icon aria-hidden className="shrink-0 text-current" style={{ width: size, height: size }} /> : null
}
