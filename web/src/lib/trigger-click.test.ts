import { describe, expect, it } from 'vitest'
import { pointInRect, swallowTriggerClick } from '@/lib/trigger-click'

describe('swallowTriggerClick', () => {
  it('eats the click only for a touch or pen tap on an open trigger', () => {
    const rect = { left: 0, top: 0, right: 100, bottom: 40 }
    // A finger or pen on the open trigger: the dismiss already closed it, the click would reopen.
    expect(swallowTriggerClick('touch', true, { x: 50, y: 20 }, rect)).toBe(true)
    expect(swallowTriggerClick('pen', true, { x: 0, y: 40 }, rect)).toBe(true)
    // A mouse toggles on pointerdown; its click must stay.
    expect(swallowTriggerClick('mouse', true, { x: 50, y: 20 }, rect)).toBe(false)
    // A closed trigger: the tap must open it.
    expect(swallowTriggerClick('touch', false, { x: 50, y: 20 }, rect)).toBe(false)
    // Outside the trigger: the tap belongs to whatever sits below.
    expect(swallowTriggerClick('touch', true, { x: 101, y: 20 }, rect)).toBe(false)
  })
})

describe('pointInRect', () => {
  it('counts the edges as inside and the space past them as outside', () => {
    const rect = { left: 0, top: 0, right: 100, bottom: 40 }
    expect(pointInRect({ x: 0, y: 0 }, rect)).toBe(true)
    expect(pointInRect({ x: 100, y: 40 }, rect)).toBe(true)
    expect(pointInRect({ x: -1, y: 20 }, rect)).toBe(false)
    expect(pointInRect({ x: 50, y: 41 }, rect)).toBe(false)
  })
})
