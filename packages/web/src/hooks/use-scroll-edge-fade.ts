import { useEffect, type RefObject } from 'react'

/** How far into a strip the fade reaches at most, in px. */
export const EDGE_FADE_PX = 32

/** A distance under a pixel is layout rounding, not content past the edge. */
const hidden = (distance: number) => (distance < 1 ? 0 : Math.min(EDGE_FADE_PX, distance))

/**
 * Fades the ends of a sideways-scrolling strip where tabs run past them, instead of cutting them off flat. Each end
 * fades as far as content is hidden past it, up to EDGE_FADE_PX: at the start of the scroll the first tab is clear of
 * the edge and unfaded, and so is the last at the end. The strip is drawn by `.scroll-edge-fade` (globals.css), which
 * reads the two widths this sets, and `data-fade-start` / `data-fade-end` mark a faded end.
 *
 * Left-to-right only: the ends are measured from scrollLeft and the mask runs `to right`, as the rest of the web app does.
 *
 * The element is written straight to rather than through state: a scroll would otherwise render the whole strip.
 */
export function useScrollEdgeFade(ref: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => {
      const start = hidden(el.scrollLeft)
      const end = hidden(el.scrollWidth - el.clientWidth - el.scrollLeft)
      el.style.setProperty('--edge-fade-start', `${start}px`)
      el.style.setProperty('--edge-fade-end', `${end}px`)
      for (const [name, width] of [['data-fade-start', start], ['data-fade-end', end]] as const) {
        if (width > 0) el.setAttribute(name, 'true')
        else el.removeAttribute(name)
      }
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    window.addEventListener('resize', update)
    // A tab widening (a title arriving, the pin and close buttons shown on hover) or a tab coming or going moves the ends.
    const sizes = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(update)
    const watch = () => {
      sizes?.disconnect()
      sizes?.observe(el)
      for (const child of Array.from(el.children)) sizes?.observe(child)
    }
    watch()
    const changes = typeof MutationObserver === 'undefined' ? null : new MutationObserver(() => { watch(); update() })
    changes?.observe(el, { childList: true })
    return () => {
      el.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
      sizes?.disconnect()
      changes?.disconnect()
    }
  }, [ref])
}
