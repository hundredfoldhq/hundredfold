import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import "@/test/preload-dialogs"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError, type WorkItemFullWire, type WorkItemTreeNodeWire } from "@/lib/api"
import { confirmCascadeClose, runConfirmingCascade } from "@/lib/cascade-close-confirm"
import { answerCascadeClose } from "@/test/cascade-close"
import { CascadeCloseHost } from "../cascade-close-host"

/* Closing a Todo that has open sub-Todos asks first. The question is one dialog
 * for every route that can close; what each route does with the answer is
 * covered where the route is (board-card-menu, task-pickers, quick pickers). */

const getWorkItemTree = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { getWorkItemTree: (...args: unknown[]) => getWorkItemTree(...args) } }
})

const node = (id: string, status: WorkItemFullWire["status"], children: WorkItemTreeNodeWire[] = []): WorkItemTreeNodeWire =>
  ({ id, title: `Title of ${id}`, status, children }) as unknown as WorkItemTreeNodeWire
const treeOf = (children: WorkItemTreeNodeWire[]) => ({ tree: { root: node("TSK-1", "in_review", children), totals: {}, spendUsd: 0 } })

function renderHost() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><CascadeCloseHost /></QueryClientProvider>)
}

beforeEach(() => { vi.clearAllMocks(); getWorkItemTree.mockReset() })

