import type { CSSProperties } from 'react'

import { CARD_H, CARD_W, MPC_BLEED } from '@/lib/sheet'

/** The shape of the art box on a card, width over height: what Scryfall's art crop shows. */
export const FRAME = 52.4 / 38.4

/** The places a deck's art shows in, each with its own position once the owner moves it there. */
export const WINDOWS = ['list', 'page', 'home', 'seat'] as const
export type ArtWindow = (typeof WINDOWS)[number]

export interface Spot {
  x: number
  y: number
}

/** A deck's chosen art: a whole card picture, the part of it that shows, and where a window looks
 * instead. Every number is a share of the picture's own width or height. */
export interface Placed {
  src: string
  x: number
  y: number
  w: number
  h: number
  at: Partial<Record<ArtWindow, Spot>>
  /** The Scryfall id of the deck's card the art was looked up for, to open the picker on it. */
  card: string | null
}

const share = (n: number) => Number(Math.min(1, Math.max(0, n)).toFixed(4))
const numbers = (text: string | undefined, count: number) => {
  const all = (text ?? '').split(',').map(Number)
  return all.length === count && all.every((n) => n >= 0 && n <= 1) ? all : null
}

/** The address a chosen art travels as: the picture's own, with its placement after the #, which
 * never reaches a server, so whatever does not know it still shows the picture. */
export function writeArt(art: Placed): string {
  const parts = [`crop=${[art.x, art.y, art.w, art.h].map(share).join(',')}`]
  for (const window of WINDOWS) {
    const spot = art.at[window]
    if (spot) parts.push(`${window}=${share(spot.x)},${share(spot.y)}`)
  }
  if (art.card) parts.push(`card=${art.card}`)
  return `${art.src}#${parts.join(';')}`
}

/** The placement in an art's address; null when it has none. */
export function readArt(address: string | null | undefined): Placed | null {
  const [src, placement] = (address ?? '').split('#')
  if (!src || !placement) return null
  const parts = new Map(placement.split(';').map((p) => p.split('=') as [string, string]))
  const [x, y, w, h] = numbers(parts.get('crop'), 4) ?? []
  if (x === undefined || y === undefined || !w || !h) return null
  const at: Placed['at'] = {}
  for (const window of WINDOWS) {
    const spot = numbers(parts.get(window), 2)
    if (spot) at[window] = { x: spot[0] ?? 0, y: spot[1] ?? 0 }
  }
  return { src, x, y, w, h, at, card: parts.get('card') ?? null }
}

/** Whether a picture is a whole MPC Autofill scan rather than art alone. */
const isScan = (src: string) => src.startsWith('/img/mpc/')

/** The art's box on a picture of `ratio`, its height over its width, before anyone moves it. A scan
 * carries its bleed, and is cut a little inside the box: not every frame is as wide as Scryfall's. */
export function startCrop(src: string, ratio: number): Pick<Placed, 'x' | 'y' | 'w' | 'h'> {
  const scan = isScan(src)
  const [across, down] = scan ? [CARD_W + 2 * MPC_BLEED, CARD_H + 2 * MPC_BLEED] : [CARD_W, CARD_H]
  const [bleed, inset] = scan ? [MPC_BLEED, 1] : [0, 0]
  const w = (52.4 - 2 * inset) / across
  return { x: (bleed + 5.3 + inset) / across, y: (bleed + 10.1 + inset) / down, w, h: w / (FRAME * ratio) }
}

/** The frame a share `w` of the picture wide, moved to `x`, `y` and kept on the picture. */
export function crop(art: Placed, next: Partial<Pick<Placed, 'x' | 'y' | 'w'>>): Placed {
  // The frame's shape is fixed, so its height follows its width, and neither passes the picture's.
  const tall = art.h / art.w
  const w = Math.min(1, 1 / tall, Math.max(MIN_W, next.w ?? art.w))
  const h = w * tall
  return {
    ...art,
    w,
    h,
    x: Math.min(1 - w, Math.max(0, next.x ?? art.x)),
    y: Math.min(1 - h, Math.max(0, next.y ?? art.y)),
  }
}

/** The closest zoom: a quarter of the picture's width. */
export const MIN_W = 0.25

/** The frame zoomed round its own middle. */
export function zoom(art: Placed, w: number): Placed {
  const next = crop(art, { w })
  return crop(next, { x: art.x + (art.w - next.w) / 2, y: art.y + (art.h - next.h) / 2 })
}

/** Where a window looks: its own spot once moved, else the frame's middle. The wide ones look a
 * little above it, where faces are. */
export function spotOf(art: Placed, window?: ArtWindow): Spot {
  const own = window && art.at[window]
  const wide = window === 'page' || window === 'home'
  return own ?? { x: art.x + art.w / 2, y: art.y + art.h * (wide ? 0.36 : 0.5) }
}

/** How the picture lies in a box that is a size container: large enough that the frame fills the box,
 * its spot in the middle, and never past its own edge. Plain CSS, so it follows any box. */
export function placeStyle(art: Placed, window?: ArtWindow): CSSProperties {
  const spot = spotOf(art, window)
  const width = `(max(100cqw, ${FRAME * 100}cqh) / ${art.w})`
  // The frame's shape tells the picture's: no need to wait for it to load.
  const height = `(${width} * ${art.w / (art.h * FRAME)})`
  const middle = `50cqh - ${height} * ${spot.y}`
  // Until it is moved there, a window never looks above the frame, however tall its box.
  const top = window && art.at[window] ? middle : `min(${middle}, ${height} * ${-art.y})`
  return {
    position: 'absolute',
    maxWidth: 'none',
    width: `calc${width}`,
    left: `clamp(100cqw - ${width}, 50cqw - ${width} * ${spot.x}, 0px)`,
    top: `clamp(100cqh - ${height}, ${top}, 0px)`,
  }
}

/** Art as it is to be drawn: the owner's placement, a scan's art box, or null for a picture that is
 * art alone already. */
export function placed(src: string): Placed | null {
  const chosen = readArt(src)
  if (chosen) return chosen
  // A scan as MPC Autofill asks for it: the card and its bleed.
  return isScan(src)
    ? { src, ...startCrop(src, (CARD_H + 2 * MPC_BLEED) / (CARD_W + 2 * MPC_BLEED)), at: {}, card: null }
    : null
}

/** A Scryfall card picture's art alone; any other picture as it is. */
export const artOf = (src: string | null) => src?.replace('/img/scryfall/normal/', '/img/scryfall/art_crop/') ?? null

/** A Scryfall card picture at its large size; any other picture as it is. */
export const large = (src: string | null) => src?.replace('/img/scryfall/normal/', '/img/scryfall/large/') ?? null
