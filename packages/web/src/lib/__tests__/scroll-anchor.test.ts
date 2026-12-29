import { afterEach, describe, expect, it, vi } from 'vitest'
import { captureVisibleAnchor, restoreVisibleAnchor } from '../scroll-anchor'

/**
 * jsdom has no layout engine, so the list is given one: every row is ROW_H tall,
 * the scrollport is VIEWPORT_H tall, and a row's rect is derived from its
 * position in the CURRENT DOM order minus scrollTop. That makes "where is this
 * row on screen" a number the test can read before and after a reflow, which is
 * exactly what the anchor is supposed to hold.
 */

const ATTRIBUTE = 'data-anchor-id'
const ROW_H = 60
const VIEWPORT_H = 600

interface List {
  node: HTMLDivElement
  /** Replace the rendered rows, as a re-sort or a group move would. */
  setRows: (ids: string[]) => void
  /** Distance from the scrollport's top edge to this row's top edge. */
  offsetOf: (id: string) => number
  maxScrollTop: () => number
}

function mountList(ids: string[]): List {
  const node = document.createElement('div')
  document.body.append(node)

  const rowIds = () =>
    Array.from(node.querySelectorAll<HTMLElement>(`[${ATTRIBUTE}]`)).map((row) => row.getAttribute(ATTRIBUTE))
  const scrollHeight = () => rowIds().length * ROW_H
  const maxScrollTop = () => Math.max(0, scrollHeight() - VIEWPORT_H)
  let scrollTop = 0

  Object.defineProperty(node, 'clientHeight', { configurable: true, get: () => VIEWPORT_H })
  Object.defineProperty(node, 'scrollHeight', { configurable: true, get: () => scrollHeight() })
  Object.defineProperty(node, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    // Browsers clamp; without this a restore could park the list past its end.
    set: (next: number) => { scrollTop = Math.max(0, Math.min(next, maxScrollTop())) },
  })

  const setRows = (next: string[]) => {
    node.replaceChildren(...next.map((id) => {
      const row = document.createElement('div')
      row.setAttribute(ATTRIBUTE, id)
      return row
    }))
  }
  setRows(ids)

  const offsetOf = (id: string) => rowIds().indexOf(id) * ROW_H - scrollTop
  const rect = (top: number, height: number) => ({
    top, bottom: top + height, height, left: 0, right: 400, width: 400, x: 0, y: top, toJSON: () => ({}),
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this === node) return rect(0, VIEWPORT_H) as DOMRect
    const id = this.getAttribute(ATTRIBUTE)
    if (!id || rowIds().indexOf(id) < 0) return rect(0, 0) as DOMRect
    return rect(offsetOf(id), ROW_H) as DOMRect
  })

  return { node, setRows, offsetOf, maxScrollTop }
}

function rows(from: number, count: number): string[] {
  return Array.from({ length: count }, (_, k) => `TSK-${from + k}`)
}

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

describe('captureVisibleAnchor', () => {
  it('anchors on the topmost row intersecting the scrollport, not the first row of the list', () => {
    const list = mountList(rows(1, 60))
    list.node.scrollTop = 1230

    const anchor = captureVisibleAnchor(list.node, ATTRIBUTE)

    expect(anchor.id).toBe('TSK-21')
    expect(anchor.offset).toBe(-30)
    expect(anchor.scrollTop).toBe(1230)
  })

  it('carries the attribute it measured with, so a restore cannot read a different one', () => {
    const list = mountList(rows(1, 60))

    expect(captureVisibleAnchor(list.node, ATTRIBUTE).attribute).toBe(ATTRIBUTE)
  })
})

