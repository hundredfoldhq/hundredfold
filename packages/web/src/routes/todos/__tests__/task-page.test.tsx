import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemDetailWire, WorkItemFullWire, WorkItemTreeNodeWire } from "@/lib/api"
import TaskPage from "../task-page/task-page"
import "@/test/preload-menus"
/* Todos v2 slice 6 stage B — the task page (design-doc §7, task-detail.html).
 * Anatomy: breadcrumb trail from the root tree, banner precedence
 * (blocked only), the banner's asked-for-after
 * reason field (review F6), and the chrome-free rail's read rows. Stage C adds
 * the §8 full-screen push: on mobile the tab bar yields the bottom edge to the
 * fixed comment bar. */

vi.mock("@/components/page-layout", () => ({
  PageLayout: ({ children, hideMobileTabBar }: { children: React.ReactNode; hideMobileTabBar?: boolean }) => (
    <div data-testid="page-layout" data-hide-mobile-tab-bar={hideMobileTabBar ? "true" : "false"}>{children}</div>
  ),
}))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))

const getWorkItem = vi.fn()
const getWorkItemTree = vi.fn()
const setWorkItemStatus = vi.fn()
const listWorkItemAttachments = vi.fn()
const listWorkItemComments = vi.fn()
const listWorkItemSessions = vi.fn()
const dispatchTodo = vi.fn()
const getOrg = vi.fn()
const getSessionTree = vi.fn()
const writeClipboardText = vi.fn()

vi.mock("@/lib/session-tree-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/session-tree-api")>()),
  getWorkItemSessionTree: (...args: unknown[]) => getSessionTree(...args),
}))

const emptyTree = (dispatch: unknown = { allowed: true }) => ({
  roots: [], detached: [], dispatch, directory: {}, truncated: { depth: false, count: false }, totals: { nodes: 0, live: 0 },
})
const HELD = { allowed: false, code: "EXISTING_EXECUTION", reason: "A session is already working this Todo" }

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      getWorkItem: (...args: unknown[]) => getWorkItem(...args),
      getWorkItemTree: (...args: unknown[]) => getWorkItemTree(...args),
      setWorkItemStatus: (...args: unknown[]) => setWorkItemStatus(...args),
      listWorkItemAttachments: (...args: unknown[]) => listWorkItemAttachments(...args),
      listWorkItemComments: (...args: unknown[]) => listWorkItemComments(...args),
      workItemAttachmentUrl: (id: string, attachmentId: string) =>
        `/api/work-items/${id}/attachments/${attachmentId}`,
      listWorkItemSessions: (...args: unknown[]) => listWorkItemSessions(...args),
      dispatchTodo: (...args: unknown[]) => dispatchTodo(...args),
      getDepartments: vi.fn().mockResolvedValue({
        departments: [{ slug: "platform", prefix: "TSK", createdAt: "2026-07-01T00:00:00.000Z", todoCount: 4 }],
      }),
      getOrg: (...args: unknown[]) => getOrg(...args),
      listWorkItems: vi.fn().mockResolvedValue({ workItems: [], total: 0, nextOffset: null }),
    },
  }
})

function full(id: string, overrides: Partial<WorkItemFullWire> = {}): WorkItemFullWire {
  return {
    id,
    version: 3,
    title: `Item ${id}`,
    body: null,
    status: "executing",
    department: "platform",
    assignee: null,
    priority: 2,
    rank: null,
    source: "human",
    sourceRef: null,

    rounds: 1,
    budgetUsd: null,
    createdBy: "operator",
    parentId: null,
    rootId: id,
    depth: 0,
    dueAt: null,
    createdAt: "2026-07-20T08:00:00.000Z",
    updatedAt: "2026-07-23T08:00:00.000Z",
    closedAt: null,
    ...overrides,
  }
}

function detailOf(item: WorkItemFullWire, extra: Partial<WorkItemDetailWire> = {}): WorkItemDetailWire {
  return { workItem: item, spendUsd: 0, events: [], ...extra }
}

function treeNode(item: WorkItemFullWire, children: WorkItemTreeNodeWire[] = []): WorkItemTreeNodeWire {
  return { ...item, children }
}

