import { describe, expect, it } from 'vitest'
import { pointAt, pointAtLength, type Point } from './polyline-point'

const bent: Point[] = [[0, 0], [10, 0], [10, 0], [10, 30]]

describe('a point along a line', () => {
  it('is found by how far along it is', () => {
    expect([pointAt(bent, 0.25), pointAt(bent, 0.5), pointAt(bent, -1), pointAt(bent, 2)]).toEqual([[10, 0], [10, 10], [0, 0], [10, 30]])
    expect([pointAtLength(bent, 4), pointAtLength(bent, -5), pointAtLength(bent, 99), pointAtLength(bent, -99)]).toEqual([[4, 0], [10, 25], [10, 30], [0, 0]])
  })

  it('has no answer without points, and one with a single point', () => {
    expect([pointAt([], 0.5), pointAt([[1, 2]], 0.5)]).toEqual([null, [1, 2]])
  })
})
