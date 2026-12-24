import { describe, expect, it } from 'vitest'

import { colourHex, nameColour, seatPalette, spreadSeatColours } from '@/lib/players'

/** The hue in degrees of a #rrggbb hex, as the production code reads it, for the tests below. */
function hue(hex: string): number {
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

/** How far apart two hues are round the wheel, 0 to 180. */
function gap(a: number, b: number): number {
  const d = Math.abs(a - b) % 360
  return d > 180 ? 360 - d : d
}

describe('nameColour', () => {
  it('gives the same name the same colour', () => {
    expect(nameColour('Bren')).toBe(nameColour('Bren'))
  })
  it('ignores case and surrounding spaces', () => {
    expect(nameColour('  Bren  ')).toBe(nameColour('bren'))
    expect(nameColour('TAVY')).toBe(nameColour('tavy'))
  })
  it('gives each of twenty names its own colour, those that differ in one last letter too', () => {
    const names = ['Bren', 'Tavy', 'dana', 'gus', 'ana', 'ben', 'cal', 'dee', 'eli', 'fin']
    const alike = Array.from({ length: 10 }, (_, i) => `anna${i}`)
    expect(new Set([...names, ...alike].map(nameColour)).size).toBe(20)
    // Two letters apart used to be two degrees apart.
    expect(gap(hue(nameColour('anna1')), hue(nameColour('anna3')))).toBeGreaterThan(20)
  })
  it('is always a #rrggbb hex', () => {
    for (const name of ['Bren', 'Tavy', 'a', 'zz', 'Ana del Valle', '']) {
      expect(nameColour(name)).toMatch(/^#[0-9A-F]{6}$/)
    }
  })
})

describe('seatPalette', () => {
  it('draws a guest from their name whatever colour the game kept, and a dealt colour as it is', () => {
    const seats = [
      { name: 'Player 1', colour: 'crimson' },
      { name: 'anna1', colour: '#123456' },
    ]
    expect(seatPalette(seats)).toEqual([colourHex('crimson'), nameColour('anna1')])
  })
})

describe('spreadSeatColours', () => {
  it('leaves colours that sit far apart exactly as they are', () => {
    // Crimson (red) and teal (cyan) are far apart in hue, so neither moves.
    expect(spreadSeatColours(['crimson', 'teal'])).toEqual([colourHex('crimson'), colourHex('teal')])
  })
  it('moves a colour that sits close to an earlier one, past 30 degrees', () => {
    // Sky and slate are both near 213 degrees, so the later one moves.
    const out = spreadSeatColours(['sky', 'slate'])
    expect(out[0]).toBe(colourHex('sky'))
    expect(out[1]).not.toBe(colourHex('slate'))
    expect(gap(hue(out[0] ?? ''), hue(out[1] ?? ''))).toBeGreaterThanOrEqual(30)
  })
  it('keeps a whole table at least 30 degrees apart', () => {
    const out = spreadSeatColours(['sky', 'slate', 'amber', 'sand', 'crimson', 'rose'])
    for (let i = 0; i < out.length; i++) {
      for (let j = i + 1; j < out.length; j++) {
        expect(gap(hue(out[i] ?? ''), hue(out[j] ?? ''))).toBeGreaterThanOrEqual(30)
      }
    }
  })
  it('is deterministic, and takes a hex or a key', () => {
    const colours = ['slate', '#6749AB', '#5B49AB']
    expect(spreadSeatColours(colours)).toEqual(spreadSeatColours(colours))
    // A key and its own hex are the same colour, so they spread the same.
    expect(spreadSeatColours(['slate'])).toEqual(spreadSeatColours([colourHex('slate')]))
  })
})