function renderTask(path = "/todos/TSK-12", state?: Record<string, unknown>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[state ? { pathname: path, state } : path]}>
        <Routes>
          <Route path="/todos/:todoId" element={<TaskPage />} />
          <Route path="/todos/b/:board" element={<div data-testid="board-probe" />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

/** jsdom has no matchMedia; the page's ONE mobile breakpoint is 700px. */
function stubMobileViewport() {
  const mql = (matches: boolean) => ({
    matches,
    media: "",
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })
  window.matchMedia = ((query: string) => mql(query === "(max-width: 700px)")) as unknown as typeof window.matchMedia
}

beforeEach(() => {
  vi.clearAllMocks()
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText: writeClipboardText },
  })
  writeClipboardText.mockResolvedValue(undefined)
  getWorkItemTree.mockImplementation((id: string) =>
    Promise.resolve({ tree: { root: treeNode(full(id)), totals: {}, spendUsd: 0 } }),
  )
  listWorkItemAttachments.mockResolvedValue({ attachments: [] })
  listWorkItemComments.mockResolvedValue({ comments: [], total: 0 })
  listWorkItemSessions.mockResolvedValue([])
  getSessionTree.mockResolvedValue(emptyTree())
  dispatchTodo.mockResolvedValue({ workItemId: "TSK-12", sessionId: "dispatcher-session", status: "running", reused: false })
  getOrg.mockResolvedValue({
    departments: ["platform"],
    employees: [],
    hierarchy: { root: null, sorted: [], warnings: [] },
  })
})

afterEach(() => {
  delete (window as { matchMedia?: unknown }).matchMedia
  delete (navigator as { clipboard?: unknown }).clipboard
})

