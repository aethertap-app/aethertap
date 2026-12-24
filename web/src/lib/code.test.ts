import { describe, expect, it } from 'vitest'

import { cleanCode, codePattern } from '@/lib/code'

describe('the two factor code', () => {
  it('lets a code typed one digit at a time through and refuses a letter', () => {
    const pattern = new RegExp(codePattern)
    expect(pattern.test('1')).toBe(true)
    expect(pattern.test('12345')).toBe(true)
    expect(pattern.test('123456')).toBe(true)
    expect(pattern.test('a')).toBe(false)
    expect(pattern.test('12a456')).toBe(false)
  })

  it('cleans a copied code down to its digits', () => {
    expect(cleanCode('123 456')).toBe('123456')
    expect(cleanCode('123-456')).toBe('123456')
    expect(cleanCode('123456')).toBe('123456')
  })
})
