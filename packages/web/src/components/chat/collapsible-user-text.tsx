import React, { useLayoutEffect, useRef, useState } from 'react'
import { DisclosureLine } from './disclosure-line'
import { usePrefersReducedMotion } from './jump-to-latest'
import { usePersistentExpansion } from './transcript-expansion'

/* ── CollapsibleUserText — auto-collapse long user pastes ── */

// Collapsed bubbles clamp to this rendered height. ~240px ≈ 9–10 lines of the
// user bubble's subheadline/relaxed type — long enough that short prompts and
// normal multi-line questions stay fully visible, short enough that a wall of
// pasted text earns a "Show more". SLACK ensures we only collapse when there's
// something worth revealing (≥ ~2 hidden lines), so the control never appears to
// hide a single clipped word.
export const USER_COLLAPSE_PX = 240
export const USER_COLLAPSE_SLACK = 40

/** Pure: should a user bubble of this full rendered height auto-collapse? */
export function shouldCollapse(
  fullHeight: number,
  threshold = USER_COLLAPSE_PX,
  slack = USER_COLLAPSE_SLACK,
): boolean {
  return fullHeight > threshold + slack
}

/** How a bubble renders, for a measured height and a collapse flag. */
export interface CollapseState {
  /** The clamp to render at. Absent when the bubble is short enough to skip one. */
  maxHeight?: string
  /** Clamped on a height we have actually measured — the only state the fade belongs in. */
  faded: boolean
  /** Measured and long enough to have earned its control. */
  offersToggle: boolean
}

/**
 * Resolve that state. Pure, so the rule lives in one readable place.
 *
 * `fullHeight` is 0 until the first measurement lands, and a windowed transcript
 * remounts this row every time it re-enters the window, so that happens over and
 * over. Rendering unclamped in the meantime would put the whole paste into the
 * layout for one commit and take it back on the next, moving everything below it
 * under a reader who only scrolled — so an unmeasured bubble rests clamped
 * instead. max-height is a bound, not a height: one shorter than the clamp still
 * renders at its own height, and one longer is already where it will settle.
 */
export function collapseState(fullHeight: number, collapsed: boolean): CollapseState {
  const measured = fullHeight > 0
  if (!(measured ? shouldCollapse(fullHeight) : collapsed)) return { faded: false, offersToggle: false }
  return {
    // +8px buffer absorbs sub-pixel/last-line rounding so expanded never clips.
    maxHeight: collapsed ? `${USER_COLLAPSE_PX}px` : `${fullHeight + 8}px`,
    faded: measured && collapsed,
    offersToggle: measured,
  }
}

// Bottom-edge fade for the collapsed state. A mask (alpha, not color) fades the
// text into the bubble's own --accent-fill background, so it is theme-aware for
// free — no hardcoded rgba, works identically in dark and light.
const COLLAPSE_FADE_MASK =
  `linear-gradient(to bottom, #000 calc(100% - 44px), transparent 100%)`

/** The bubble's own full height, re-read whenever the content reflows.
 *  scrollHeight reports it regardless of the max-height clamp, so measuring
 *  stays stable across collapse/expand (no feedback loop). */
function useFullHeight(content: React.ReactNode): [React.RefObject<HTMLDivElement | null>, number] {
  const contentRef = useRef<HTMLDivElement>(null)
  const [fullHeight, setFullHeight] = useState(0)
  useLayoutEffect(() => {
    const el = contentRef.current
    if (!el) return
    const measure = () => setFullHeight(el.scrollHeight)
    measure()
    let ro: ResizeObserver | undefined
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(measure)
      ro.observe(el)
    }
    return () => ro?.disconnect()
  }, [content])
  return [contentRef, fullHeight]
}

function ShowMoreToggle({ collapsed, onToggle }: { collapsed: boolean; onToggle: () => void }) {
  return (
    <DisclosureLine open={!collapsed} onClick={onToggle} className="mt-[var(--space-1)] text-[var(--text-secondary)]">
      {collapsed ? 'Show more' : 'Show less'}
    </DisclosureLine>
  )
}

// Wraps the user bubble's formatted content. Renders clamped until it has
// measured itself, then keeps the clamp and its bottom-edge fade only if the
// content is long enough to earn a quiet "Show more / Show less" text control.
// Height animates via max-height + the smooth easing token; reduced-motion snaps
// with no animation. The collapsed flag is keyed by message id so it outlives
// the row leaving the virtual window.
export function CollapsibleUserText({ messageId, children }: { messageId: string; children: React.ReactNode }) {
  const [contentRef, fullHeight] = useFullHeight(children)
  const [collapsed, setCollapsed] = usePersistentExpansion(`collapsed:${messageId}`, true)
  const reducedMotion = usePrefersReducedMotion()

  const { maxHeight, faded, offersToggle } = collapseState(fullHeight, collapsed)

  return (
    <>
      <div
        ref={contentRef}
        style={{
          maxHeight,
          overflow: maxHeight ? 'hidden' : undefined,
          // Only once measured: animating would otherwise play the first settle
          // as though the reader had tapped for it.
          transition: offersToggle && !reducedMotion ? 'max-height 320ms var(--ease-smooth)' : undefined,
          maskImage: faded ? COLLAPSE_FADE_MASK : undefined,
          WebkitMaskImage: faded ? COLLAPSE_FADE_MASK : undefined,
        }}
      >
        {children}
      </div>
      {offersToggle && <ShowMoreToggle collapsed={collapsed} onToggle={() => setCollapsed(!collapsed)} />}
    </>
  )
}
