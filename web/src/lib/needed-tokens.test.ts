import { expect, it } from 'vitest'

import { fromText } from '@/lib/needed-tokens'

it('names up to three makers and counts the rest', () => {
  expect(fromText(['Sol Ring'])).toBe('From Sol Ring')
  expect(fromText(['Sol Ring', 'Opt'])).toBe('From Sol Ring and Opt')
  expect(fromText(['Sol Ring', 'Opt', 'Ponder'])).toBe('From Sol Ring, Opt and Ponder')
  expect(fromText(['Sol Ring', 'Opt', 'Ponder', 'Brainstorm', 'Bolt'])).toBe('From Sol Ring, Opt and 3 more')
})
