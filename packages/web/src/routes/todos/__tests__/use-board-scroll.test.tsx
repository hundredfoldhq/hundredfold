import { act, fireEvent, render } from "@testing-library/react"
import { NavigationType } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { clearBoardScrollCache } from "../board/board-route"
import { useBoardScroll } from "../board/use-board-scroll"

/**
 * Where the reader is on a board when it is shown again (another tab was in front, a card's page was
 * opened and closed). jsdom has no layout engine, so the board is given one: every card is ROW_H tall
 * and sits at its index in the CURRENT DOM order minus scrollTop.
 */

const ROW_H = 60
const VIEWPORT_H = 600

type Columns = Record<string, string[]>

function install(scroller: HTMLDivElement) {
  const columns = () => Array.from(scroller.querySelectorAll<HTMLElement>("[data-board-column]"))
  const cardsOf = (column: Element) => Array.from(column.querySelectorAll<HTMLElement>("[data-board-card]"))
  const tallest = () => Math.max(0, ...columns().map((column) => cardsOf(column).length)) * ROW_H
  let scrollTop = 0
  Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => VIEWPORT_H })
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => tallest() })
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (next: number) => { scrollTop = Math.max(0, Math.min(next, Math.max(0, tallest() - VIEWPORT_H))) },
  })
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (this === scroller) return { top: 0, bottom: VIEWPORT_H, left: 0, right: 400, height: VIEWPORT_H, width: 400, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    const column = this.closest("[data-board-column]")
    if (!this.hasAttribute("data-board-card") || !column) return { top: 0, bottom: 0, left: 0, right: 0, height: 0, width: 0, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
    const top = cardsOf(column).indexOf(this) * ROW_H - scroller.scrollTop
    const left = columns().indexOf(column as HTMLElement) * 210
    return { top, bottom: top + ROW_H, left, right: left + 190, height: ROW_H, width: 190, x: left, y: top, toJSON: () => ({}) } as DOMRect
  })
}

function Board({ columns, dragging = false }: { columns: Columns; dragging?: boolean }) {
  const { boardScrollRef, onBoardScroll } = useBoardScroll("everything", NavigationType.Pop, { dragging, attention: false })
  return (
    <div
      data-testid="scroller"
      ref={(el) => {
        boardScrollRef.current = el
        if (el && !el.hasAttribute("data-laid-out")) {
          el.setAttribute("data-laid-out", "")
          install(el)
        }
      }}
      onScroll={onBoardScroll}
    >
      {Object.entries(columns).map(([name, ids]) => (
        <section key={name} data-board-column={name}>
          {ids.map((id) => <div key={id} data-board-card={id} />)}
        </section>
      ))}
    </div>
  )
}

const cards = (from: number, count: number) => Array.from({ length: count }, (_, k) => `TSK-${from + k}`)
const backlog = (from: number, count: number): Columns => ({ backlog: cards(from, count), executing: [] })
const offsetOf = (scroller: HTMLElement, id: string) => scroller.querySelector<HTMLElement>(`[data-board-card="${id}"]`)!.getBoundingClientRect().top

/** A ResizeObserver the test fires by hand: jsdom has none. */
let resizeCallbacks: Array<() => void> = []
class FakeResizeObserver {
  private readonly callback: () => void
  constructor(callback: () => void) { this.callback = callback }
  observe() { resizeCallbacks.push(this.callback) }
  disconnect() { resizeCallbacks = resizeCallbacks.filter((cb) => cb !== this.callback) }
  unobserve() {}
}

beforeEach(() => { clearBoardScrollCache(); resizeCallbacks = []; vi.stubGlobal("ResizeObserver", FakeResizeObserver) })
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); document.body.replaceChildren() })


