import { whenHover } from '@blocksuite/affine/components/hover'
import { toast } from '@blocksuite/affine/components/toast'
import { getBezierCurveBoundingBox, lineEllipseIntersects, pointOnPolygonStoke } from '@blocksuite/affine/global/gfx'
import { createRequire } from 'node:module'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { distanceToSegment } from './distance-to-segment'
import { markupToNode } from './markup-to-node'
import { toRoman } from './roman-numeral'
import { segmentEllipsePoints } from './segment-ellipse'
import { segmentsCross } from './segments-cross'

vi.mock('./roman-numeral', () => ({ toRoman: vi.fn(() => 'ours') }))
vi.mock('./segment-ellipse', () => ({ segmentEllipsePoints: vi.fn(() => [[5, 6]]) }))
vi.mock('./distance-to-segment', () => ({ distanceToSegment: vi.fn(() => 0) }))
vi.mock('./bezier-bounds', () => ({ bezierBounds: () => ({ x: 1, y: 2, w: 3, h: 4 }) }))
vi.mock('./segments-cross', () => ({ segmentsCross: vi.fn(() => false) }))
vi.mock('./markup-to-node', () => ({ markupToNode: vi.fn(() => document.createElement('div')) }))

describe("the editor's packages", () => {
  it('ask our module for the bounding box of a curve', () => {
    const box = getBezierCurveBoundingBox([[0, 0], [10, 10], [20, -10], [30, 0]])
    expect([box.x, box.y, box.w, box.h]).toEqual([1, 2, 3, 4])
  })

  it('ask our module whether the pointer is heading for a popup', async () => {
    const { setReference, setFloating, dispose } = whenHover(() => {})
    const reference = document.createElement('div')
    const floating = document.createElement('div')
    reference.getBoundingClientRect = () => new DOMRect(100, 100, 10, 10)
    floating.getBoundingClientRect = () => new DOMRect(0, 0, 10, 10)
    setFloating(floating)
    setReference(reference)
    reference.dispatchEvent(new MouseEvent('mouseenter'))
    await new Promise((resolve) => setTimeout(resolve, 10))
    reference.dispatchEvent(new MouseEvent('mouseleave', { clientX: 200, clientY: 200 }))
    await vi.waitFor(() => expect(segmentsCross).toHaveBeenCalled())
    dispose()
  })

  it('ask our module to make the elements of a toast', () => {
    Element.prototype.animate ??= () => ({ finished: Promise.resolve() }) as never
    toast({ store: {}, std: {} } as never, 'Saved')
    expect(markupToNode).toHaveBeenCalled()
  })

  it('ask our module where a line meets an ellipse', () => {
    const [point] = lineEllipseIntersects([0, 0], [10, 0], [0, 0], 5, 5)!
    expect(segmentEllipsePoints).toHaveBeenCalled()
    expect([point[0], point[1]]).toEqual([5, 6])
  })

  it('ask our module for the numeral of a numbered item', async () => {
    // The list package does not export this, so it is reached by the path of the file it is in.
    const list = createRequire(createRequire(import.meta.url).resolve('@blocksuite/affine/blocks/list'))
    const file = path.join(path.dirname(list.resolve('@blocksuite/affine-block-list')), 'utils/get-number-prefix.ts')
    const { getNumberPrefix } = await import(/* @vite-ignore */ file)
    expect(getNumberPrefix(4, 2)).toBe('ours.')
    expect(toRoman).toHaveBeenCalledWith(4)
  })

  it('ask our module how far a point is from an edge', () => {
    expect(pointOnPolygonStoke([100, 100], [[0, 0], [10, 0]], 1)).toBe(true)
    expect(distanceToSegment).toHaveBeenCalledWith([100, 100], [0, 0], [10, 0])
  })
})
