import { expect, test } from 'vitest'

import { isLight } from './look'

test('a chosen look wins over the device, and without one the device decides', () => {
  expect(isLight('light', true)).toBe(true)
  expect(isLight('dark', false)).toBe(false)
  for (const none of ['device', null] as const) {
    expect(isLight(none, true)).toBe(false)
    expect(isLight(none, false)).toBe(true)
  }
})
