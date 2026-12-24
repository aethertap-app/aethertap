import { describe, expect, it } from 'vitest'

import { starPath } from '@/lib/mark'

describe('the mark star', () => {
  it('starts at its first point and closes with four arcs', () => {
    const d = starPath(10, 10, 5)
    expect(d.startsWith('M15 10')).toBe(true)
    expect(d.match(/A/g)).toHaveLength(4)
    expect(d.endsWith('10 10Z') || d.endsWith('15 10Z')).toBe(true)
  })
  it('turns its points with the turn given', () => {
    expect(starPath(0, 0, 10, -90).startsWith('M0 -10')).toBe(true)
  })
})
