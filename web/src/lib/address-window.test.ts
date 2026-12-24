import { describe, expect, it } from 'vitest'

import { closeWay } from '@/lib/address-window'

describe('closeWay', () => {
  it('steps back over the entry when the address carries the mark', () => {
    expect(closeWay(true, 'key-1', null)).toBe('back')
  })
  it('takes the parameter out in place when there is no mark', () => {
    expect(closeWay(false, 'key-1', null)).toBe('replace')
  })
  it('does nothing when this entry was already closed', () => {
    expect(closeWay(true, 'key-1', 'key-1')).toBe('none')
    expect(closeWay(false, 'key-1', 'key-1')).toBe('none')
  })
  it('steps over another entry even after one was closed', () => {
    expect(closeWay(true, 'key-2', 'key-1')).toBe('back')
  })
})
