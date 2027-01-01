/** How large an app in a note is drawn, and what dragging an edge of it makes of that. */

/** Small enough to stand beside words, and large enough that its bar and some of the app always show. */
export const LEAST = { width: 240, height: 160 }
export const MOST = { width: 2400, height: 2400 }
export const FIRST = { width: 480, height: 360 }

/** This near to the edge of the note an app is as wide as the note, on a wider screen too. */
const SNAP = 8

export type Edge = 'right' | 'bottom' | 'corner'

export interface Size {
  width: number
  height: number
}

const within = (least: number, value: number, most: number) => Math.round(Math.min(most, Math.max(least, value)))
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value)

/** What is drawn for a stored size, whatever the note says. A width of 0 is as wide as the note. */
export function drawnSize(width: unknown, height: unknown): Size {
  return {
    width: isNumber(width) && width > 0 ? within(LEAST.width, width, MOST.width) : 0,
    height: isNumber(height) ? within(LEAST.height, height, MOST.height) : FIRST.height,
  }
}

/**
 * The size to store once an edge has been dragged `by` so much, from how large it was drawn in a note with `room` across. A note
 * narrower than the width `stored` draws it smaller, and that alone changes nothing: it is as wide as it was on a wider screen.
 */
export function resized(edge: Edge, drawn: Size, by: { x: number; y: number }, room: number, stored: number): Partial<Size> {
  const width = within(LEAST.width, drawn.width + by.x, MOST.width)
  const height = within(LEAST.height, drawn.height + by.y, MOST.height)
  const full = width >= room - SNAP
  const sameWidth = edge === 'bottom' || by.x === 0 || (full && stored > room)
  return {
    ...(sameWidth ? {} : { width: full ? 0 : width }),
    ...(edge === 'right' ? {} : { height }),
  }
}
