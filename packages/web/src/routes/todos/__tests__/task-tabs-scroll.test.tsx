import { act, fireEvent, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
import { afterEach, describe, expect, it } from "vitest"
import { TaskTabs, type TaskTabId } from "../task-page/task-tabs"

/* Choosing a tab leaves the page's scroll offset where it was. jsdom has no layout, so the page is
 * modelled: the scroller is 500px of chrome above the tab panel, 400px tall, and a browser pulls its
 * offset back to the new bottom whenever the content shrinks. Each panel's body declares its height. */

const CHROME = 500
const VIEWPORT = 400
const HEIGHTS: Record<TaskTabId, number> = { comments: 3000, activity: 200, subtasks: 150, sessions: 150, files: 120 }

function panelOf(element: HTMLElement) {
  return element.closest<HTMLElement>("[data-tab-panel]")
}

function installLayout(scroller: HTMLElement) {
  let stored = 0
  const heightOf = (element: HTMLElement): number => {
    const panel = panelOf(element)
    if (element === panel) return Math.max(Number.parseFloat(element.style.minHeight) || 0, element.firstElementChild ? heightOf(element.firstElementChild as HTMLElement) : 0)
    return Number(element.querySelector("[data-height]")?.getAttribute("data-height") ?? 0)
  }
  const maxScroll = () => {
    const panel = scroller.querySelector<HTMLElement>("[data-tab-panel]:not(:empty)")
    return Math.max(0, CHROME + (panel ? heightOf(panel) : 0) - VIEWPORT)
  }
  Object.defineProperty(HTMLElement.prototype, "offsetHeight", { configurable: true, get() { return heightOf(this as HTMLElement) } })
  Object.defineProperty(scroller, "clientHeight", { configurable: true, get: () => VIEWPORT })
  Object.defineProperty(scroller, "scrollHeight", { configurable: true, get: () => maxScroll() + VIEWPORT })
  // The browser's clamp: reading the offset gives what the content can still reach.
  Object.defineProperty(scroller, "scrollTop", { configurable: true, get: () => Math.min(stored, maxScroll()), set: (value: number) => { stored = value } })
  return { scrollTo: (top: number) => { stored = top }, setStored: (top: number) => { stored = top } }
}

let setTabFromCode: (tab: TaskTabId) => void = () => {}

function Page() {
  const [tab, setTab] = useState<TaskTabId>("comments")
  setTabFromCode = setTab
  return (
    <div data-scrollable data-testid="scroller">
      <TaskTabs
        value={tab}
        onChange={setTab}
        counts={{}}
        mobile={false}
        panels={{
          comments: () => <div data-height={HEIGHTS.comments}>comments</div>,
          activity: () => <div data-height={HEIGHTS.activity}>activity</div>,
          subtasks: () => <div data-height={HEIGHTS.subtasks}>subtasks</div>,
          sessions: () => <div data-height={HEIGHTS.sessions}>sessions</div>,
          files: () => <div data-height={HEIGHTS.files}>files</div>,
        }}
      />
    </div>
  )
}

function setup(offset: number) {
  render(<Page />)
  const scroller = screen.getByTestId("scroller")
  const layout = installLayout(scroller)
  layout.scrollTo(offset)
  return { scroller, layout }
}

afterEach(() => { delete (HTMLElement.prototype as { offsetHeight?: number }).offsetHeight })

describe("Todo tabs keep the scroll offset", () => {
  it("leaves the offset where it was when a shorter tab is chosen by the pointer", async () => {
    const { scroller } = setup(1500)
    await userEvent.click(screen.getByRole("tab", { name: "Activity" }))
    expect(screen.getByTestId("task-tab-activity").textContent).toBe("activity")
    expect(scroller.scrollTop).toBe(1500)
  })

  it("holds it for a tab chosen from the keyboard, by Enter and by the arrow keys", async () => {
    const { scroller } = setup(1500)
    screen.getByRole("tab", { name: "Comments" }).focus()
    await userEvent.keyboard("{ArrowRight}")
    expect(screen.getByRole("tab", { name: "Activity" }).getAttribute("aria-selected")).toBe("true")
    expect(scroller.scrollTop).toBe(1500)
    await userEvent.keyboard("{ArrowRight}")
    expect(screen.getByTestId("task-tab-subtasks").textContent).toBe("subtasks")
    expect(scroller.scrollTop).toBe(1500)
    screen.getByRole("tab", { name: "Files" }).focus()
    await userEvent.keyboard("{Enter}")
    expect(screen.getByTestId("task-tab-files").textContent).toBe("files")
    expect(scroller.scrollTop).toBe(1500)
  })

  it("holds it for a tap, and through every tab in turn and back to the tall one", async () => {
    const { scroller } = setup(1500)
    for (const name of ["Activity", "Files", "Sessions", "Sub-Todos", "Comments"]) {
      fireEvent.pointerDown(screen.getByRole("tab", { name }), { pointerType: "touch" })
      await userEvent.click(screen.getByRole("tab", { name }))
      expect(scroller.scrollTop).toBe(1500)
    }
  })

  it("does not lengthen the page when the new tab already reaches the offset", async () => {
    const { scroller } = setup(1500)
    await userEvent.click(screen.getByRole("tab", { name: "Activity" }))
    await userEvent.click(screen.getByRole("tab", { name: "Comments" }))
    expect(panelOf(screen.getByText("comments"))?.style.minHeight).toBe("")
    expect(scroller.scrollTop).toBe(1500)
  })

  it("lets the borrowed room go once the reader scrolls back up into the page's own height", async () => {
    const { scroller, layout } = setup(1500)
    await userEvent.click(screen.getByRole("tab", { name: "Files" }))
    const panel = screen.getByTestId("task-tab-files")
    expect(panel.style.minHeight).not.toBe("")
    layout.setStored(100)
    fireEvent.scroll(scroller)
    expect(panel.style.minHeight).toBe("")
  })

  it("keeps nothing from choosing the tab that is already chosen: a later change made by code is not held", async () => {
    const { scroller, layout } = setup(1500)
    await userEvent.click(screen.getByRole("tab", { name: "Comments" }))
    layout.setStored(0)
    fireEvent.scroll(scroller)
    act(() => setTabFromCode("files"))
    expect(screen.getByTestId("task-tab-files").textContent).toBe("files")
    expect(screen.getByTestId("task-tab-files").style.minHeight).toBe("")
    expect(scroller.scrollTop).toBe(0)
  })
})
