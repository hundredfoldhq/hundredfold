import { getBezierCurveBoundingBox } from '@blocksuite/affine/global/gfx'
import { describe, expect, it, vi } from 'vitest'

vi.mock('./bezier-bounds', () => ({ bezierBounds: () => ({ x: 1, y: 2, w: 3, h: 4 }) }))

describe("the editor's package", () => {
  it('asks our module for the bounding box of a curve', () => {
    const box = getBezierCurveBoundingBox([[0, 0], [10, 10], [20, -10], [30, 0]])
    expect([box.x, box.y, box.w, box.h]).toEqual([1, 2, 3, 4])
  })
})
