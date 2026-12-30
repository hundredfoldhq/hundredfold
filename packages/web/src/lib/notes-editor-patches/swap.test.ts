import { whenHover } from '@blocksuite/affine/components/hover'
import { toast } from '@blocksuite/affine/components/toast'
import { getBezierCurveBoundingBox } from '@blocksuite/affine/global/gfx'
import { describe, expect, it, vi } from 'vitest'
import { markupToNode } from './markup-to-node'
import { segmentsCross } from './segments-cross'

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
})
