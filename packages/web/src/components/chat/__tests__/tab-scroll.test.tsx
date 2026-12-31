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

  it("puts a tab back when it has loaded, however long its outline was there", () => {
    const { rerender, getByTestId } = render(<Tab tabId={TODO_A} />)
    scroll(getByTestId("scroller-0"), 900)
    rerender(<Tab tabId={TODO_B} />)
    rerender(<Tab tabId={TODO_A} heights={[]} />)
    frames(4000)
    rerender(<Tab tabId={TODO_A} />)
    frames(20)
    expect(getByTestId("scroller-0").scrollTop).toBe(900)
  })

  it("follows content that is still growing, and does not take the short page for where the reader is", () => {
    const { rerender, getByTestId } = render(<Tab tabId={TODO_A} />)
    scroll(getByTestId("scroller-0"), 900)
    rerender(<Tab tabId={TODO_B} />)
    rerender(<Tab tabId={TODO_A} heights={[800]} />)
    expect(getByTestId("scroller-0").scrollTop).toBe(300)
    fireEvent.scroll(getByTestId("scroller-0"))
    frames(400)
    rerender(<Tab tabId={TODO_A} />)
    frames(20)
    expect(getByTestId("scroller-0").scrollTop).toBe(900)
  })

  it("goes as far down as a shorter page goes at once, and never moves it later", () => {
    const { rerender, getByTestId } = render(<Tab tabId={TODO_A} />)
    scroll(getByTestId("scroller-0"), 2000)
    rerender(<Tab tabId={TODO_B} />)
    rerender(<Tab tabId={TODO_A} heights={[1200]} />)
    expect(getByTestId("scroller-0").scrollTop).toBe(700)
    frames(2000)
    rerender(<Tab tabId={TODO_A} />)
    frames(11_000)
    expect(getByTestId("scroller-0").scrollTop).toBe(700)
  })

  it("keeps following where the browser clamps a page that got shorter for a moment", () => {
    const { rerender, getByTestId } = render(<Tab tabId={TODO_A} />)
    scroll(getByTestId("scroller-0"), 900)
    rerender(<Tab tabId={TODO_B} />)
    rerender(<Tab tabId={TODO_A} />)
    rerender(<Tab tabId={TODO_A} heights={[700]} />)
    getByTestId("scroller-0").scrollTop = 900
    fireEvent.scroll(getByTestId("scroller-0"))
    rerender(<Tab tabId={TODO_A} />)
    frames(20)
    expect(getByTestId("scroller-0").scrollTop).toBe(900)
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

  it("ends when the tab scrolls itself before it is long enough", () => {
    const { rerender, getByTestId } = render(<Tab tabId={TODO_A} />)
    scroll(getByTestId("scroller-0"), 900)
    rerender(<Tab tabId={TODO_B} />)
    rerender(<Tab tabId={TODO_A} heights={[1000]} />)
    getByTestId("scroller-0").scrollTop = 200
    fireEvent.scroll(getByTestId("scroller-0"))
    rerender(<Tab tabId={TODO_A} />)
    frames(2000)
    expect(getByTestId("scroller-0").scrollTop).toBe(200)
  })

  it("ends when a field in the tab takes the focus", () => {
    const tab = (heights: number[]) => (
      <TabStateContext.Provider value={{}}>
        <TabScroll key={TODO_A} doc={doc(TODO_A)}>
          <input aria-label="Comment" />
          {heights.map((height) => <div key="s" data-scrollable data-height={height} data-testid="scroller-0" />)}
        </TabScroll>
      </TabStateContext.Provider>
    )
    const { rerender, getByTestId, getByLabelText } = render(tab([3000]))
    scroll(getByTestId("scroller-0"), 900)
    rerender(<Tab tabId={TODO_B} />)
    rerender(tab([]))
    getByLabelText("Comment").focus()
    rerender(tab([3000]))
    frames(2000)
    expect(getByTestId("scroller-0").scrollTop).toBe(0)
  })

  it("leaves a view that was opened to show something of its own", () => {
    const calendar = (own: boolean) => (
      <TabScroll key="calendar" doc={doc("calendar:")}>
        <div data-scrollable data-height={3000} data-testid="scroller-0" {...(own ? { "data-own-place": "" } : {})} />
      </TabScroll>
    )
    const { rerender, getByTestId } = render(calendar(false))
    scroll(getByTestId("scroller-0"), 900)
    rerender(<Tab tabId={TODO_B} />)
    rerender(calendar(true))
    frames(2000)
    expect(getByTestId("scroller-0").scrollTop).toBe(0)
    forgetTabScroll("calendar:")
  })

  it("ends when the tab goes on to show something else while it is being put back", () => {
    const { rerender, getByTestId } = render(<Tab tabId={CRON} heights={[2000]} state={{ note: "one" }} />)
    scroll(getByTestId("scroller-0"), 900)
    rerender(<Tab tabId={TODO_A} />)
    rerender(<Tab tabId={CRON} heights={[2000]} state={{ note: "one" }} />)
    expect(getByTestId("scroller-0").scrollTop).toBe(900)
    getByTestId("scroller-0").scrollTop = 0
    rerender(<Tab tabId={CRON} heights={[5000]} state={{ note: "two" }} />)
    frames(2000)
    expect(getByTestId("scroller-0").scrollTop).toBe(0)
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