describe('restoreVisibleAnchor', () => {
  it('holds the anchored row at its offset when rows are inserted above it', () => {
    const list = mountList(rows(1, 60))
    list.node.scrollTop = 1230
    const before = list.offsetOf('TSK-21')
    expect(before).toBe(-30)

    const anchor = captureVisibleAnchor(list.node, ATTRIBUTE)
    // A status change re-sorts three rows from below the reader into a group above.
    list.setRows([...rows(58, 3), ...rows(1, 57)])
    restoreVisibleAnchor(list.node, anchor)

    expect(list.offsetOf('TSK-21')).toBe(before)
    expect(list.node.scrollTop).toBe(1230 + 3 * ROW_H)
  })

  it('holds it when rows are removed above it', () => {
    const list = mountList(rows(1, 60))
    list.node.scrollTop = 1230
    const anchor = captureVisibleAnchor(list.node, ATTRIBUTE)

    list.setRows(rows(1, 60).filter((id) => id !== 'TSK-2' && id !== 'TSK-3'))
    restoreVisibleAnchor(list.node, anchor)

    expect(list.offsetOf('TSK-21')).toBe(-30)
    expect(list.node.scrollTop).toBe(1230 - 2 * ROW_H)
  })

  it('shifts by the content-height delta when the anchored row has left the DOM, without snapping to an edge', () => {
    const list = mountList(rows(1, 60))
    list.node.scrollTop = 1230
    const anchor = captureVisibleAnchor(list.node, ATTRIBUTE)
    expect(anchor.id).toBe('TSK-21')

    // The row moved into a collapsed group: it is gone, and the list is shorter.
    list.setRows(rows(1, 60).filter((id) => id !== 'TSK-21'))
    restoreVisibleAnchor(list.node, anchor)

    expect(list.node.scrollTop).toBe(1230 - ROW_H)
    expect(list.node.scrollTop).not.toBe(0)
    expect(list.node.scrollTop).not.toBe(list.maxScrollTop())
  })

  it('leaves the scroll position alone when nothing moved', () => {
    const list = mountList(rows(1, 60))
    list.node.scrollTop = 1230
    const anchor = captureVisibleAnchor(list.node, ATTRIBUTE)

    restoreVisibleAnchor(list.node, anchor)

    expect(list.node.scrollTop).toBe(1230)
  })
})

/**
 * A two-column board: rows are laid out per column, so a row's top is its index
 * within its own column. Column B sits to the right of A; `scrolledRight` moves
 * the scrollport so that only B is in view.
 */
const COLUMN = 'data-col'

interface Board {
  node: HTMLDivElement
  setColumns: (columns: Record<string, string[]>) => void
  offsetOf: (id: string) => number
}

function mountBoard(columns: Record<string, string[]>, scrolledRight = false): Board {
  const node = document.createElement('div')
  document.body.append(node)
  const columnEls = () => Array.from(node.querySelectorAll<HTMLElement>(`[${COLUMN}]`))
  const rowsOf = (col: Element) => Array.from(col.querySelectorAll<HTMLElement>(`[${ATTRIBUTE}]`))
  const tallest = () => Math.max(0, ...columnEls().map((col) => rowsOf(col).length)) * ROW_H
  let scrollTop = 0

  Object.defineProperty(node, 'clientHeight', { configurable: true, get: () => VIEWPORT_H })
  Object.defineProperty(node, 'scrollHeight', { configurable: true, get: () => tallest() })
  Object.defineProperty(node, 'scrollTop', {
    configurable: true,
    get: () => scrollTop,
    set: (next: number) => { scrollTop = Math.max(0, Math.min(next, Math.max(0, tallest() - VIEWPORT_H))) },
  })

  const setColumns = (next: Record<string, string[]>) => {
    node.replaceChildren(...Object.entries(next).map(([name, ids]) => {
      const col = document.createElement('div')
      col.setAttribute(COLUMN, name)
      col.replaceChildren(...ids.map((id) => {
        const row = document.createElement('div')
        row.setAttribute(ATTRIBUTE, id)
        return row
      }))
      return col
    }))
  }
  setColumns(columns)

  const offsetOf = (id: string) => {
    const row = node.querySelector<HTMLElement>(`[${ATTRIBUTE}="${id}"]`)!
    return rowsOf(row.closest(`[${COLUMN}]`)!).indexOf(row) * ROW_H - scrollTop
  }
  const rect = (left: number, top: number, width: number, height: number) => ({
    top, bottom: top + height, height, left, right: left + width, width, x: left, y: top, toJSON: () => ({}),
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    if (this === node) return rect(0, 0, 400, VIEWPORT_H) as DOMRect
    const id = this.getAttribute(ATTRIBUTE)
    if (!id || !node.contains(this)) return rect(0, 0, 0, 0) as DOMRect
    // Column A is the first child: 0..190, or off to the left once the board is scrolled right.
    const index = columnEls().indexOf(this.closest(`[${COLUMN}]`) as HTMLElement)
    const left = index * 210 - (scrolledRight ? 210 : 0)
    return rect(left, offsetOf(id), 190, ROW_H) as DOMRect
  })
  return { node, setColumns, offsetOf }
}

