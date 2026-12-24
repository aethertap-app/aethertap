/** The glyph of each counter kind: Magic's own from the Mana font where it has one,
 * else the lucide icon the table has always used. Every kind is in exactly one of the two. */

import { Beaker, Droplets, Gem, Pencil, Star, Utensils, type LucideIcon } from 'lucide-react'

import type { CounterKind } from '@/lib/game'
import type { ManaGlyphName } from '@/lib/mana-glyphs'

export const COUNTER_GLYPHS: Partial<Record<CounterKind, ManaGlyphName>> = {
  poison: 'poison',
  tax: 'commander',
  energy: 'energy',
  rad: 'rad',
  clue: 'clue',
  acorn: 'acorn',
  shield: 'shield',
  stun: 'stun',
}

export const COUNTER_ICONS: Partial<Record<CounterKind, LucideIcon>> = {
  experience: Star,
  treasure: Gem,
  food: Utensils,
  blood: Droplets,
  oil: Beaker,
  custom: Pencil,
}
