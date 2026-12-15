/**
 * Read-position anchoring for a scroll container.
 *
 * When content the reader is not looking at changes height — an older page
 * prepended above the transcript, a Todo re-sorting into another group — every
 * row below it moves, and holding `scrollTop` constant no longer holds the
 * reader's place. The fix is to note where a visible row sits before the change
 * and put it back afterwards.
 *
 * Safari implements no `overflow-anchor`, so on a phone this cannot be left to
 * the browser. Callers that correct continuously must check first whether the
 * browser already does it — see `useScrollAnchor`.
 */

/** How close to the top the reader must get before the next older page is requested. */
export const OLDER_LOAD_THRESHOLD_PX = 900

export interface ScrollAnchor {
  /** Attribute the rows were identified by; the restore must read the same one. */
  attribute: string
  /** The row the read position is measured against. */
  id: string | null
  /** Its distance from the scrollport's top edge when the anchor was taken. */
  offset: number
  scrollHeight: number
  scrollTop: number
  /**
   * Identity of the first rendered row at capture time. A caller that corrects
   * only for insertions above the reader compares it to tell the commit the
   * anchor was taken for from every other commit.
   */
  firstId: string | null
  /**
   * The column attribute the rows were grouped by, and the column the anchored row was in.
   * Null for a container with a single run of rows.
   */
  scopeAttribute: string | null
  scope: string | null
  /**
   * With a scope: the next rows in view in the same column, nearest first. If the anchored row has
   * left the column, the nearest of these still in it is measured instead.
   */
  neighbours: Array<{ id: string; offset: number }>
}

/** How many rows below the anchor in its column are kept to measure against if it leaves. */
const NEIGHBOURS = 3

/** The value of `scopeAttribute` on the nearest column around a row, or null with none. */
function scopeOf(row: HTMLElement, scopeAttribute: string | null | undefined): string | null {
  if (!scopeAttribute) return null
  return row.closest(`[${scopeAttribute}]`)?.getAttribute(scopeAttribute) ?? null
}

/**
 * Anchor on the topmost row intersecting the scrollport.
 *
 * A board lays its rows out in columns side by side, each scrolling with the one scrollport. Name
 * the attribute its columns carry (`scopeAttribute`) and the anchor is a row the reader can see on
 * both axes, remembered with its column: rows in a column scrolled out of view are not what the
 * reader is looking at, and a row that moves to another column is no longer where they were.
 */
export function captureVisibleAnchor(
  node: HTMLElement,
  attribute: string,
  firstId: string | null = null,
  scopeAttribute: string | null = null,
): ScrollAnchor {
  const containerRect = node.getBoundingClientRect()
  const base = { attribute, scrollHeight: node.scrollHeight, scrollTop: node.scrollTop, firstId, scopeAttribute }
  const inView = (row: HTMLElement) => isInView(row.getBoundingClientRect(), containerRect, scopeAttribute !== null)
  const rows = Array.from(node.querySelectorAll<HTMLElement>(`[${attribute}]`))
  const index = rows.findIndex(inView)
  if (index < 0) return { id: null, offset: 0, scope: null, neighbours: [], ...base }

  const row = rows[index]
  const scope = scopeOf(row, scopeAttribute)
  const offsetOf = (el: HTMLElement) => el.getBoundingClientRect().top - containerRect.top
  const neighbours = scopeAttribute === null
    ? []
    : rows.slice(index + 1)
      .filter((next) => inView(next) && scopeOf(next, scopeAttribute) === scope)
      .slice(0, NEIGHBOURS)
      .map((next) => ({ id: next.getAttribute(attribute) ?? "", offset: offsetOf(next) }))
  return { id: row.getAttribute(attribute), offset: offsetOf(row), scope, neighbours, ...base }
}

/** Whether a row's rect meets the scrollport's, on both axes when the container has columns. */
function isInView(rect: DOMRect, container: DOMRect, bothAxes: boolean): boolean {
  if (rect.bottom < container.top || rect.top > container.bottom) return false
  return !bothAxes || (rect.right >= container.left && rect.left <= container.right)
}

/**
 * Put the anchored row back where it was. Measuring the row itself absorbs
 * whatever height the change turned out to have; the scrollHeight delta is only
 * the fallback for when that row is no longer where the reader left it — it is
 * not rendered (moved into another group, or out of the filter), or on a board it
 * has moved to another column — and keeps the viewport on the content it was on
 * instead of snapping to an edge. On a board the row beside it in the column is
 * measured first, which is exact; the delta is for when none of them are left.
 */
export function restoreVisibleAnchor(node: HTMLElement, anchor: ScrollAnchor) {
  if (anchor.id) {
    const rows = Array.from(node.querySelectorAll<HTMLElement>(`[${anchor.attribute}]`))
    for (const candidate of [{ id: anchor.id, offset: anchor.offset }, ...anchor.neighbours]) {
      const target = rows.find((row) => row.getAttribute(anchor.attribute) === candidate.id)
      // Measured in another column the row's position says nothing about the reader's: the shift would be
      // the distance between its old slot and its new one, which for a card picked up from deep in a
      // column is most of the board.
      if (target && (!anchor.scopeAttribute || scopeOf(target, anchor.scopeAttribute) === anchor.scope)) {
        const containerRect = node.getBoundingClientRect()
        node.scrollTop += target.getBoundingClientRect().top - containerRect.top - candidate.offset
        return
      }
    }
  }
  node.scrollTop = anchor.scrollTop + (node.scrollHeight - anchor.scrollHeight)
}

/**
 * Scroll so the row `id` stands `offset` below the scrollport's top edge, which is where a remembered
 * read position is put back: the row the reader was on, not the pixel it happened to be at, since the
 * pixels above it are whatever the layout makes of them now. False, with nothing moved, when no such
 * row is rendered.
 */
export function placeRow(node: HTMLElement, attribute: string, id: string, offset: number): boolean {
  const target = Array.from(node.querySelectorAll<HTMLElement>(`[${attribute}]`))
    .find((row) => row.getAttribute(attribute) === id)
  if (!target) return false
  node.scrollTop += target.getBoundingClientRect().top - node.getBoundingClientRect().top - offset
  return true
}