describe("the task page", () => {
  it("holds ordinary task geometry without reserving a banner until the detail resolves", async () => {
    let resolveDetail!: (detail: WorkItemDetailWire) => void
    getWorkItem.mockImplementation(
      () => new Promise<WorkItemDetailWire>((resolve) => {
        resolveDetail = resolve
      }),
    )
    renderTask()

    expect(screen.getByTestId("task-page-skeleton")).toBeTruthy()
    expect(screen.queryByTestId("task-banner-skeleton")).toBeNull()
    expect(screen.queryByTestId("task-details-toggle")).toBeNull()
    expect(screen.getByTestId("task-activity")).toBeTruthy()

    await act(async () => {
      resolveDetail(detailOf(full("TSK-12")))
    })
    await waitFor(() => expect(screen.queryByTestId("task-page-skeleton")).toBeNull())
    expect(screen.queryByTestId("task-details-toggle")).toBeNull()
    expect(screen.getByTestId("task-body")).toBeTruthy()
    expect(screen.getByTestId("task-activity")).toBeTruthy()
  })

  it("reserves the banner when navigation identifies a banner-bearing task", () => {
    getWorkItem.mockImplementation(() => new Promise(() => {}))
    renderTask("/todos/TSK-12", { bannerExpected: true })

    expect(screen.getByTestId("task-banner-skeleton")).toBeTruthy()
  })

  it("reserves a two-line mobile title while the detail is pending", () => {
    stubMobileViewport()
    getWorkItem.mockImplementation(() => new Promise(() => {}))
    renderTask()

    expect(screen.getByTestId("task-id-skeleton").className).toContain("h-[18px]")
    expect(screen.getByTestId("task-title-skeleton").className).toContain("h-[62px]")
  })

  it("keeps the crumb and chip bands single-height while second-wave data lands", async () => {
    const item = full("TSK-12", { rootId: "TSK-1", parentId: "TSK-1", assignee: "platform-dev" })
    let resolveTree!: (value: { tree: { root: WorkItemTreeNodeWire; totals: {}; spendUsd: number } }) => void
    let resolveSessions!: (value: Array<{ status: string }>) => void
    getWorkItem.mockResolvedValue(detailOf(item))
    getWorkItemTree.mockImplementation(
      () => new Promise((resolve) => {
        resolveTree = resolve
      }),
    )
    listWorkItemSessions.mockImplementation(
      () => new Promise((resolve) => {
        resolveSessions = resolve
      }),
    )
    getOrg.mockResolvedValue({
      departments: ["platform"],
      employees: [{
        name: "platform-dev",
        displayName: "Platform Engineer With A Long Name",
        department: "platform",
        rank: "senior",
        engine: "codex",
        model: "default",
        persona: "Builds the platform",
      }],
      hierarchy: { root: null, sorted: [], warnings: [] },
    })
    renderTask()

    const crumbBefore = await screen.findByTestId("task-crumb-bar")
    const chipsBefore = await screen.findByTestId("task-chip-cluster")
    expect(crumbBefore.className).toContain("min-h-[56px]")
    expect(chipsBefore.className).toContain("max-[700px]:flex-nowrap")
    expect(chipsBefore.querySelectorAll(":scope > *")).toHaveLength(4)

    await act(async () => {
      resolveTree({
        tree: {
          root: treeNode(full("TSK-1"), [treeNode(item)]),
          totals: {},
          spendUsd: 0,
        },
      })
      resolveSessions([{ status: "running" }])
    })

    await waitFor(() => expect(screen.getByTestId("task-crumb-TSK-1")).toBeTruthy())
    expect(screen.getByTestId("task-crumb-bar").className).toBe(crumbBefore.className)
    expect(screen.getByTestId("task-chip-cluster").className).toBe(chipsBefore.className)
    expect(screen.getByTestId("task-chip-cluster").querySelectorAll(":scope > *")).toHaveLength(4)
    expect(screen.getByTestId("chip-working")).toBeTruthy()
  })

  it("renders the breadcrumb (board › ancestors › ID + title) and the title block", async () => {
    const item = full("TSK-22", { title: "Postal-code validation", rootId: "TSK-12", parentId: "TSK-14", depth: 2 })
    getWorkItem.mockResolvedValue(detailOf(item))
    getWorkItemTree.mockResolvedValue({
      tree: {
        root: treeNode(full("TSK-12"), [
          treeNode(full("TSK-14", { parentId: "TSK-12", depth: 1 }), [treeNode(item)]),
        ]),
        totals: {},
        spendUsd: 0,
      },
    })
    renderTask("/todos/TSK-22", { fromBoard: "platform" })

    await waitFor(() => expect(screen.getByTestId("task-title").textContent).toContain("Postal-code validation"))
    expect((screen.getByTestId("task-crumb-board")).textContent).toContain("Platform")
    await waitFor(() => expect(screen.getByTestId("task-crumb-TSK-12")).toBeTruthy())
    expect(screen.getByTestId("task-crumb-TSK-14")).toBeTruthy()
    expect(getWorkItemTree).toHaveBeenCalledWith("TSK-12")
  })

  it("copies the bare desktop ID from the crumb and keeps the menu copy path", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    renderTask()

    await screen.findByTestId("task-title")
    fireEvent.click(screen.getByTestId("task-copy-id"))
    await waitFor(() => expect(writeClipboardText).toHaveBeenCalledWith("TSK-12"))
    expect(screen.getByTestId("task-callout").textContent).toBe("Copied TSK-12")

    writeClipboardText.mockClear()
    fireEvent.pointerDown(screen.getByTestId("task-crumb-more"), { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByText("Copy ID"))
    await waitFor(() => expect(writeClipboardText).toHaveBeenCalledWith("TSK-12"))
  })

  it("copies the bare ID from the mobile ID line with visible confirmation", async () => {
    stubMobileViewport()
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    renderTask()

    await screen.findByTestId("task-title")
    fireEvent.click(screen.getByTestId("task-copy-id-mobile"))
    await waitFor(() => expect(writeClipboardText).toHaveBeenCalledWith("TSK-12"))
    expect(screen.getByTestId("task-callout").textContent).toBe("Copied TSK-12")
  })

  it("renders the document and persistent properties on first paint without a Details toggle", async () => {
    const item = full("TSK-12", {
      assignee: "mason",
      priority: 3,
      budgetUsd: 10,
      body: "A short **markdown** body",
    })
    getWorkItemTree.mockResolvedValue({
      tree: {
        root: treeNode(item, [treeNode(full("TSK-13", { parentId: "TSK-12", depth: 1 }))]),
        totals: {},
        spendUsd: 0,
      },
    })
    listWorkItemAttachments.mockResolvedValue({
      attachments: [{
        id: "wia_1",
        workItemId: "TSK-12",
        commentId: null,
        filename: "proof.png",
        mime: "image/png",
        bytes: 10,
        sha256: "abc",
        storagePath: "/tmp/proof.png",
        uploadedBy: "operator",
        createdAt: "2026-07-20T09:00:00.000Z",
      }],
    })
    getWorkItem.mockResolvedValue({
      ...detailOf(item),
      spendUsd: 4.35,
      labels: [{ id: "lbl_1", name: "build", color: null, department: null, createdAt: "2026-07-01T00:00:00.000Z" }],
    })
    renderTask()

    const chips = await screen.findByTestId("task-chip-cluster")
    expect(chips.textContent).toContain("In progress")
    expect(chips.textContent).toContain("High")
    expect(chips.textContent).toContain("mason")
    expect(chips.textContent).toContain("build")

    expect(screen.queryByTestId("task-details-toggle")).toBeNull()
    expect(screen.getByTestId("task-body")).toBeTruthy()
    expect(await screen.findByTestId("task-subtasks")).toBeTruthy()
    expect(await screen.findByTestId("task-attachments")).toBeTruthy()
    expect(screen.queryByTestId("task-acceptance")).toBeNull()
    expect(screen.queryByTestId("task-relations")).toBeNull()
    expect(screen.getByTestId("task-props-rail")).toBeTruthy()
  })

  it("starts the Dispatcher, shows its linked session, and removes the repeat action while live", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { status: "backlog" })))
    listWorkItemSessions
      .mockResolvedValueOnce([])
      .mockResolvedValue([{ id: "dispatcher-session", employee: "todo-dispatcher", status: "running", title: "Dispatch TSK-12" }])
    getSessionTree.mockResolvedValueOnce(emptyTree()).mockResolvedValue(emptyTree(HELD))
    renderTask()

    fireEvent.click(await screen.findByTestId("rail-dispatch"))

    await waitFor(() => expect(dispatchTodo).toHaveBeenCalledWith("TSK-12"))
    const linked = await screen.findByTestId("rail-dispatch-session")
    expect(linked.textContent).toContain("todo-dispatcher working")
    expect(linked.getAttribute("data-session-id")).toBe("dispatcher-session")
    expect(screen.queryByTestId("rail-dispatch")).toBeNull()
  })

  it("shows a paused session as amber Waiting in the rail and the elapsed chip", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    listWorkItemSessions.mockResolvedValue([
      { id: "paused-session", employee: "todo-dispatcher", status: "waiting", title: "Dispatch TSK-12" },
    ])
    getSessionTree.mockResolvedValue(emptyTree(HELD))
    renderTask()

    const linked = await screen.findByTestId("rail-dispatch-session")
    expect(linked.textContent).toContain("todo-dispatcher waiting")

    const railDot = linked.querySelector("span[aria-hidden]")
    expect(railDot?.getAttribute("style")).toContain("var(--system-yellow)")
    expect(railDot?.className).not.toContain("animate-")

    const chip = screen.getByTestId("chip-working")
    expect(chip.textContent).toContain("Waiting · ")
    expect(chip.className).toContain("text-[var(--system-yellow)]")
    expect(chip.querySelector("span")?.className).not.toContain("animate-")
    // Dispatch stays hidden: a paused session is still a live worker.
    expect(screen.queryByTestId("rail-dispatch")).toBeNull()
  })

  it("keeps a running session's rail and elapsed chip blue and pulsing", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    listWorkItemSessions.mockResolvedValue([
      { id: "running-session", employee: "todo-dispatcher", status: "running", title: "Dispatch TSK-12" },
    ])
    getSessionTree.mockResolvedValue(emptyTree(HELD))
    renderTask()

    const linked = await screen.findByTestId("rail-dispatch-session")
    expect(linked.textContent).toContain("todo-dispatcher working")
    const railDot = linked.querySelector("span[aria-hidden]")
    expect(railDot?.className).toContain("animate-[hundredfold-pulse")

    const chip = screen.getByTestId("chip-working")
    expect(chip.textContent).toContain("Working · ")
    expect(chip.className).toContain("text-[var(--system-blue)]")
  })

  it("an in_review Todo shows no banner and no approval controls", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { status: "in_review" })))
    renderTask()

    await screen.findByTestId("task-page-grid")
    expect(screen.queryByTestId("task-banner-blocked")).toBeNull()
    expect(screen.queryByTestId("task-banner-approval")).toBeNull()
    expect(screen.queryByTestId("task-banner-approve")).toBeNull()
    expect(screen.queryByTestId("task-banner-reject")).toBeNull()
  })

  it("a reason-less blocked item grows the banner reason field; Save PUTs the same status with the note (F6)", async () => {
    const item = full("TSK-12", { status: "blocked" })
    getWorkItem.mockResolvedValue(detailOf(item))
    setWorkItemStatus.mockResolvedValue({ workItem: item, escalated: false })
    renderTask("/todos/TSK-12", { focusBannerReason: true })

    const input = await screen.findByTestId("task-banner-reason")
    await waitFor(() => expect(document.activeElement).toBe(input))
    fireEvent.change(input, { target: { value: "Waiting on vendor keys" } })
    fireEvent.click(screen.getByTestId("task-banner-reason-save"))
    await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-12", "blocked", "Waiting on vendor keys"))
  })

  it("an unfinished reason survives losing focus — only a submit commits it", async () => {
    const item = full("TSK-12", { status: "blocked" })
    getWorkItem.mockResolvedValue(detailOf(item))
    setWorkItemStatus.mockResolvedValue({ workItem: item, escalated: false })
    renderTask("/todos/TSK-12", { focusBannerReason: true })

    const input = await screen.findByTestId("task-banner-reason")
    fireEvent.change(input, { target: { value: "Waiting on ven" } })
    // Switching browser tabs blurs the focused field. That is not a decision.
    fireEvent.blur(input)
    expect(setWorkItemStatus).not.toHaveBeenCalled()
    expect((screen.getByTestId("task-banner-reason") as HTMLInputElement).value).toBe("Waiting on ven")
  })

  it("a blocked item WITH a reason renders it rail-quoted instead of the input", async () => {
    const item = full("TSK-12", { status: "blocked" })
    getWorkItem.mockResolvedValue(detailOf(item, {
      events: [{
        id: "e1", workItemId: "TSK-12", kind: "status_change", fromStatus: "executing",
        toStatus: "blocked", actor: "mason", detail: { note: "Waiting on vendor keys" },
        createdAt: "2026-07-23T07:00:00.000Z",
      }],
    }))
    renderTask()

    const banner = await screen.findByTestId("task-banner-blocked")
    expect((banner).textContent).toContain("Waiting on vendor keys")
    expect(screen.queryByTestId("task-banner-reason")).toBeNull()
  })

  describe("a blocked item says why it stopped, as its card does", () => {
    const hint = { what: "approve the vendor invoice", who: "the operator" }
    const blockedWithNote = (extra: Partial<WorkItemDetailWire>) =>
      detailOf(full("TSK-12", { status: "blocked" }), {
        events: [{
          id: "e1", workItemId: "TSK-12", kind: "status_change", fromStatus: "executing",
          toStatus: "blocked", actor: "mason", detail: { note: "Provider quota" },
          createdAt: "2026-07-23T07:00:00.000Z",
        }],
        ...extra,
      })

    afterEach(() => {
      vi.useRealTimers()
    })

    it("renders the parked-until countdown and the unblock hint in the banner, beside the note", async () => {
      getWorkItem.mockResolvedValue(blockedWithNote({
        parkedUntil: new Date(Date.now() + 2 * 3_600_000 + 14 * 60_000).toISOString(),
        unblockHint: hint,
      }))
      renderTask()

      const banner = await screen.findByTestId("task-banner-blocked")
      expect(screen.getByTestId("park-chip-TSK-12").textContent).toContain("2h 14m")
      const lead = screen.getByTestId("stop-lead-TSK-12")
      expect(lead.textContent).toContain(hint.what)
      expect(lead.textContent).toContain(hint.who)
      expect(banner.contains(lead)).toBe(true)
      expect(banner.textContent).toContain("Provider quota")
    })

    it("shows a long hint whole instead of clipping it to one line as the card does", async () => {
      const long = { what: "approve the vendor invoice for the Q4 hosting renewal before the provider suspends the account", who: "the operator, via the finance portal" }
      getWorkItem.mockResolvedValue(blockedWithNote({ unblockHint: long }))
      renderTask()

      await screen.findByTestId("task-banner-blocked")
      for (const part of ["what", "who"]) {
        const line = screen.getByTestId(`stop-hint-${part}-TSK-12`)
        expect(line.className).not.toMatch(/\btruncate\b/)
        expect(line.className).toContain("whitespace-pre-wrap")
      }
      expect(screen.getByTestId("stop-hint-what-TSK-12").textContent).toBe(long.what)
    })

    it("drops the countdown on its own once the park has passed, and keeps the hint", async () => {
      vi.useFakeTimers({ shouldAdvanceTime: true })
      getWorkItem.mockResolvedValue(blockedWithNote({
        parkedUntil: new Date(Date.now() + 5_000).toISOString(),
        unblockHint: hint,
      }))
      renderTask()

      expect(await screen.findByTestId("park-chip-TSK-12")).toBeTruthy()
      act(() => { vi.advanceTimersByTime(6_000) })
      expect(screen.queryByTestId("park-chip-TSK-12")).toBeNull()
      expect(screen.getByTestId("stop-lead-TSK-12").textContent).toContain(hint.what)
    })

    it("shows no lead for a park that has already passed and no hint", async () => {
      getWorkItem.mockResolvedValue(blockedWithNote({ parkedUntil: new Date(Date.now() - 3_600_000).toISOString() }))
      renderTask()

      expect((await screen.findByTestId("task-banner-blocked")).textContent).toContain("Provider quota")
      expect(screen.queryByTestId("stop-lead-TSK-12")).toBeNull()
      expect(screen.queryByTestId("park-chip-TSK-12")).toBeNull()
    })
  })

  it("rejects a malformed route identifier before any item lookup (isTodoId guard)", async () => {
    renderTask("/todos/not-a-todo")
    expect(await screen.findByText("That's not a Todo ID.")).toBeTruthy()
    expect(getWorkItem).not.toHaveBeenCalled()
  })

  it("unknown ids land on the not-found state, not a crash", async () => {
    getWorkItem.mockRejectedValue(Object.assign(new Error("nf"), { status: 404 }))
    renderTask("/todos/ZZZ-99")
    expect(await screen.findByText(/doesn't exist/)).toBeTruthy()
  })

  it("a transport failure shows a visible Retry — never the missing state — and resolves on retry (cutover migration)", async () => {
    getWorkItem.mockRejectedValueOnce(Object.assign(new Error("socket hang up"), { status: 502 }))
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { title: "Recovered title" })))
    renderTask()
    const error = await screen.findByTestId("task-load-error")
    expect(error.textContent).not.toContain("doesn't exist")
    fireEvent.click(screen.getByTestId("task-load-retry"))
    await waitFor(() => expect(screen.getByTestId("task-title").textContent).toContain("Recovered title"))
  })

  it("the body renders through MarkdownView when present and the quiet placeholder when empty", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12", { body: "Let a buyer **complete** a purchase." })))
    renderTask()
    const body = await screen.findByTestId("task-body")
    await waitFor(() => expect((body).textContent).toContain("complete"))
  })

  it("desktop keeps the tab bar; the in-flow composer is the one composer", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    renderTask()
    await screen.findByTestId("task-chip-cluster")
    expect(screen.getByTestId("page-layout").dataset.hideMobileTabBar).toBe("false")
    expect(screen.getByTestId("task-composer")).toBeTruthy()
    expect(screen.queryByTestId("task-composer-mobile")).toBeNull()
  })

  it("mobile is a full-screen push (§8): the tab bar yields and the fixed comment bar owns the bottom edge", async () => {
    stubMobileViewport()
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    renderTask()
    await screen.findByTestId("task-chip-cluster")
    expect(screen.getByTestId("page-layout").dataset.hideMobileTabBar).toBe("true")
    const bar = screen.getByTestId("task-composer-mobile")
    expect(bar).toBeTruthy()
    // Mock anatomy: paperclip · "+ Comment" capsule · send, in that order.
    expect((screen.getByTestId("composer-input") as HTMLTextAreaElement).placeholder).toBe("Comment")
    expect(screen.getByTestId("composer-attach").getAttribute("aria-label")).toBe("Attach")
    expect(screen.getByTestId("composer-send").getAttribute("aria-label")).toBe("Send")
    expect(screen.queryByTestId("task-composer")).toBeNull()
    for (const testId of [
      "rail-status",
      "rail-priority",
      "rail-assignee",
      "rail-labels",
      "rail-department",
      "rail-due",
      "rail-created-by",
      "rail-spend",
    ]) expect(screen.getByTestId(testId)).toBeTruthy()
    expect(screen.queryByTestId("rail-verify")).toBeNull()
  })
})
