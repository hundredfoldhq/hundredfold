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
  const offset = row.getBoundingClientRect().top - containerRect.top
  const neighbours = scopeAttribute === null
    ? []
    : collectNeighbours(rows, index + 1, { attribute, scopeAttribute, scope, container: containerRect })
  return { id: row.getAttribute(attribute), offset, scope, neighbours, ...base }
}

/**
 * The next rows in view in the anchor's column. Rows run column by column, so the walk ends at the
 * first row of another column, at the first row below the scrollport, or at `NEIGHBOURS` rows: it
 * does not touch the rest of a long column, which is read on every scroll event.
 */
function collectNeighbours(
  rows: HTMLElement[],
  from: number,
  { attribute, scopeAttribute, scope, container }: { attribute: string; scopeAttribute: string; scope: string | null; container: DOMRect },
): ScrollAnchor['neighbours'] {
  const found: ScrollAnchor['neighbours'] = []
  for (let i = from; i < rows.length && found.length < NEIGHBOURS; i++) {
    if (scopeOf(rows[i], scopeAttribute) !== scope) break
    const rect = rows[i].getBoundingClientRect()
    if (rect.top > container.bottom) break
    const id = rows[i].getAttribute(attribute)
    if (id && isInView(rect, container, true)) found.push({ id, offset: rect.top - container.top })
  }
  return found
}

/** Whether a row's rect meets the scrollport's, on both axes when the container has columns. */
function isInView(rect: DOMRect, container: DOMRect, bothAxes: boolean): boolean {
  if (rect.bottom < container.top || rect.top > container.bottom) return false
  return !bothAxes || (rect.right >= container.left && rect.left <= container.right)
}

/** An anchor on a row that is there: what a remembered read position keeps. */
export type RowAnchor = Pick<ScrollAnchor, 'attribute' | 'offset' | 'scopeAttribute' | 'scope' | 'neighbours'> & { id: string }

/**
 * The row to measure a read position against: the anchored row, else the nearest of its neighbours,
 * with the offset it stood at. On a board a row now in another column is no row of the reader's: its
 * position says nothing about theirs, and measured there the shift would be the distance between its
 * old slot and its new one, which for a card picked up from deep in a column is most of the board.
 * Null when none of them is where the reader left it.
 */
function locateRow(node: HTMLElement, anchor: RowAnchor): { target: HTMLElement; offset: number } | null {
  const rows = Array.from(node.querySelectorAll<HTMLElement>(`[${anchor.attribute}]`))
  for (const candidate of [{ id: anchor.id, offset: anchor.offset }, ...anchor.neighbours]) {
    const target = rows.find((row) => row.getAttribute(anchor.attribute) === candidate.id)
    if (target && (!anchor.scopeAttribute || scopeOf(target, anchor.scopeAttribute) === anchor.scope)) {
      return { target, offset: candidate.offset }
    }
  }
  return null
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
  const located = anchor.id ? locateRow(node, { ...anchor, id: anchor.id }) : null
  if (located) {
    node.scrollTop += located.target.getBoundingClientRect().top - node.getBoundingClientRect().top - located.offset
    return
  }
  node.scrollTop = anchor.scrollTop + (node.scrollHeight - anchor.scrollHeight)
}

/**
 * Scroll so the anchored row stands where it did below the scrollport's top edge, which is where a
 * remembered read position is put back: the row the reader was on, not the pixel it happened to be
 * at, since the pixels above it are whatever the layout makes of them now. Held to the rules of
 * `restoreVisibleAnchor`: a row that has changed column is not followed. False, with nothing moved,
 * when there is no row to measure against.
 */
export function placeRow(node: HTMLElement, anchor: RowAnchor): boolean {
  const located = locateRow(node, anchor)
  if (!located) return false
  node.scrollTop += located.target.getBoundingClientRect().top - node.getBoundingClientRect().top - located.offset
  return true
}
