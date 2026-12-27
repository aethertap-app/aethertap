import { describe, expect, it } from 'vitest'

import {
  FRAME,
  crop,
  placed,
  placeStyle,
  readArt,
  spotOf,
  startCrop,
  writeArt,
  zoom,
  type Placed,
} from '@/lib/art-crop'

const art: Placed = {
  src: '/img/mpc/abc?w=1200',
  ...startCrop('/img/mpc/abc?w=1200', 1.4),
  at: {},
  card: null,
}

describe('a deck art address', () => {
  it('carries the placement and gives it back', () => {
    const own = { ...art, x: 0.1, y: 0.2, w: 0.5, h: 0.25, at: { seat: { x: 0.4, y: 0.3 } }, card: 'c-1' }
    expect(writeArt(own)).toBe('/img/mpc/abc?w=1200#crop=0.1,0.2,0.5,0.25;seat=0.4,0.3;card=c-1')
    expect(readArt(writeArt(own))).toEqual(own)
  })

  it('has no placement when there is none or it does not parse', () => {
    for (const bad of [null, '', '/img/mpc/a', '/img/mpc/a#crop=1,2', '/img/mpc/a#crop=0,0,0,0', '/img/mpc/a#x'])
      expect(readArt(bad)).toBeNull()
  })
})

describe('the frame', () => {
  it('keeps the art box its shape on any picture', () => {
    for (const ratio of [1.36, 1.4, 680 / 488]) {
      const { w, h } = startCrop('/img/scryfall/large/a.jpg', ratio)
      expect(w / (h * ratio)).toBeCloseTo(FRAME)
    }
  })

  it('never leaves the picture', () => {
    const far = crop(art, { x: 9, y: -9 })
    expect(far.x + far.w).toBeCloseTo(1)
    expect(far.y).toBe(0)
    expect(zoom(art, 5).w).toBe(1)
  })

  it('zooms round its middle and keeps its shape', () => {
    const near = zoom(art, art.w / 2)
    expect(near.x + near.w / 2).toBeCloseTo(art.x + art.w / 2)
    expect(near.y + near.h / 2).toBeCloseTo(art.y + art.h / 2)
    expect(near.w / near.h).toBeCloseTo(art.w / art.h)
  })
})

it('a window follows the frame until it has a spot of its own', () => {
  const moved = { ...art, at: { seat: { x: 0.5, y: 0.9 } } }
  expect(spotOf(moved, 'seat')).toEqual({ x: 0.5, y: 0.9 })
  expect(spotOf(moved, 'list')).toEqual(spotOf(art, 'list'))
  expect(spotOf(crop(moved, { x: 0 }), 'seat')).toEqual({ x: 0.5, y: 0.9 })
})

it('a window looks above the frame only once it is moved there', () => {
  expect(placeStyle(art, 'home').top).toContain(`* ${-art.y})`)
  expect(placeStyle({ ...art, at: { home: { x: 0.5, y: 0.1 } } }, 'home').top).not.toContain(`* ${-art.y})`)
})

it('a scan is cut to its art, art alone is left as it is', () => {
  expect(placed('/img/mpc/abc?w=600')?.w).toBeLessThan(0.8)
  // The picture's ending may be on the address or off; both are a scan.
  expect(placed('/img/mpc/abc.jpg?w=600')?.w).toBeLessThan(0.8)
  expect(placed('/img/scryfall/art_crop/a.jpg')).toBeNull()
})