describe("the cascade-close confirmation", () => {
  it("counts and lists the open sub-Todos at every depth, leaving out the closed ones", async () => {
    getWorkItemTree.mockResolvedValue(treeOf([node("TSK-2", "executing", [node("TSK-3", "backlog")]), node("TSK-4", "done")]))
    renderHost()
    let answer!: Promise<boolean>
    act(() => { answer = confirmCascadeClose("TSK-1") })

    await waitFor(() => expect(screen.getByTestId("cascade-close-message").textContent).toBe("This will also close 2 sub-Todos. Are you sure?"))
    await waitFor(() => expect(screen.getByTestId("cascade-close-list").textContent).toContain("TSK-3"))
    expect(screen.getByTestId("cascade-close-list").textContent).toContain("TSK-2")
    expect(screen.getByTestId("cascade-close-list").textContent).not.toContain("TSK-4")
    await answerCascadeClose("cancel")
    await expect(answer).resolves.toBe(false)
  })

  it("says 1 sub-Todo in the singular and lists only the first few of many", async () => {
    getWorkItemTree.mockResolvedValue(treeOf([node("TSK-2", "executing")]))
    renderHost()
    act(() => { void confirmCascadeClose("TSK-1") })
    await waitFor(() => expect(screen.getByTestId("cascade-close-message").textContent).toBe("This will also close 1 sub-Todo. Are you sure?"))
    await answerCascadeClose("cancel")

    getWorkItemTree.mockResolvedValue(treeOf(Array.from({ length: 11 }, (_, i) => node(`TSK-${i + 10}`, "backlog"))))
    act(() => { void confirmCascadeClose("TSK-1") })
    await waitFor(() => expect(screen.getByTestId("cascade-close-message").textContent).toContain("11 sub-Todos"))
    expect(screen.getByTestId("cascade-close-list").textContent).toContain("and 3 more")
  })

  it("resolves true on Confirm and false on Cancel or Escape, and closes either way", async () => {
    getWorkItemTree.mockResolvedValue(treeOf([node("TSK-2", "backlog")]))
    renderHost()

    let confirmed!: Promise<boolean>
    act(() => { confirmed = confirmCascadeClose("TSK-1") })
    await answerCascadeClose("confirm")
    await expect(confirmed).resolves.toBe(true)
    await waitFor(() => expect(screen.queryByTestId("cascade-close-dialog")).toBeNull())

    let escaped!: Promise<boolean>
    act(() => { escaped = confirmCascadeClose("TSK-1") })
    await screen.findByTestId("cascade-close-dialog")
    fireEvent.keyDown(document, { key: "Escape" })
    await expect(escaped).resolves.toBe(false)
  })

  it("holds Confirm until the sub-Todos are counted, and still asks when the count cannot be read", async () => {
    let fail!: (error: unknown) => void
    getWorkItemTree.mockReturnValue(new Promise((_resolve, reject) => { fail = reject }))
    renderHost()
    act(() => { void confirmCascadeClose("TSK-1") })

    expect((await screen.findByTestId("cascade-close-confirm") as HTMLButtonElement).disabled).toBe(true)
    await act(async () => fail(new ApiError(503, "unavailable")))
    await waitFor(() => expect(screen.getByTestId("cascade-close-message").textContent).toBe("This will also close its open sub-Todos. Are you sure?"))
    expect((screen.getByTestId("cascade-close-confirm") as HTMLButtonElement).disabled).toBe(false)
  })

  it("counts afresh every time the same Todo is asked about, never offering a stale count", async () => {
    getWorkItemTree.mockResolvedValueOnce(treeOf([node("TSK-2", "backlog")]))
    renderHost()
    act(() => { void confirmCascadeClose("TSK-1") })
    await waitFor(() => expect(screen.getByTestId("cascade-close-message").textContent).toContain("1 sub-Todo."))
    await answerCascadeClose("cancel")

    let more!: (value: unknown) => void
    getWorkItemTree.mockReturnValueOnce(new Promise((resolve) => { more = resolve }))
    act(() => { void confirmCascadeClose("TSK-1") })
    expect((await screen.findByTestId("cascade-close-confirm") as HTMLButtonElement).disabled).toBe(true)
    expect(screen.getByTestId("cascade-close-message").textContent).toContain("Counting")
    await act(async () => more(treeOf([node("TSK-2", "backlog"), node("TSK-3", "backlog")])))
    await waitFor(() => expect(screen.getByTestId("cascade-close-message").textContent).toContain("2 sub-Todos"))
  })

  it("keeps naming the Todo as it closes, never reading \"Close ?\"", async () => {
    getWorkItemTree.mockResolvedValue(treeOf([node("TSK-2", "backlog")]))
    renderHost()
    const titles = new Set<string>()
    const watch = new MutationObserver(() => {
      const title = document.querySelector('[data-slot="dialog-title"]')?.textContent
      if (title) titles.add(title)
    })
    watch.observe(document.body, { childList: true, subtree: true, characterData: true })
    act(() => { void confirmCascadeClose("TSK-1") })
    await answerCascadeClose("confirm")
    await waitFor(() => expect(screen.queryByTestId("cascade-close-dialog")).toBeNull())
    watch.disconnect()
    expect([...titles]).toEqual(["Close TSK-1?"])
  })

  it("a newer question replaces an older one, which counts as cancelled", async () => {
    getWorkItemTree.mockResolvedValue(treeOf([node("TSK-2", "backlog")]))
    renderHost()
    let first!: Promise<boolean>
    act(() => { first = confirmCascadeClose("TSK-1") })
    await screen.findByTestId("cascade-close-dialog")
    act(() => { void confirmCascadeClose("TSK-9") })
    await expect(first).resolves.toBe(false)
  })
})

describe("runConfirmingCascade", () => {
  it("runs a move that closes nothing else straight away, with no question", () => {
    const run = vi.fn()
    runConfirmingCascade(false, "TSK-1", "done", run)
    runConfirmingCascade(undefined, "TSK-1", "backlog", run)
    expect(run).toHaveBeenCalledTimes(2)
    expect(getWorkItemTree).not.toHaveBeenCalled()
  })

  it("runs a cascade only after Confirm, and never after Cancel", async () => {
    getWorkItemTree.mockResolvedValue(treeOf([node("TSK-2", "backlog")]))
    renderHost()
    const run = vi.fn()

    act(() => runConfirmingCascade(true, "TSK-1", "done", run))
    await answerCascadeClose("cancel")
    await waitFor(() => expect(screen.queryByTestId("cascade-close-dialog")).toBeNull())
    expect(run).not.toHaveBeenCalled()

    act(() => runConfirmingCascade(true, "TSK-1", "done", run))
    expect(run).not.toHaveBeenCalled()
    await answerCascadeClose("confirm")
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1))
  })
})
