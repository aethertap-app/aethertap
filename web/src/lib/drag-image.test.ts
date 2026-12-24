import { describe, expect, it } from 'vitest'

import { dragImageOffset } from '@/lib/drag-image'

const WIDTH = 120
const HEIGHT = (WIDTH * 88) / 63

describe('dragImageOffset', () => {
  it('puts the pointer at the picture centre when no grab is given', () => {
    expect(dragImageOffset(WIDTH)).toEqual({ x: WIDTH / 2, y: HEIGHT / 2 })
  })

  it('uses the grab point inside the picture', () => {
    expect(dragImageOffset(WIDTH, { x: 10, y: 20 })).toEqual({ x: 10, y: 20 })
  })

  it('clamps a grab point outside the picture to its edges', () => {
    expect(dragImageOffset(WIDTH, { x: -5, y: HEIGHT + 50 })).toEqual({ x: 0, y: HEIGHT })
    expect(dragImageOffset(WIDTH, { x: WIDTH + 50, y: -1 })).toEqual({ x: WIDTH, y: 0 })
  })
})