describe("a board shown again", () => {
  it("puts the reader back on the card they were on when the cards above it are not what they were", () => {
    const first = render(<Board columns={backlog(1, 60)} />)
    const scroller = first.getByTestId("scroller")
    act(() => { scroller.scrollTop = 8.5 * ROW_H; fireEvent.scroll(scroller) })
    first.unmount()

    // Shown again with two cards fewer above the one the reader was on (a Todo moved on while the board
    // was out of sight): the same pixel offset is two cards further on.
    const second = render(<Board columns={backlog(3, 58)} />)

    const again = second.getByTestId("scroller")
    expect(offsetOf(again, "TSK-9")).toBe(-30)
    expect(again.scrollTop).toBe(6.5 * ROW_H)
  })

  it("falls back to the remembered offset when the card and its neighbours are gone", () => {
    const first = render(<Board columns={backlog(1, 60)} />)
    const scroller = first.getByTestId("scroller")
    act(() => { scroller.scrollTop = 8.5 * ROW_H; fireEvent.scroll(scroller) })
    first.unmount()

    const second = render(<Board columns={{ backlog: cards(1, 60).filter((id) => !["TSK-9", "TSK-10", "TSK-11", "TSK-12"].includes(id)), executing: [] }} />)

    expect(second.getByTestId("scroller").scrollTop).toBe(8.5 * ROW_H)
  })

  it("does not follow the card into another column when it moved while the board was out of view", () => {
    const first = render(<Board columns={backlog(1, 60)} />)
    const scroller = first.getByTestId("scroller")
    act(() => { scroller.scrollTop = 8.5 * ROW_H; fireEvent.scroll(scroller) })
    first.unmount()

    // The card the reader was on was dispatched: it is now the top card of another column. Followed
    // there, the reader would be carried to the top of the board.
    const second = render(<Board columns={{ backlog: cards(1, 60).filter((id) => id !== "TSK-9"), executing: ["TSK-9"] }} />)

    const again = second.getByTestId("scroller")
    // The card below it in its own column is where it was (it stood at +30).
    expect(offsetOf(again, "TSK-10")).toBe(30)
    expect(again.scrollTop).toBe(8 * ROW_H - 30)
  })

  it("holds the card in place while the board settles around it, until the reader takes over", () => {
    const first = render(<Board columns={backlog(1, 60)} />)
    const scroller = first.getByTestId("scroller")
    act(() => { scroller.scrollTop = 8.5 * ROW_H; fireEvent.scroll(scroller) })
    first.unmount()

    const second = render(<Board columns={backlog(1, 60)} />)
    const again = second.getByTestId("scroller")
    expect(offsetOf(again, "TSK-9")).toBe(-30)

    // Cards above it come back smaller once drawn: nothing renders, the board is just shorter.
    again.querySelector('[data-board-card="TSK-1"]')!.remove()
    again.querySelector('[data-board-card="TSK-2"]')!.remove()
    act(() => resizeCallbacks.forEach((cb) => cb()))
    expect(offsetOf(again, "TSK-9")).toBe(-30)

    // The reader scrolls: from here the position is theirs.
    fireEvent.wheel(again)
    again.querySelector('[data-board-card="TSK-3"]')!.remove()
    act(() => resizeCallbacks.forEach((cb) => cb()))
    expect(resizeCallbacks).toHaveLength(0)
    expect(offsetOf(again, "TSK-9")).toBe(-30 - ROW_H)
  })

  it("does not chase the card into another column while it holds", () => {
    const first = render(<Board columns={backlog(1, 60)} />)
    const scroller = first.getByTestId("scroller")
    act(() => { scroller.scrollTop = 8.5 * ROW_H; fireEvent.scroll(scroller) })
    first.unmount()

    const second = render(<Board columns={backlog(1, 60)} />)
    const again = second.getByTestId("scroller")
    const before = again.scrollTop

    // Within the settle window the card is dispatched (moved to another column's top), and the board resizes.
    again.querySelector('[data-board-column="executing"]')!.append(again.querySelector('[data-board-card="TSK-9"]')!)
    act(() => resizeCallbacks.forEach((cb) => cb()))

    expect(again.scrollTop).toBeGreaterThan(before - 2 * ROW_H)
  })

  it("puts the reader where they left it, not on a card from before a drag autoscrolled the board", () => {
    const first = render(<Board columns={backlog(1, 60)} />)
    const scroller = first.getByTestId("scroller")
    act(() => { scroller.scrollTop = 8.5 * ROW_H; fireEvent.scroll(scroller) })
    // A card is lifted: no anchor is taken while it is, and the drag scrolls the board under it.
    first.rerender(<Board columns={backlog(1, 60)} dragging />)
    act(() => { scroller.scrollTop = 20 * ROW_H; fireEvent.scroll(scroller) })
    first.unmount()

    const second = render(<Board columns={backlog(1, 60)} />)

    expect(second.getByTestId("scroller").scrollTop).toBe(20 * ROW_H)
  })
})
