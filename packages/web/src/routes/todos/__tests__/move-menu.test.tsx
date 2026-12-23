import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render as rtlRender, screen, waitFor } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import type { WorkItemCompactWire, WorkItemStatusWire } from "@/lib/api"
import { MoveToMenu } from "../board/move-menu"

function item(status: WorkItemStatusWire): WorkItemCompactWire {
  return {
    id: "TSK-7",
    version: 1,
    title: "Item TSK-7",
    status,
    assignee: null,
    department: "platform",
    source: "human",
    sourceRef: null,
    createdBy: "operator",
    parentId: null,
    rootId: "TSK-7",
    depth: 0,
    dueAt: null,
    labels: [],
    blocked: false,
    updatedAt: "2026-07-23T08:00:00.000Z",
    rank: null,
  }
}

const render = (ui: React.ReactNode) =>
  rtlRender(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>)

const NONE = { openChildren: 0, openDescendants: 0 }
const TWO = { openChildren: 2, openDescendants: 2 }

/** A touch tap: the pointer sequence a finger makes, then the click the browser follows with. */
function tap(element: Element) {
  fireEvent.pointerDown(element, { pointerType: "touch", button: 0, pointerId: 1 })
  fireEvent.pointerUp(element, { pointerType: "touch", button: 0, pointerId: 1 })
  fireEvent.click(element)
}

const open = async () => {
  tap(screen.getByRole("button", { name: "Move TSK-7 to…" }))
  return screen.findByRole("menu")
}
const rowsOf = () => screen.getAllByRole("menuitemradio").map((row) => row.textContent)

describe("the card's Move to… menu", () => {
  it("lists the columns left to right, the current one marked, and only the moves the card can make", async () => {
    render(<MoveToMenu item={item("in_review")} held={NONE} onMove={vi.fn()} />)
    await open()

    // From In review: To do is not a legal manual move; In progress, Blocked, Done and Cancelled are.
    expect(rowsOf()).toEqual(["Blocked", "In progress", "In review", "Done", "Cancelled"])
    expect(screen.getByRole("menuitemradio", { name: "In review" }).getAttribute("aria-checked")).toBe("true")
    expect(screen.getByRole("menuitemradio", { name: "Done" }).getAttribute("aria-checked")).toBe("false")
  })

  it("moves the card on a tap of a column, and nothing for the column it is in", async () => {
    const onMove = vi.fn()
    render(<MoveToMenu item={item("executing")} held={NONE} onMove={onMove} />)
    await open()

    tap(screen.getByRole("menuitemradio", { name: "In progress" }))
    expect(onMove).not.toHaveBeenCalled()

    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
    await open()
    tap(screen.getByRole("menuitemradio", { name: "In review" }))
    await waitFor(() => expect(onMove).toHaveBeenCalledWith(expect.objectContaining({ id: "TSK-7" }), "in_review", undefined))
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
  })

  it("offers a close over open sub-tasks naming how many it also closes, and asks for the cascade when chosen", async () => {
    const onMove = vi.fn()
    render(<MoveToMenu item={item("executing")} held={TWO} onMove={onMove} />)
    await open()

    const done = screen.getByRole("menuitemradio", { name: /Done/ })
    expect(done.getAttribute("aria-disabled")).toBeNull()
    expect(done.textContent).toContain("also closes 2 open sub-tasks")
    tap(done)
    await waitFor(() => expect(onMove).toHaveBeenCalledWith(expect.objectContaining({ id: "TSK-7" }), "done", { cascade: true }))
    // Cancelled is gated outright over open sub-tasks: no cascade for it.
    expect(screen.queryByRole("menu")).toBeNull()
  })

  it("keeps Cancelled gated over open sub-tasks", async () => {
    const onMove = vi.fn()
    render(<MoveToMenu item={item("executing")} held={TWO} onMove={onMove} />)
    await open()
    const cancelled = screen.getByRole("menuitemradio", { name: /Cancelled/ })
    expect(cancelled.getAttribute("aria-disabled")).toBe("true")
    tap(cancelled)
    expect(onMove).not.toHaveBeenCalled()
  })

  it("keeps a tap on the menu from reaching the card around it", async () => {
    const onCardClick = vi.fn()
    render(
      <div onClick={onCardClick}>
        <MoveToMenu item={item("executing")} held={NONE} onMove={vi.fn()} />
      </div>,
    )
    await open()
    tap(screen.getByRole("menuitemradio", { name: "In review" }))
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())
    expect(onCardClick).not.toHaveBeenCalled()
  })
})
