import { describe, expect, it } from 'vitest'
import { bezierBounds, type Point } from './bezier-bounds'

type Curve = [Point, Point, Point, Point]

/** The box of many points along the curve. It can only be inside the true box, and by very little. */
function sampled(curve: Curve, steps = 4000) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (let i = 0; i <= steps; i++) {
    const t = i / steps
    const u = 1 - t
    const at = (axis: 0 | 1) => u * u * u * curve[0][axis] + 3 * u * u * t * curve[1][axis] + 3 * u * t * t * curve[2][axis] + t * t * t * curve[3][axis]
    const x = at(0), y = at(1)
    minX = Math.min(minX, x); maxX = Math.max(maxX, x)
    minY = Math.min(minY, y); maxY = Math.max(maxY, y)
  }
  return { minX, minY, maxX, maxY }
}

function expectExact(curve: Curve) {
  const box = bezierBounds(curve)
  const near = sampled(curve)
  const size = Math.max(1, ...curve.flatMap((p) => [Math.abs(p[0]), Math.abs(p[1])]))
  const rounding = size * 1e-9
  const spacing = size * 1e-5
  const pairs: [number, number][] = [
    [near.minX, box.x],
    [near.minY, box.y],
    [box.x + box.w, near.maxX],
    [box.y + box.h, near.maxY],
  ]
  for (const [inner, outer] of pairs) {
    // `inner - outer` is how far the box reaches past the samples: never short of them, and barely beyond.
    expect(inner - outer).toBeGreaterThanOrEqual(-rounding)
    expect(inner - outer).toBeLessThanOrEqual(spacing)
  }
}

describe('the bounding box of a cubic Bézier curve', () => {
  it('matches dense sampling on random curves', () => {
    let seed = 20261230
    const random = () => (seed = (seed * 48271) % 2147483647) / 2147483647
    for (let i = 0; i < 500; i++) {
      // Every third curve uses a few small whole numbers, so that repeated and collinear points happen often.
      const value = i % 3 === 0 ? () => Math.floor(random() * 4) : () => (random() - 0.5) * 2000
      expectExact([[value(), value()], [value(), value()], [value(), value()], [value(), value()]])
    }
  })

  it.each<[string, Curve]>([
    ['a straight line', [[0, 0], [1, 1], [2, 2], [3, 3]]],
    ['a line that runs past its ends', [[0, 0], [9, 9], [-6, -6], [3, 3]]],
    ['a derivative that is linear', [[0, 0], [2, 4], [4, 4], [6, 0]]],
    ['a derivative that is constant', [[0, 5], [1, 4], [2, 3], [3, 2]]],
    ['a double root', [[0, 0], [1, 1], [0, 0], [1, 1]]],
    ['roots outside the curve', [[0, 0], [10, 1], [20, 2], [21, 30]]],
    ['huge coordinates', [[-1e12, 0], [1e12, 1e12], [-1e12, -1e12], [1e12, 0]]],
    ['tiny coordinates', [[0, 0], [1e-12, 3e-12], [2e-12, -3e-12], [3e-12, 0]]],
  ])('is right for %s', (_name, curve) => expectExact(curve))

  it('has no size when the four points are the same', () => {
    expect(bezierBounds([[7, -3], [7, -3], [7, -3], [7, -3]])).toEqual({ x: 7, y: -3, w: 0, h: 0 })
  })
})
