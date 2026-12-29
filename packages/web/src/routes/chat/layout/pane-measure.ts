import { layoutFor } from '../grid-layout'
import { groupsOf, type SplitLayout } from './split-layout'

/** The pane a split is drawn in, and the grid around it, as they are on screen. */
export interface PaneMeasure {
  box: { width: number; height: number }
  gap: number
  columns: number
}

/** The pane `from` is in (or is) and its grid; null outside a measured grid (a test, a pane mid-mount). */
export function measure(from: HTMLElement | null, layout: SplitLayout): PaneMeasure | null {
  const pane = from?.closest<HTMLElement>('[data-chat-grid-pane]')
  const grid = from?.closest<HTMLElement>('[data-testid="chat-grid"]')
  if (!pane || !grid) return null
  const rect = pane.getBoundingClientRect()
  const gap = Number.parseFloat(getComputedStyle(grid).getPropertyValue('--space-2')) || 0
  const drawn = Number(grid.dataset.columns)
  const columns = Number.isFinite(drawn) && drawn > 0 ? drawn : layoutFor(groupsOf(layout).length, window.innerWidth, window.innerHeight).columns
  return { box: { width: rect.width, height: rect.height }, gap, columns }
}

/** A pane's frame in the grid, from the inline placement the grid draws it with. */
interface Frame { key: string; left: number; top: number; width: number; height: number }

function framesOnScreen(): Frame[] {
  const panes = document.querySelectorAll<HTMLElement>('[data-testid="chat-grid"] [data-chat-grid-pane]:not([hidden])')
  return Array.from(panes, (pane) => ({
    key: pane.dataset.chatGridPane ?? '',
    left: Number.parseFloat(pane.style.left),
    top: Number.parseFloat(pane.style.top),
    width: Number.parseFloat(pane.style.width),
    height: Number.parseFloat(pane.style.height),
  })).filter((frame) => frame.key && [frame.left, frame.top, frame.width, frame.height].every(Number.isFinite))
}

/**
 * The key of the pane next to `fromKey` in `direction` (-1 left, 1 right), by where the panes are drawn: the one
 * on that side that shares the most of its height, the nearer on a tie. Null at the edge, and for a lone pane.
 */
export function neighbourPaneKey(fromKey: string, direction: 1 | -1): string | null {
  const frames = framesOnScreen()
  const from = frames.find((frame) => frame.key === fromKey)
  if (!from) return null
  const centre = (frame: Frame) => frame.left + frame.width / 2
  const shared = (frame: Frame) => Math.min(frame.top + frame.height, from.top + from.height) - Math.max(frame.top, from.top)
  const beside = frames
    .filter((frame) => frame !== from && (centre(frame) - centre(from)) * direction > 0 && shared(frame) > 0)
    .sort((a, b) => shared(b) - shared(a) || Math.abs(centre(a) - centre(from)) - Math.abs(centre(b) - centre(from)))
  return beside[0]?.key ?? null
}
