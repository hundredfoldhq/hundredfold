import { describe, expect, it } from 'vitest'
import { renderHook } from '@testing-library/react'
import { MAX_REMEASURES, layoutScale, useVirtualBlockOffset } from '../virtual-block-offset'

const PANE_TOP = 50
const PANE_HEIGHT = 680
/** Where the block really starts in the scroller's content: header padding plus what sits in front of it. */
const TRUE_OFFSET = 100

/**
 * A scroller and its virtual block as the browser reports them while the pane is drawn at `scale` (a pane
 * that is settling into a new place animates from its old rectangle): rectangles are scaled, `scrollTop`
 * and `offsetHeight` are not. `scroll.top` is what the virtualizer last set.
 */
function scaledPane(scale: number, scroll: { top: number }) {
  const node = document.createElement('div')
  const block = document.createElement('div')
  Object.defineProperty(node, 'offsetHeight', { value: PANE_HEIGHT })
  Object.defineProperty(node, 'scrollTop', { get: () => scroll.top, configurable: true })
  node.getBoundingClientRect = () => ({ top: PANE_TOP, height: PANE_HEIGHT * scale }) as DOMRect
  block.getBoundingClientRect = () => ({ top: PANE_TOP + scale * (TRUE_OFFSET - scroll.top) }) as DOMRect
  return { node: node as HTMLDivElement, block: block as HTMLDivElement }
}

describe('useVirtualBlockOffset', () => {
  it('reads the block distance plus the scroll position in a pane no transform touches', () => {
    const scroll = { top: 4000 }
    const { node, block } = scaledPane(1, scroll)
    const { result } = renderHook(() => useVirtualBlockOffset({ current: block }, () => node))
    expect(result.current).toBe(TRUE_OFFSET)
  })

  it.each([0.5, 0.94, 1.06, 2])('reads the same offset in a pane drawn at scale %s', (scale) => {
    const scroll = { top: 16000 }
    const { node, block } = scaledPane(scale, scroll)
    const { result } = renderHook(() => useVirtualBlockOffset({ current: block }, () => node))
    expect(result.current).toBeCloseTo(TRUE_OFFSET, 6)
  })

  it('settles when the virtualizer moves the reader in answer to a new margin, in a pane being scaled', () => {
    // The virtualizer shifts `scrollTop` when `scrollMargin` changes; a measure that read differently at a
    // different `scrollTop` would answer with a new margin on every pass, and React would give up on the
    // loop ("Maximum update depth exceeded").
    const scroll = { top: 16000 }
    const { node, block } = scaledPane(0.5, scroll)
    const { result } = renderHook(() => {
      const offset = useVirtualBlockOffset({ current: block }, () => node)
      scroll.top = 16000 + 3 * (offset - TRUE_OFFSET)
      return offset
    })
    expect(result.current).toBeCloseTo(TRUE_OFFSET, 6)
    expect(scroll.top).toBeCloseTo(16000, 6)
  })

  it('has nothing to read without a block or a scroller', () => {
    const { node } = scaledPane(1, { top: 0 })
    expect(renderHook(() => useVirtualBlockOffset({ current: null }, () => node)).result.current).toBe(0)
    const { block } = scaledPane(1, { top: 0 })
    expect(renderHook(() => useVirtualBlockOffset({ current: block }, () => null)).result.current).toBe(0)
  })
})

describe('layoutScale', () => {
  const nodeWith = (offsetHeight: number) => {
    const node = document.createElement('div')
    Object.defineProperty(node, 'offsetHeight', { value: offsetHeight })
    return node
  }

  it('is the ratio of the drawn height to the layout height', () => {
    expect(layoutScale(nodeWith(680), { height: 340 } as DOMRect)).toBeCloseTo(0.5, 10)
  })

  it('is 1 within the rounding of the layout height, which is a whole number', () => {
    expect(layoutScale(nodeWith(680), { height: 679.4 } as DOMRect)).toBe(1)
    expect(layoutScale(nodeWith(680), { height: 680.4 } as DOMRect)).toBe(1)
  })

  it('is 1 where nothing is laid out', () => {
    expect(layoutScale(nodeWith(0), { height: 0 } as DOMRect)).toBe(1)
    expect(layoutScale(nodeWith(680), { height: 0 } as DOMRect)).toBe(1)
  })
})

describe('a measure that never settles', () => {
  it('does not render again for readings that alternate by less than a pixel', () => {
    const scroll = { top: 0 }
    const { node, block } = scaledPane(1, scroll)
    let reading = 0
    block.getBoundingClientRect = () => ({ top: PANE_TOP + TRUE_OFFSET + (reading++ % 2 ? 0.6 : 0) }) as DOMRect
    let renders = 0
    const { result } = renderHook(() => {
      renders += 1
      return useVirtualBlockOffset({ current: block }, () => node)
    })
    expect(result.current).toBe(TRUE_OFFSET)
    expect(renders).toBeLessThanOrEqual(2)
  })

  it('settles on readings that alternate by whole pixels, within the cap', () => {
    const scroll = { top: 0 }
    const { node, block } = scaledPane(1, scroll)
    let reading = 0
    block.getBoundingClientRect = () => ({ top: PANE_TOP + TRUE_OFFSET + (reading++ % 2 ? 40 : 0) }) as DOMRect
    let renders = 0
    renderHook(() => {
      renders += 1
      return useVirtualBlockOffset({ current: block }, () => node)
    })
    expect(renders).toBeLessThanOrEqual(MAX_REMEASURES + 2)
  })

  it('ends after a few passes with the last answer, rather than looping until React gives up', () => {
    // A block that moves by a whole 10px with every margin it is given: no scale to correct, nothing to converge on.
    const scroll = { top: 0 }
    const { node, block } = scaledPane(1, scroll)
    let given = 0
    block.getBoundingClientRect = () => ({ top: PANE_TOP + TRUE_OFFSET + given * 10 }) as DOMRect
    let renders = 0
    const { result } = renderHook(() => {
      renders += 1
      const offset = useVirtualBlockOffset({ current: block }, () => node)
      given = offset
      return offset
    })
    expect(result.current).toBeGreaterThan(0)
    expect(renders).toBeLessThanOrEqual(MAX_REMEASURES + 2)
  })

  it('measures again in the next task, so a pane that settles late is still read', async () => {
    const scroll = { top: 0 }
    const { node, block } = scaledPane(1, scroll)
    let given = 0
    let settled = false
    block.getBoundingClientRect = () => ({ top: settled ? PANE_TOP + 40 : PANE_TOP + TRUE_OFFSET + given * 10 }) as DOMRect
    const { result, rerender } = renderHook(() => {
      const offset = useVirtualBlockOffset({ current: block }, () => node)
      given = offset
      return offset
    })
    // The loop above has ended at its cap, with an answer that is not the settled one.
    expect(result.current).not.toBe(40)
    settled = true
    await new Promise((resolve) => setTimeout(resolve, 0))
    rerender()
    expect(result.current).toBe(40)
  })
})
