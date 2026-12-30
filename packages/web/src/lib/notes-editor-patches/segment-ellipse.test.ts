import { describe, expect, it } from 'vitest'
import { segmentEllipsePoints, type Vector } from './segment-ellipse'

const rounded = (points: Vector[]) => points.map(([x, y]) => [Math.round(x * 1e6) / 1e6 + 0, Math.round(y * 1e6) / 1e6 + 0])

describe('segmentEllipsePoints', () => {
  it('gives both crossings, the one farther from the start first', () => {
    expect(rounded(segmentEllipsePoints([-10, 0], [10, 0], { centre: [0, 0], rx: 5, ry: 3, rotation: 0 }))).toEqual([[5, 0], [-5, 0]])
  })

  it('gives one point for a touch and for a segment that stops inside', () => {
    expect(rounded(segmentEllipsePoints([-10, 3], [10, 3], { centre: [0, 0], rx: 5, ry: 3, rotation: 0 }))).toEqual([[0, 3]])
    expect(rounded(segmentEllipsePoints([0, 0], [10, 0], { centre: [0, 0], rx: 5, ry: 3, rotation: 0 }))).toEqual([[5, 0]])
  })

  it('gives nothing for a segment wholly inside or outside', () => {
    expect(segmentEllipsePoints([-1, 0], [1, 0], { centre: [0, 0], rx: 5, ry: 3, rotation: 0 })).toEqual([])
    expect(segmentEllipsePoints([-10, 9], [10, 9], { centre: [0, 0], rx: 5, ry: 3, rotation: 0 })).toEqual([])
  })

  it('turns the ellipse about its centre and leaves its inputs alone', () => {
    const from: Vector = [2, -10]
    expect(rounded(segmentEllipsePoints(from, [2, 10], { centre: [2, 0], rx: 5, ry: 3, rotation: Math.PI / 2 }))).toEqual([[2, 5], [2, -5]])
    expect(from).toEqual([2, -10])
  })
})
