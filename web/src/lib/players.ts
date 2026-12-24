import { useQuery } from '@tanstack/react-query'

import { api } from '@/lib/api'

/** The eight fixed player colours, muted for the dark plum page. The key is what is stored, never
 * the hex. */
export type PlayerColour = 'crimson' | 'amber' | 'moss' | 'teal' | 'sky' | 'rose' | 'slate' | 'sand'

export const PLAYER_COLOURS: readonly { key: PlayerColour; label: string; hex: string }[] = [
  { key: 'crimson', label: 'Crimson', hex: '#B23A48' },
  { key: 'amber', label: 'Amber', hex: '#C98A2B' },
  { key: 'moss', label: 'Moss', hex: '#5E8C4A' },
  { key: 'teal', label: 'Teal', hex: '#2E8C8C' },
  { key: 'sky', label: 'Sky', hex: '#3D7CC9' },
  { key: 'rose', label: 'Rose', hex: '#C2577F' },
  { key: 'slate', label: 'Slate', hex: '#6B7A8F' },
  { key: 'sand', label: 'Sand', hex: '#A68A64' },
]

/** A seat's colour: one of the eight keys, or the #rrggbb hex a guest's name gives. */
export type SeatColour = PlayerColour | (string & {})

/** The hex a seat's colour draws: a #rrggbb as it is, a key as its player colour. */
export function colourHex(colour: PlayerColour | string): string {
  if (colour.startsWith('#')) return colour
  return PLAYER_COLOURS.find((c) => c.key === colour)?.hex ?? '#6B7A8F'
}

/** The hue in degrees of a #rrggbb colour, 0 to under 360. */
function hueOf(hex: string): number {
  const r = parseInt(hex.slice(1, 3), 16) / 255
  const g = parseInt(hex.slice(3, 5), 16) / 255
  const b = parseInt(hex.slice(5, 7), 16) / 255
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  const d = max - min
  if (d === 0) return 0
  let h: number
  if (max === r) h = ((g - b) / d) % 6
  else if (max === g) h = (b - r) / d + 2
  else h = (r - g) / d + 4
  return (Math.round(h * 60) + 360) % 360
}

/** How far apart two hues are round the wheel, in degrees, 0 to 180. */
function hueGap(a: number, b: number): number {
  const d = Math.abs(a - b) % 360
  return d > 180 ? 360 - d : d
}

/** An HSL colour as a #rrggbb hex, the saturation and lightness in percent. */
function hslToHex(h: number, s: number, l: number): string {
  const sn = s / 100
  const ln = l / 100
  const a = sn * Math.min(ln, 1 - ln)
  const channel = (n: number) => {
    const k = (n + h / 30) % 12
    return ln - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1)))
  }
  const part = (x: number) =>
    Math.round(255 * x)
      .toString(16)
      .padStart(2, '0')
      .toUpperCase()
  return `#${part(channel(0))}${part(channel(8))}${part(channel(4))}`
}

/** The muted saturation and lightness the eight player colours sit at, for a colour that moves. */
const GUEST_SATURATION = 40
const GUEST_LIGHTNESS = 48

/** The strengths and lightnesses a name's colour is drawn at. Hues alone look the same too soon; three
 * of each make eight random names share a look-alike pair one time in seven, not three in four. */
const NAME_SATURATIONS = [30, 45, 60]
const NAME_LIGHTNESSES = [44, 54, 64]

/** A player's colour from their name: a stable hash of the trimmed, lowercased name to a hue, a
 * saturation and a lightness. The same name always gives the same colour; case and surrounding
 * spaces do not matter. */
export function nameColour(name: string): string {
  const key = name.trim().toLowerCase()
  let hash = 2166136261
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  // Stirred once more: without it names that differ only in their last letter land on one hue.
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b)
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35)
  hash = (hash ^ (hash >>> 16)) >>> 0
  return hslToHex(hash % 360, NAME_SATURATIONS[(hash >>> 10) % 3]!, NAME_LIGHTNESSES[(hash >>> 20) % 3]!)
}

/** A seat's colour before the table is spread: a dealt key as it is, and a guest's always from their
 * name again, so a game kept from before the colours changed shows the new one. */
const seatColour = (seat: { name: string; colour: string }) =>
  seat.colour.startsWith('#') ? nameColour(seat.name) : seat.colour

/** The colours a game's seats draw. */
export const seatPalette = (seats: readonly { name: string; colour: string }[]) =>
  spreadSeatColours(seats.map(seatColour))

/** The colours a table's seats draw, spread so no two sit closer than 30 degrees of hue: a colour
 * that close to one already kept moves 40 degrees round, and on again while it is still close. A
 * key resolves to its hex; a colour that moves is drawn at the muted player colour. The order is
 * the seats', so the later of two close seats is the one that moves. */
export function spreadSeatColours(colours: readonly string[]): string[] {
  const kept: number[] = []
  return colours.map((colour) => {
    const hex = colourHex(colour)
    const hue = hueOf(hex)
    if (!kept.some((h) => hueGap(h, hue) < 30)) {
      kept.push(hue)
      return hex
    }
    let moved = hue
    for (let i = 0; i < 9 && kept.some((h) => hueGap(h, moved) < 30); i++) moved = (moved + 40) % 360
    kept.push(moved)
    return hslToHex(moved, GUEST_SATURATION, GUEST_LIGHTNESS)
  })
}

/** One of the instance's users, as the Games page lists them; users are not edited there. */
export interface UserBrief {
  id: number
  username: string
}

export interface Players {
  users: UserBrief[]
}

export const PLAYERS = ['players'] as const

export function usePlayers() {
  return useQuery({ queryKey: PLAYERS, queryFn: () => api<Players>('/api/players') })
}
