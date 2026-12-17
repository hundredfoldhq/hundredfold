import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import "@/test/preload-menus"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemStatusWire, WorkItemTreeNodeWire } from "@/lib/api"
import { TodoBoardTabContext } from "@/components/chat/file-open-context"
import { TodoCapabilitiesProvider } from "@/hooks/use-todo-capabilities"
import { memberCapabilities } from "@/lib/todo-capabilities"
import { workItemNode } from "./fixtures/task-wire"
import { SubTasksSection } from "../task-page/subtasks"
import { PENDING_SUBTASK_PREFIX } from "../task-page/use-subtask-mutations"

/* Right-click a sub-task in a Todo's sub-task list: the board card's menu, and "View as board" in a tab of its own. */

vi.mock("../board/sub-board-dialog-lazy", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../board/sub-board-dialog-lazy")>()),
  preloadSubBoardDialog: vi.fn(),
}))

const row = (id: string, status: WorkItemStatusWire = "executing", children: WorkItemTreeNodeWire[] = []) => workItemNode(id, { status, children })

const openTab = vi.fn(() => true)
const onOpenChild = vi.fn()
const onChildStatus = vi.fn()
const onViewBoard = vi.fn()
const dispatchRun = vi.fn()
const scheduleRun = vi.fn()

function Where() {
  const location = useLocation()
  return <span data-testid="where">{location.pathname}{location.search}</span>
}

