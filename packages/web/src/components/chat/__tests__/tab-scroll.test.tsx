import { act, fireEvent, render } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { TabStateContext } from "@/components/shell/tabs/tab-state"
import { parseDocTabId, type DocTabRef } from "@/routes/chat/layout/tab-kind"
import { forgetTabScroll, TabScroll } from "../tab-scroll"

/* jsdom lays nothing out: each scroller has the heights its attributes give it, and clamps its offset as a browser does. */
const VIEW = 500
const heightOf = (node: Element) => Number(node.getAttribute("data-height") ?? 0)
const offsets = new WeakMap<Element, number>()

const TODO_A = "todo:ABC-1"
const TODO_B = "todo:ABC-2"
const CRON = "app:cron"
const doc = (tabId: string): DocTabRef => parseDocTabId(tabId)!

function Tab({ tabId, heights = [3000], state }: { tabId: string; heights?: number[]; state?: unknown }) {
  return (
    <TabStateContext.Provider value={{ [tabId]: state }}>
      <TabScroll key={tabId} doc={doc(tabId)}>
        {heights.map((height, index) => <div key={index} data-scrollable data-height={height} data-testid={`scroller-${index}`} />)}
      </TabScroll>
    </TabStateContext.Provider>
  )
}

const frames = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })
function scroll(node: HTMLElement, top: number) {
  fireEvent.wheel(node)
  node.scrollTop = top
  fireEvent.scroll(node)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance", "setTimeout", "clearTimeout"] })
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) { return heightOf(this) ? VIEW : 0 })
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockImplementation(function (this: HTMLElement) { return heightOf(this) })
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) { return offsets.get(this) ?? 0 })
  vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, top: number) { offsets.set(this, Math.max(0, Math.min(top, heightOf(this) - VIEW))) })
})
afterEach(() => {
  for (const tabId of [TODO_A, TODO_B, CRON]) forgetTabScroll(tabId)
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe("TabScroll", () => {
  it("puts each tab back where it was left", () => {
    const { rerender, getByTestId } = render(<Tab tabId={TODO_A} />)
    scroll(getByTestId("scroller-0"), 900)
    rerender(<Tab tabId={TODO_B} />)
    expect(getByTestId("scroller-0").scrollTop).toBe(0)
    scroll(getByTestId("scroller-0"), 400)
    rerender(<Tab tabId={TODO_A} />)
    expect(getByTestId("scroller-0").scrollTop).toBe(900)
    rerender(<Tab tabId={TODO_B} />)
    expect(getByTestId("scroller-0").scrollTop).toBe(400)
  })

  it("puts back each scroller of a tab that has several", () => {
    const { rerender, getByTestId } = render(<Tab tabId={CRON} heights={[2000, 3000]} />)
    scroll(getByTestId("scroller-0"), 200)
    scroll(getByTestId("scroller-1"), 1100)
    rerender(<Tab tabId={TODO_A} />)
    rerender(<Tab tabId={CRON} heights={[2000, 3000]} />)
    expect([getByTestId("scroller-0").scrollTop, getByTestId("scroller-1").scrollTop]).toEqual([200, 1100])
  })

  it("waits for a tab that is still loading, and does not take its short page for where the reader is", () => {
    const { rerender, getByTestId } = render(<Tab tabId={TODO_A} />)
    scroll(getByTestId("scroller-0"), 900)
    rerender(<Tab tabId={TODO_B} />)
    rerender(<Tab tabId={TODO_A} heights={[600]} />)
    fireEvent.scroll(getByTestId("scroller-0"))
    frames(1000)
    expect(getByTestId("scroller-0").scrollTop).toBe(0)
    rerender(<Tab tabId={TODO_A} />)
    frames(50)
    expect(getByTestId("scroller-0").scrollTop).toBe(900)
  })

  it("goes as far down as a page that stayed shorter goes", () => {
    const { rerender, getByTestId } = render(<Tab tabId={TODO_A} />)
    scroll(getByTestId("scroller-0"), 2000)
    rerender(<Tab tabId={TODO_B} />)
    rerender(<Tab tabId={TODO_A} heights={[1200]} />)
    frames(11_000)
    expect(getByTestId("scroller-0").scrollTop).toBe(700)
  })

  it("leaves the place to a reader who scrolls first", () => {
    const { rerender, getByTestId } = render(<Tab tabId={TODO_A} />)
    scroll(getByTestId("scroller-0"), 900)
    rerender(<Tab tabId={TODO_B} />)
    rerender(<Tab tabId={TODO_A} heights={[800]} />)
    scroll(getByTestId("scroller-0"), 120)
    rerender(<Tab tabId={TODO_A} />)
    frames(1000)
    expect(getByTestId("scroller-0").scrollTop).toBe(120)
  })

  it("leaves a place the tab scrolls itself to", () => {
    const { rerender, getByTestId } = render(<Tab tabId={TODO_A} />)
    scroll(getByTestId("scroller-0"), 900)
    rerender(<Tab tabId={TODO_B} />)
    rerender(<Tab tabId={TODO_A} />)
    getByTestId("scroller-0").scrollTop = 1500
    frames(1000)
    expect(getByTestId("scroller-0").scrollTop).toBe(1500)
  })

  it("starts at the top where the tab shows something else than it did", () => {
    const { rerender, getByTestId } = render(<Tab tabId={CRON} state={{ job: "one" }} />)
    scroll(getByTestId("scroller-0"), 900)
    rerender(<Tab tabId={TODO_A} />)
    rerender(<Tab tabId={CRON} state={{ job: "two" }} />)
    frames(1000)
    expect(getByTestId("scroller-0").scrollTop).toBe(0)
  })

  it("starts at the top once the tab has been closed", () => {
    const { rerender, getByTestId } = render(<Tab tabId={TODO_A} />)
    scroll(getByTestId("scroller-0"), 900)
    rerender(<Tab tabId={TODO_B} />)
    forgetTabScroll(TODO_A)
    rerender(<Tab tabId={TODO_A} />)
    frames(1000)
    expect(getByTestId("scroller-0").scrollTop).toBe(0)
  })
})
