import { describe, expect, it } from 'vitest'
import { toRoman } from './roman-numeral'

describe('toRoman', () => {
  it('writes the subtractive forms', () => {
    expect([1, 4, 9, 14, 40, 90, 400, 1994, 2026].map(toRoman)).toEqual(['I', 'IV', 'IX', 'XIV', 'XL', 'XC', 'CD', 'MCMXCIV', 'MMXXVI'])
  })

  it('carries on with M, and writes nothing below one', () => {
    expect(toRoman(4001)).toBe('MMMMI')
    expect([toRoman(0), toRoman(-3)]).toEqual(['', ''])
  })
})
