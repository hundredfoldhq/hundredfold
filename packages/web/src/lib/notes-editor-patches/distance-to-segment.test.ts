import { describe, expect, it } from 'vitest'
import { distanceToSegment } from './distance-to-segment'

describe('distanceToSegment', () => {
  it('measures to the segment, not to the line beyond its ends', () => {
    expect(distanceToSegment([5, 3], [0, 0], [10, 0])).toBe(3)
    expect(distanceToSegment([13, 4], [0, 0], [10, 0])).toBe(5)
    expect(distanceToSegment([-3, -4], [0, 0], [10, 0])).toBe(5)
  })

  it('takes a segment of no length as a point', () => {
    expect(distanceToSegment([3, 4], [0, 0], [0, 0])).toBe(5)
  })
})
