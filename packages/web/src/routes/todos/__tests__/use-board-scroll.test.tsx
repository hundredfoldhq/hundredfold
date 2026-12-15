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

function install(scroller: HTMLDivElement) {
  const ids = () => Array.from(scroller.querySelectorAll<HTMLElement>("[data-board-card]")).map((el) => el.getAttribute("data-board-card"))
  let scrollTop = 0
  Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => VIEWPORT_H })
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => ids().length * ROW_H })
  Object.defineProperty(scroller, "scrollTop", {
    configurable: true,
    get: () => scrollTop,
    set: (next: number) => { scrollTop = Math.max(0, Math.min(next, Math.max(0, ids().length * ROW_H - VIEWPORT_H))) },
  })
  return () => ids()
}

function Board({ cards }: { cards: string[] }) {
  const { boardScrollRef, onBoardScroll } = useBoardScroll("everything", NavigationType.Pop, { dragging: false, attention: false })
  return (
    <div
      data-testid="scroller"
      ref={(el) => {
        boardScrollRef.current = el
        if (el && !el.hasAttribute("data-laid-out")) {
          el.setAttribute("data-laid-out", "")
          const ids = install(el)
          vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
            const id = this.getAttribute("data-board-card")
            if (this === el) return { top: 0, bottom: VIEWPORT_H, left: 0, right: 400, height: VIEWPORT_H, width: 400, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
            const index = id ? ids().indexOf(id) : -1
            const top = index * ROW_H - el.scrollTop
            return { top, bottom: top + ROW_H, left: 0, right: 400, height: ROW_H, width: 400, x: 0, y: top, toJSON: () => ({}) } as DOMRect
          })
        }
      }}
      onScroll={onBoardScroll}
    >
      <section data-board-column="backlog">
        {cards.map((id) => <div key={id} data-board-card={id} />)}
      </section>
    </div>
  )
}

const cards = (from: number, count: number) => Array.from({ length: count }, (_, k) => `TSK-${from + k}`)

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
    const first = render(<Board cards={cards(1, 60)} />)
    const scroller = first.getByTestId("scroller")
    act(() => { scroller.scrollTop = 8.5 * ROW_H; fireEvent.scroll(scroller) })
    first.unmount()

    // Shown again with two cards fewer above the one the reader was on (a Todo moved on while the board
    // was out of sight): the same pixel offset is two cards further on.
    const second = render(<Board cards={cards(3, 58)} />)

    const again = second.getByTestId("scroller")
    const card = again.querySelector<HTMLElement>('[data-board-card="TSK-9"]')!
    expect(card.getBoundingClientRect().top).toBe(-30)
    expect(again.scrollTop).toBe(6.5 * ROW_H)
  })

  it("falls back to the remembered offset when that card is gone", () => {
    const first = render(<Board cards={cards(1, 60)} />)
    const scroller = first.getByTestId("scroller")
    act(() => { scroller.scrollTop = 8.5 * ROW_H; fireEvent.scroll(scroller) })
    first.unmount()

    const second = render(<Board cards={cards(1, 60).filter((id) => id !== "TSK-9")} />)

    expect(second.getByTestId("scroller").scrollTop).toBe(8.5 * ROW_H)
  })

  it("holds the card in place while the board settles around it, until the reader takes over", () => {
    const first = render(<Board cards={cards(1, 60)} />)
    const scroller = first.getByTestId("scroller")
    act(() => { scroller.scrollTop = 8.5 * ROW_H; fireEvent.scroll(scroller) })
    first.unmount()

    const second = render(<Board cards={cards(1, 60)} />)
    const again = second.getByTestId("scroller")
    const card = () => again.querySelector<HTMLElement>('[data-board-card="TSK-9"]')!
    expect(card().getBoundingClientRect().top).toBe(-30)

    // Cards above it come back smaller once drawn: nothing renders, the board is just shorter.
    again.querySelector('[data-board-card="TSK-1"]')!.remove()
    again.querySelector('[data-board-card="TSK-2"]')!.remove()
    act(() => resizeCallbacks.forEach((cb) => cb()))
    expect(card().getBoundingClientRect().top).toBe(-30)

    // The reader scrolls: from here the position is theirs.
    fireEvent.wheel(again)
    again.querySelector('[data-board-card="TSK-3"]')!.remove()
    act(() => resizeCallbacks.forEach((cb) => cb()))
    expect(resizeCallbacks).toHaveLength(0)
    expect(card().getBoundingClientRect().top).toBe(-30 - ROW_H)
  })
})
