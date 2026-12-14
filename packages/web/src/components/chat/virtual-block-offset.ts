import { useLayoutEffect, useState } from 'react'

/**
 * How far the layout of `node` is scaled on screen by a transform on it or on one of its ancestors
 * (a pane settling into its new place animates from its old rectangle, scale included), or 1.
 *
 * `getBoundingClientRect` reports the scaled geometry; `scrollTop` and every size the layout works in
 * (`offsetHeight`) report the unscaled one. Subtracting a rectangle distance from a scroll position is
 * only a measure when both are in the same unit, so a rectangle distance is divided by this first.
 * Anything within a rounding step of 1 is 1: `offsetHeight` is a whole number, and a ratio against it
 * must not nudge a pane that no transform touches.
 */
export function layoutScale(node: HTMLElement, rect: DOMRect): number {
  const layoutHeight = node.offsetHeight
  if (!layoutHeight || rect.height <= 0) return 1
  const scale = rect.height / layoutHeight
  return Math.abs(scale - 1) < 0.01 ? 1 : scale
}

/**
 * How far the virtual block starts below the scrollport's top — the header
 * padding, plus whatever the transcript renders in front of it.
 *
 * Measured rather than assumed: the padding is one breakpoint away from a
 * different number, and the older-page row comes and goes. Unkeyed on purpose,
 * because there is no render that cannot move it, and it only re-renders when
 * the answer actually changes.
 *
 * The answer must not depend on where the reader is scrolled or on how the pane is
 * being drawn. The virtualizer moves `scrollTop` when `scrollMargin` changes, so a
 * measure that read differently at a different `scrollTop` (as one does while the pane
 * is scaled by a transform) would change the margin again with every pass, and the
 * passes would not stop: React gives up with "Maximum update depth exceeded".
 *
 * The transcript declares it to the virtualizer as `scrollMargin` — see the
 * header of `transcript-virtualizer.ts` for what goes wrong when it does not.
 */
export function useVirtualBlockOffset(
  blockRef: React.RefObject<HTMLDivElement | null>,
  getScrollElement: () => HTMLDivElement | null,
): number {
  const [offset, setOffset] = useState(0)
  useLayoutEffect(() => {
    const block = blockRef.current
    const node = getScrollElement()
    if (!block || !node) return
    const nodeRect = node.getBoundingClientRect()
    const next = (block.getBoundingClientRect().top - nodeRect.top) / layoutScale(node, nodeRect) + node.scrollTop
    setOffset((prev) => (Math.abs(prev - next) > 0.5 ? next : prev))
  })
  return offset
}