function renderSection(children: WorkItemTreeNodeWire[], { tabHost = true, capabilities }: { tabHost?: boolean; capabilities?: ReturnType<typeof memberCapabilities> } = {}) {
  const section = (
    <SubTasksSection
      node={{ ...row("TSK-12", "executing"), depth: 0, parentId: null, children }}
      parentDepth={0}
      employees={[]}
      byName={new Map()}
      mobile={false}
      onOpenChild={onOpenChild}
      onChildStatus={onChildStatus}
      onChildAssign={vi.fn()}
      onAddSubTask={vi.fn()}
      onViewBoard={onViewBoard}
      dispatch={{ run: dispatchRun, pending: new Set() }}
      dispatchLater={{ schedule: scheduleRun, sheet: false }}
    />
  )
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={["/todos/TSK-12"]}>
        <TodoBoardTabContext.Provider value={tabHost ? openTab : null}>
          <Routes>
            <Route path="*" element={<>{capabilities ? <TodoCapabilitiesProvider value={capabilities}>{section}</TodoCapabilitiesProvider> : section}<Where /></>} />
          </Routes>
        </TodoBoardTabContext.Provider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const menuOf = async () => within(await screen.findByTestId("board-card-menu"))
const titleOf = (id: string) => within(screen.getByTestId(`subtask-row-${id}`)).getByText(`Item ${id}`)

beforeEach(() => {
  vi.clearAllMocks()
})

describe("sub-task right-click menu", () => {
  it("opens the board card's menu on a right-click, and suppresses the browser's", async () => {
    renderSection([row("TSK-13"), row("TSK-14")])
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 40, clientY: 60 })
    screen.getByTestId("subtask-row-TSK-13").dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    const menu = await menuOf()
    expect(menu.getByText("TSK-13")).toBeTruthy()
    expect(menu.getByTestId("board-card-open")).toBeTruthy()
    // The card's own legal moves, as on the board; the rows only a board card can answer for are absent.
    expect(screen.getAllByTestId(/^board-card-move-/).length).toBeGreaterThan(0)
    expect(screen.queryByTestId("board-card-keep")).toBeNull()
  })

  it("keeps the browser's menu away from the list's own gaps", () => {
    renderSection([row("TSK-13")])
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true })
    screen.getByTestId("subtask-list").dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    expect(screen.queryByTestId("board-card-menu")).toBeNull()
  })

  it("offers View as board only for a sub-task that has sub-tasks of its own", async () => {
    renderSection([row("TSK-13"), row("TSK-14", "executing", [row("TSK-15", "backlog")])])
    fireEvent.contextMenu(screen.getByTestId("subtask-row-TSK-13"))
    await menuOf()
    expect(screen.queryByTestId("board-card-view-board")).toBeNull()
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })
    await waitFor(() => expect(screen.queryByTestId("board-card-menu")).toBeNull())

    fireEvent.contextMenu(screen.getByTestId("subtask-row-TSK-14"))
    await menuOf()
    expect(screen.getByTestId("board-card-view-board")).toBeTruthy()
  })

  it("opens that sub-task's board in a new tab, not in the pop-up", async () => {
    renderSection([row("TSK-14", "executing", [row("TSK-15", "backlog")])])
    fireEvent.contextMenu(screen.getByTestId("subtask-row-TSK-14"))
    await menuOf()
    fireEvent.click(screen.getByTestId("board-card-view-board"))
    await waitFor(() => expect(openTab).toHaveBeenCalledWith("TSK-14"))
    expect(onViewBoard).not.toHaveBeenCalled()
  })

  it("opens the board's tab by its address where the page has no layout to hold one", async () => {
    renderSection([row("TSK-14", "executing", [row("TSK-15", "backlog")])], { tabHost: false })
    fireEvent.contextMenu(screen.getByTestId("subtask-row-TSK-14"))
    await menuOf()
    fireEvent.click(screen.getByTestId("board-card-view-board"))
    await waitFor(() => expect(screen.getByTestId("where").textContent).not.toBe("/todos/TSK-12"))
    expect(screen.getByTestId("where").textContent).toContain("TSK-14")
    expect(onViewBoard).not.toHaveBeenCalled()
  })

  it("opens from the keyboard on a focused title, and gives focus back to it on close", async () => {
    renderSection([row("TSK-14", "executing", [row("TSK-15", "backlog")])])
    const title = titleOf("TSK-14")
    title.focus()
    fireEvent.keyDown(title, { key: "F10", shiftKey: true })
    const menu = await menuOf()
    await waitFor(() => expect(menu.getByTestId("board-card-open")).toBe(document.activeElement))
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })
    await waitFor(() => expect(screen.queryByTestId("board-card-menu")).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(title))

    fireEvent.keyDown(title, { key: "ContextMenu" })
    await menuOf()
  })

  it("does not open from a key on anything but the title", () => {
    renderSection([row("TSK-14")])
    fireEvent.keyDown(screen.getByTestId("subtask-open-TSK-14"), { key: "F10", shiftKey: true })
    expect(screen.queryByTestId("board-card-menu")).toBeNull()
  })

  it("opens the sub-task, moves it through the page's own status change, and dispatches it", async () => {
    renderSection([row("TSK-13", "executing"), row("TSK-14", "backlog")])
    fireEvent.contextMenu(screen.getByTestId("subtask-row-TSK-13"))
    fireEvent.click(await screen.findByTestId("board-card-open"))
    expect(onOpenChild).toHaveBeenCalledWith("TSK-13")
    await waitFor(() => expect(screen.queryByTestId("board-card-menu")).toBeNull())

    fireEvent.contextMenu(screen.getByTestId("subtask-row-TSK-13"))
    fireEvent.click(await screen.findByTestId("board-card-move-in_review"))
    expect(onChildStatus).toHaveBeenCalledWith("TSK-13", "in_review", undefined)
    await waitFor(() => expect(screen.queryByTestId("board-card-menu")).toBeNull())

    fireEvent.contextMenu(screen.getByTestId("subtask-row-TSK-14"))
    fireEvent.click(await screen.findByTestId("board-card-dispatch"))
    expect(dispatchRun).toHaveBeenCalledWith("TSK-14", expect.objectContaining({ refocus: false }))
  })

  it("offers Dispatch later on a backlog sub-task only: its flyout schedules the 1am, and a running one has no row", async () => {
    renderSection([row("TSK-13", "executing"), row("TSK-14", "backlog")])
    fireEvent.contextMenu(screen.getByTestId("subtask-row-TSK-13"))
    await menuOf()
    expect(screen.queryByTestId("board-card-dispatch-later")).toBeNull()
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" })
    await waitFor(() => expect(screen.queryByTestId("board-card-menu")).toBeNull())

    fireEvent.contextMenu(screen.getByTestId("subtask-row-TSK-14"))
    const entry = (await menuOf()).getByTestId("board-card-dispatch-later")
    act(() => entry.focus())
    fireEvent.keyDown(entry, { key: "ArrowRight" })
    fireEvent.click(await screen.findByTestId("board-card-dispatch-later-1am"))
    expect(scheduleRun).toHaveBeenCalledTimes(1)
    const [item, at] = scheduleRun.mock.calls[0]!
    expect(item.id).toBe("TSK-14")
    expect([new Date(at).getHours(), new Date(at).getMinutes()]).toEqual([1, 0])
  })

  it("closes a sub-task over open sub-tasks of its own with the cascade, as the board does", async () => {
    renderSection([row("TSK-14", "executing", [row("TSK-15", "backlog")])])
    fireEvent.contextMenu(screen.getByTestId("subtask-row-TSK-14"))
    const done = await screen.findByTestId("board-card-move-done")
    expect(done.textContent).toContain("also closes 1 open sub-task")
    fireEvent.click(done)
    expect(onChildStatus).toHaveBeenCalledWith("TSK-14", "done", true)
  })

  it("leaves the browser's menu on a sub-task still being created", () => {
    renderSection([{ ...row(`${PENDING_SUBTASK_PREFIX}1`), title: "New one" }, row("TSK-13")])
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true })
    screen.getByTestId("subtask-pending-row").dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
  })

  it("is the operator's: a member's list keeps the browser's menu", () => {
    renderSection([row("TSK-13")], { capabilities: memberCapabilities("collaborator", true) })
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true })
    screen.getByTestId("subtask-row-TSK-13").dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    expect(screen.queryByTestId("board-card-menu")).toBeNull()
  })

  it("leaves a right-click inside the row's open status picker to the picker", async () => {
    renderSection([row("TSK-13")])
    fireEvent.click(screen.getByTestId("subtask-status-TSK-13"))
    const picker = await screen.findByTestId("subtask-status-picker-TSK-13")
    const event = new MouseEvent("contextmenu", { bubbles: true, cancelable: true })
    picker.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    expect(screen.queryByTestId("board-card-menu")).toBeNull()
  })
})
