import { describe, expect, it } from 'vitest'
import { segmentsCross, type Point } from './segments-cross'

const at = (x: number, y: number): Point => ({ x, y })

describe('segmentsCross', () => {
  it('is true only for a crossing inside both segments', () => {
    expect(segmentsCross(at(0, 0), at(4, 4), at(0, 4), at(4, 0))).toBe(true)
    expect(segmentsCross(at(0, 0), at(1, 1), at(0, 4), at(4, 0))).toBe(false)
  })

  it('is false for touching ends, parallels and points', () => {
    expect(segmentsCross(at(0, 0), at(2, 2), at(0, 4), at(4, 0))).toBe(false)
    expect(segmentsCross(at(0, 0), at(4, 0), at(0, 1), at(4, 1))).toBe(false)
    expect(segmentsCross(at(0, 0), at(4, 0), at(2, 0), at(6, 0))).toBe(false)
    expect(segmentsCross(at(1, 1), at(1, 1), at(0, 2), at(2, 0))).toBe(false)
  })
})