describe('a board of columns', () => {
  it('does not chase an anchored card into another column', () => {
    const board = mountBoard({ todo: rows(1, 60), doing: [] })
    board.node.scrollTop = 1230
    const anchor = captureVisibleAnchor(board.node, ATTRIBUTE, null, COLUMN)
    expect(anchor.id).toBe('TSK-21')

    // The card is dispatched: it leaves the tall column for the top of an empty one.
    board.setColumns({ todo: rows(1, 60).filter((id) => id !== 'TSK-21'), doing: ['TSK-21'] })
    restoreVisibleAnchor(board.node, anchor)

    // Measured in its new column the card sits ~1230px above where it was, which would carry the
    // reader to the top of the board. The column the reader was in only lost one row.
    expect(board.node.scrollTop).toBe(1230 - ROW_H)
  })

  it('measures the next card in the column when the anchored one has left it', () => {
    // A second tall column makes the board's own height say nothing about the reader's column.
    const board = mountBoard({ todo: rows(1, 60), doing: rows(101, 90) })
    board.node.scrollTop = 1230
    const anchor = captureVisibleAnchor(board.node, ATTRIBUTE, null, COLUMN)

    board.setColumns({ todo: rows(1, 60).filter((id) => id !== 'TSK-21'), doing: ['TSK-21', ...rows(101, 90)] })
    restoreVisibleAnchor(board.node, anchor)

    // The card below it is back at its offset, and the board is no shorter: the height delta would have said 0.
    expect(board.offsetOf('TSK-22')).toBe(30)
  })

  it('measures only the rows near the anchor, however long the columns are', () => {
    const board = mountBoard({ todo: rows(1, 400), doing: rows(1001, 400) })
    board.node.scrollTop = 1230
    const measure = vi.mocked(HTMLElement.prototype.getBoundingClientRect)
    measure.mockClear()

    captureVisibleAnchor(board.node, ATTRIBUTE, null, COLUMN)

    // The rows above the anchor, the anchor, its few neighbours and the one that ends the walk: this runs
    // on every scroll event, and a read of every row below the reader forces layout for all of them.
    expect(measure.mock.calls.length).toBeLessThan(40)
  })

  it('still holds a card that stays in its column', () => {
    const board = mountBoard({ todo: rows(1, 60), doing: [] })
    board.node.scrollTop = 1230
    const anchor = captureVisibleAnchor(board.node, ATTRIBUTE, null, COLUMN)

    board.setColumns({ todo: [...rows(58, 3), ...rows(1, 57)], doing: [] })
    restoreVisibleAnchor(board.node, anchor)

    expect(board.offsetOf('TSK-21')).toBe(-30)
  })

  it('anchors on a card the reader can see, not one in a column scrolled out of view', () => {
    const board = mountBoard({ todo: rows(1, 60), doing: rows(101, 60) }, true)
    board.node.scrollTop = 1230

    const anchor = captureVisibleAnchor(board.node, ATTRIBUTE, null, COLUMN)

    expect(anchor.id).toBe('TSK-121')
  })
})
