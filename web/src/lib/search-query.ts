/** The search page's filters and the Scryfall search syntax they make. */

export const COLOUR_MODES = [
  { value: '>=', label: 'Including' },
  { value: '=', label: 'Exactly' },
  { value: '<=', label: 'At most' },
] as const
export const COMPARE = ['=', '<', '<=', '>', '>='] as const

export interface Filters {
  name: string
  text: string
  type: string
  /** What the art shows, as Scryfall's art tags: forest, flower, animal. */
  vibe: string
  colours: string[]
  colourMode: (typeof COLOUR_MODES)[number]['value']
  commanders: boolean
  valueOp: (typeof COMPARE)[number]
  value: string
  rarity: string[]
  keywords: string[]
  /** A set's code, as Scryfall writes it. */
  set: string
  format: string
  gameChangers: boolean
  /** Cards spoiled for sets not out yet, and no reprints. */
  spoilers: boolean
}

export const EMPTY: Filters = {
  name: '',
  text: '',
  type: '',
  vibe: '',
  colours: [],
  colourMode: '>=',
  commanders: false,
  valueOp: '=',
  value: '',
  rarity: [],
  keywords: [],
  set: '',
  format: '',
  gameChangers: false,
  spoilers: false,
}

/** The filters behind Home's "All spoilers in Search". */
export const SPOILERS: Filters = { ...EMPTY, spoilers: true }

const quote = (s: string) => (/\s/.test(s) ? `"${s.replace(/"/g, '')}"` : s)

/** The colour list after one press in the Colours panel: C (colourless) and colours cannot be
 * picked together, so picking C lets the colours go, and picking a colour lets C go. */
export function toggleColour(current: string[], next: string[]): string[] {
  if (!next.includes('C')) return next
  return current.includes('C') ? next.filter((c) => c !== 'C') : ['C']
}

/** Scryfall's search syntax for the filters, as its own advanced search writes it. */
export function toQuery(f: Filters): string {
  const parts: string[] = []
  if (f.name.trim()) parts.push(f.name.trim())
  if (f.text.trim()) parts.push(`o:${quote(f.text.trim())}`)
  for (const word of f.type.trim().split(/\s+/).filter(Boolean)) parts.push(`t:${word}`)
  for (const word of f.vibe
    .toLowerCase()
    .split(/[\s,]+/)
    .filter(Boolean))
    parts.push(`art:${word}`)
  // For commanders the colours that count are the colour identity.
  if (f.commanders) parts.push('is:commander')
  // C means a card has no colour at all: it can never share a term with colours, which Scryfall
  // drops. The panel keeps the two apart too (toggleColour), so a mixed list only comes from filters
  // made by hand; there C goes and the colours stay.
  const colours = f.colours.filter((c) => c !== 'C')
  if (colours.length) {
    parts.push(`${f.commanders ? 'id' : 'c'}${f.colourMode}${colours.join('')}`)
    // A card of these colours is none of the others; for commanders the identity covers the whole
    // card, so no exclusions there. "Including" needs none: c>= adds nothing to exclude.
    if (!f.commanders && f.colourMode !== '>=') for (const c of 'WUBRG') if (!colours.includes(c)) parts.push(`-c:${c}`)
  } else if (f.colours.length)
    // C alone: c>=C would match every card, so colourless also rules out any coloured card.
    parts.push(f.commanders ? 'id=C' : 'c=C -c>=1')
  if (f.value.trim() && Number.isFinite(Number(f.value))) parts.push(`mv${f.valueOp}${Number(f.value)}`)
  if (f.rarity.length === 1) parts.push(`r:${f.rarity[0]}`)
  if (f.rarity.length > 1) parts.push(`(${f.rarity.map((r) => `r:${r}`).join(' or ')})`)
  for (const k of f.keywords) parts.push(`kw:${quote(k.toLowerCase())}`)
  if (f.set.trim()) parts.push(`e:${f.set.trim().toLowerCase()}`)
  if (f.format) parts.push(`f:${f.format}`)
  if (f.gameChangers) parts.push('is:gamechanger')
  if (f.spoilers) parts.push('date>today', 'not:reprint')
  return parts.join(' ')
}
