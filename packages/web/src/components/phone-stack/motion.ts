/*
 * The two layers of a slide, moved by transform alone and written straight to the elements. `progress` is how far
 * the top screen has gone: 0 covers the one under it, 1 has left.
 */

/** A push or a back nobody swiped. */
export const SLIDE_MS = 350
/** What is left of a swipe takes this long at the least and at the most. */
const SETTLE_MIN_MS = 120
const SETTLE_MAX_MS = 300
const EASING = 'cubic-bezier(0.32, 0.72, 0, 1)'
/** How far to the left the screen underneath starts, in widths. */
const PARALLAX = 0.25

export interface Layers {
  top: HTMLElement | null
  under: HTMLElement | null
}

const scrimOf = (layer: HTMLElement) => layer.querySelector<HTMLElement>(':scope > [data-scrim]')

export function paint({ top, under }: Layers, progress: number, ms: number): void {
  const transition = ms ? `transform ${ms}ms ${EASING}` : 'none'
  if (top) {
    top.style.transition = transition
    top.style.transform = `translate3d(${progress * 100}%, 0, 0)`
  }
  if (!under) return
  under.style.transition = transition
  under.style.transform = `translate3d(${(progress - 1) * PARALLAX * 100}%, 0, 0)`
  const scrim = scrimOf(under)
  if (!scrim) return
  scrim.style.transition = ms ? `opacity ${ms}ms ${EASING}` : 'none'
  scrim.style.opacity = String(1 - progress)
}

/** How far across a layer is drawn right now, part way through a transition too; null where it cannot be read. */
export function progressOf(layer: HTMLElement): number | null {
  const matrix = /^matrix(3d)?\(([^)]*)\)/.exec(window.getComputedStyle(layer).transform)
  if (!matrix || !layer.offsetWidth) return null
  const across = Number(matrix[2]!.split(',')[matrix[1] ? 12 : 4])
  return across / layer.offsetWidth
}

/** Hands a layer back: a transform left on it would hold its fixed elements in. */
export function clearLayer(layer: HTMLElement): void {
  layer.style.transition = ''
  layer.style.transform = ''
  const scrim = scrimOf(layer)
  if (!scrim) return
  scrim.style.transition = ''
  scrim.style.opacity = ''
}

/** How long the rest of a slide takes after a swipe: what is left of it at the finger's speed (px/ms). */
export function settleMs(remaining: number, velocity: number, width: number): number {
  const speed = Math.abs(velocity)
  const ms = speed ? (remaining * width) / speed : SETTLE_MAX_MS
  return Math.min(Math.max(ms, SETTLE_MIN_MS), SETTLE_MAX_MS)
}
