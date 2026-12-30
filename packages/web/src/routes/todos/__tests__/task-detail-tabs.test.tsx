import { latestNotice } from "@/test/notices"
import { Notices } from "@/components/ui/notices"
import "@/test/preload-dialogs"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemAttachmentWire, WorkItemDetailWire, WorkItemFullWire, WorkItemTreeNodeWire } from "@/lib/api"
import type { SessionTreeNodeWire, SessionTreeWire } from "@/lib/session-tree-api"
import TaskPage from "../task-page/task-page"
import { comment, event, run } from "./fixtures/task-wire"

/* Todo detail is the description above one tab row (Comments · Activity · Sub-tasks · Sessions ·
 * Files) beside a rail of properties only. Nothing that has its own tab repeats in the rail, Activity
 * is the history with each run as one plain line, and under 720px of pane width the rail folds into a
 * Properties disclosure above the description. */

vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))

const { state, writes } = vi.hoisted(() => ({
  state: { detail: undefined as unknown, tree: undefined as unknown, sessionTree: undefined as unknown, attachments: [] as unknown[] },
  writes: { update: undefined as unknown as (...args: unknown[]) => Promise<unknown>, addComment: undefined as unknown as (...args: unknown[]) => Promise<unknown>, upload: undefined as unknown as (...args: unknown[]) => Promise<unknown>, editComment: undefined as unknown as (...args: unknown[]) => Promise<unknown> },
}))

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      getWorkItem: () => Promise.resolve(state.detail),
      getWorkItemTree: () => Promise.resolve(state.tree),
      listWorkItemAttachments: () => Promise.resolve({ attachments: state.attachments }),
      listWorkItemComments: vi.fn(),
      addWorkItemComment: (...args: unknown[]) => writes.addComment(...args),
      uploadWorkItemAttachment: (...args: unknown[]) => writes.upload(...args),
      editWorkItemComment: (...args: unknown[]) => writes.editComment(...args),
      workItemAttachmentUrl: (id: string, aid: string) => `/api/work-items/${id}/attachments/${aid}`,
      updateWorkItem: (...args: unknown[]) => writes.update(...args),
      listWorkItemSessions: () => Promise.resolve([]),
      getDepartments: () => Promise.resolve({ departments: [] }),
      getOrg: () => Promise.resolve({
        departments: [],
        employees: [
          { name: "mason", displayName: "Mason", department: "platform", rank: "senior", engine: "codex", model: "m", persona: "p" },
        ],
        hierarchy: { root: null, sorted: [], warnings: [] },
      }),
      listWorkItems: () => Promise.resolve({ workItems: [], total: 0, nextOffset: null }),
      listLabels: () => Promise.resolve({ labels: [] }),
    },
  }
})
vi.mock("@/lib/session-tree-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/session-tree-api")>()
  return { ...actual, getWorkItemSessionTree: () => Promise.resolve(state.sessionTree) }
})

function full(id: string, overrides: Partial<WorkItemFullWire> = {}): WorkItemFullWire {
  return {
    id, version: 3, title: `Item ${id}`, body: "The description", status: "executing", department: null,
    assignee: "mason", priority: 2, rank: null, source: "human", sourceRef: null, rounds: 1, budgetUsd: null,
    createdBy: "operator", parentId: null, rootId: id, depth: 0, dueAt: null,
    createdAt: "2026-07-20T08:00:00.000Z", updatedAt: "2026-07-23T08:00:00.000Z", closedAt: null, ...overrides,
  }
}

function sessionNode(id: string): SessionTreeNodeWire {
  return {
    id, employee: "mason", status: "idle", title: "Working the Todo", role: "execute", workItemId: "TSK-12",
    isRootLink: true, archived: false, backgroundActivity: null, delegatedActivity: null, truncated: null, children: [],
  }
}

function sessionTree(): SessionTreeWire {
  return {
    roots: [sessionNode("session-r1")],
    detached: [],
    dispatch: { allowed: true },
    directory: { "session-r1": { id: "session-r1", employee: "mason", status: "idle", title: null, archived: false, missing: false } },
    truncated: { depth: false, count: false },
    totals: { nodes: 1, live: 0 },
  } as SessionTreeWire
}

function attachment(id: string, filename: string): WorkItemAttachmentWire {
  return {
    id, workItemId: "TSK-12", commentId: null, filename, mime: "text/plain", bytes: 1024, sha256: id,
    storagePath: `/tmp/${filename}`, uploadedBy: "operator", createdAt: "2026-07-22T08:00:00.000Z",
  }
}

function seed() {
  const item = full("TSK-12")
  const child = { ...full("TSK-13", { parentId: "TSK-12", rootId: "TSK-12", depth: 1, title: "A sub-task" }), children: [] }
  state.tree = { tree: { root: { ...item, children: [child] } as WorkItemTreeNodeWire } }
  state.sessionTree = sessionTree()
  state.attachments = [attachment("att-1", "trace.log")]
  state.detail = {
    workItem: item,
    spendUsd: 0,
    events: [
      event("e1", "created", "2026-07-20T08:00:00.000Z", { toStatus: "backlog" }),
      event("e2", "status_change", "2026-07-21T08:00:00.000Z", { fromStatus: "backlog", toStatus: "executing" }),
    ],
    comments: { comments: [comment("c1", "A comment body", "2026-07-21T09:00:00.000Z")], total: 1 },
    runs: [
      run("r1", {
        startedAt: "2026-07-22T08:00:00.000Z",
        endedAt: "2026-07-22T08:40:00.000Z",
        outcome: "completed",
        handoff: { verification: "Peak memory down" },
      }),
    ],
  } as unknown as WorkItemDetailWire
}

function renderTask() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <Notices />
      <MemoryRouter initialEntries={["/todos/TSK-12"]}>
        <Routes>
          <Route path="/todos/:todoId" element={<TaskPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

async function openTab(name: RegExp) {
  const tab = screen.getByRole("tab", { name })
  await act(async () => { fireEvent.click(tab) })
  await waitFor(() => expect(tab.getAttribute("aria-selected")).toBe("true"))
}

beforeEach(() => {
  seed()
  writes.update = () => Promise.resolve({ workItem: (state.detail as WorkItemDetailWire).workItem, replayed: false })
  writes.addComment = () => Promise.resolve({ comment: comment("c9", "sent", "2026-07-23T08:00:00.000Z") })
  writes.upload = () => Promise.resolve({ attachment: attachment("att-9", "trace.txt") })
  writes.editComment = () => Promise.resolve({ comment: comment("c2", "edited", "2026-07-21T10:00:00.000Z") })
})

/** A write the test settles by hand, after whatever it does in between. */
function held() {
  let settle!: (ok: boolean) => void
  const promise = new Promise<unknown>((resolve, reject) => {
    settle = (ok) => (ok ? resolve({ comment: comment("c9", "sent", "2026-07-23T08:00:00.000Z") }) : reject(new Error("gateway down")))
  })
  return { promise, settle }
}

function twoComments() {
  const detail = state.detail as WorkItemDetailWire
  state.detail = { ...detail, comments: { comments: [
    comment("c1", "A comment body", "2026-07-21T09:00:00.000Z"),
    comment("c2", "My own words", "2026-07-21T10:00:00.000Z", { authorKind: "operator", author: "operator" }),
  ], total: 2 } }
}

/** Comments, with a reply to c1 begun: text typed and a file staged. */
async function writeReply(text: string) {
  renderTask()
  await screen.findByTestId("task-props-rail")
  await openTab(/^Comments/)
  fireEvent.click(await screen.findByTestId("activity-reply-c1"))
  fireEvent.change(screen.getByTestId("reply-composer-input"), { target: { value: text } })
  fireEvent.change(screen.getByTestId("reply-composer-file-input"), { target: { files: [new File(["log"], "trace.txt", { type: "text/plain" })] } })
}

describe("Todo detail: one tab row", () => {
  it("has exactly one tab row, with the five tabs in order and Comments selected", async () => {
    renderTask()
    await screen.findByTestId("task-props-rail")
    const lists = screen.getAllByRole("tablist")
    expect(lists).toHaveLength(1)
    const names = within(lists[0]).getAllByRole("tab").map((tab) => tab.querySelector("[data-tab-label]")?.textContent)
    expect(names).toEqual(["Comments", "Activity", "Sub-Todos", "Sessions", "Files"])
    expect(within(lists[0]).getByRole("tab", { name: /^Comments/ }).getAttribute("aria-selected")).toBe("true")
    expect(await screen.findByText("A comment body")).toBeTruthy()
  })

  it("shows the description above the tab row, and keeps it there on every tab", async () => {
    renderTask()
    await screen.findByTestId("task-props-rail")
    const body = screen.getByTestId("task-body")
    const tabs = screen.getByRole("tablist")
    expect(body.textContent).toContain("The description")
    expect(screen.queryByTestId("task-chip-cluster")).toBeNull()
    expect(body.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    for (const name of [/^Activity/, /^Sub-Todos/, /^Sessions/, /^Files/, /^Comments/]) {
      await openTab(name)
      expect(screen.getByTestId("task-body")).toBe(body)
      expect(body.textContent).toContain("The description")
    }
  })

  it("edits the description where it is, on any tab, and saves it", async () => {
    // A starred list is kept byte for byte, so it edits in the raw field.
    const detail = state.detail as WorkItemDetailWire
    state.detail = { ...detail, workItem: { ...detail.workItem, body: "* first" } }
    writes.update = vi.fn((_id: unknown, request: unknown) => {
      const { patch } = request as { patch: { body: string } }
      state.detail = { ...detail, workItem: { ...detail.workItem, body: patch.body, version: 4 } }
      return Promise.resolve({ workItem: (state.detail as WorkItemDetailWire).workItem, replayed: false })
    })
    renderTask()
    await screen.findByTestId("task-props-rail")
    await openTab(/^Activity/)

    fireEvent.click(screen.getByTestId("task-body-read"))
    const field = await screen.findByTestId("task-body-raw-edit", {}, { timeout: 5000 })
    expect(screen.getByTestId("task-body").contains(field)).toBe(true)
    fireEvent.change(field, { target: { value: "* first\n* second" } })
    fireEvent.blur(field)

    await waitFor(() => expect(writes.update).toHaveBeenCalledWith("TSK-12", expect.objectContaining({ patch: { body: "* first\n* second" }, expectedVersion: 3 })))
    await waitFor(() => expect(screen.getByTestId("task-body-read").textContent).toContain("second"))
    expect(screen.getByRole("tab", { name: /^Activity/ }).getAttribute("aria-selected")).toBe("true")
  }, 10000)

  it("puts the comment thread and its composer on Comments", async () => {
    renderTask()
    await screen.findByTestId("task-props-rail")
    await openTab(/^Comments/)
    expect(await screen.findByText("A comment body")).toBeTruthy()
    expect(screen.getByTestId("composer-input")).toBeTruthy()
  })

  it("puts sub-tasks, sessions and files on their own tabs", async () => {
    renderTask()
    await screen.findByTestId("task-props-rail")
    await openTab(/^Sub-Todos/)
    expect(await screen.findByText("A sub-task")).toBeTruthy()
    await openTab(/^Sessions/)
    expect(await screen.findByTestId("session-tree")).toBeTruthy()
    await openTab(/^Files/)
    expect(await screen.findByTestId("task-attachments")).toBeTruthy()
  })
})

describe("Todo detail: a draft on Comments", () => {
  it("survives a switch to another tab and back: the text, the reply target, the staged files and an edit", async () => {
    twoComments()
    renderTask()
    await screen.findByTestId("task-props-rail")
    await openTab(/^Comments/)

    fireEvent.click(await screen.findByTestId("activity-reply-c1"))
    fireEvent.change(screen.getByTestId("reply-composer-input"), { target: { value: "half-written comment" } })
    const staged = new File(["log"], "trace.txt", { type: "text/plain" })
    fireEvent.change(screen.getByTestId("reply-composer-file-input"), { target: { files: [staged] } })
    fireEvent.click(screen.getByTestId("activity-edit-start-c2"))
    fireEvent.change(screen.getByTestId("activity-edit-c2"), { target: { value: "My edited words" } })

    await openTab(/^Activity/)
    expect(screen.queryByTestId("reply-composer-input")).toBeNull()
    await openTab(/^Comments/)

    expect((screen.getByTestId("reply-composer-input") as HTMLTextAreaElement).value).toBe("half-written comment")
    expect(screen.getByTestId("reply-composer-input").getAttribute("aria-label")).toBe("Reply")
    expect(screen.getByTestId("reply-composer-card").className).toContain("composer-card-active")
    expect(screen.getByTestId("reply-composer-pending").textContent).toContain("trace.txt")
    expect((screen.getByTestId("activity-edit-c2") as HTMLTextAreaElement).value).toBe("My edited words")
  })
})

describe("Todo detail: a send that settles after its tab has gone", () => {
  it("leaves an empty composer once it lands, with no reply target or staged files", async () => {
    twoComments()
    const send = held()
    writes.addComment = () => send.promise
    await writeReply("sent while switching")
    fireEvent.click(screen.getByTestId("reply-composer-send"))

    await openTab(/^Activity/)
    await act(async () => { send.settle(true) })
    await openTab(/^Comments/)

    expect((screen.getByTestId("composer-input") as HTMLTextAreaElement).value).toBe("")
    expect(screen.getByTestId("composer-input").getAttribute("aria-label")).toBe("Add a comment")
    expect(screen.queryByTestId("composer-pending")).toBeNull()
    expect(screen.queryByTestId("reply-composer-input")).toBeNull()
    fireEvent.click(screen.getByTestId("activity-reply-c1"))
    expect((screen.getByTestId("reply-composer-input") as HTMLTextAreaElement).value).toBe("")
    expect(screen.queryByTestId("reply-composer-pending")).toBeNull()
  })

  it("puts a failed send's draft back, reply target and files with it", async () => {
    twoComments()
    const send = held()
    writes.addComment = () => send.promise
    await writeReply("this one fails")
    fireEvent.click(screen.getByTestId("reply-composer-send"))
    expect(screen.queryByTestId("reply-composer-input")).toBeNull()

    await openTab(/^Activity/)
    await act(async () => { send.settle(false) })
    await openTab(/^Comments/)

    expect((screen.getByTestId("reply-composer-input") as HTMLTextAreaElement).value).toBe("this one fails")
    expect(screen.getByTestId("reply-composer-input").getAttribute("aria-label")).toBe("Reply")
    expect(screen.getByTestId("reply-composer-pending").textContent).toContain("trace.txt")
    expect(latestNotice()).toBeTruthy()
  })

  it("closes a saved edit, even when the tab switches before the save settles", async () => {
    twoComments()
    const save = held()
    writes.editComment = () => save.promise
    renderTask()
    await screen.findByTestId("task-props-rail")
    await openTab(/^Comments/)
    fireEvent.click(await screen.findByTestId("activity-edit-start-c2"))
    fireEvent.change(screen.getByTestId("activity-edit-c2"), { target: { value: "My edited words" } })
    fireEvent.click(screen.getByTestId("activity-edit-save-c2"))

    await openTab(/^Activity/)
    await act(async () => { save.settle(true) })
    await openTab(/^Comments/)

    expect(screen.queryByTestId("activity-edit-c2")).toBeNull()
  })
})

describe("Todo detail: Activity", () => {
  it("shows field changes old → new and each run as one card with its handoff", async () => {
    renderTask()
    await screen.findByTestId("task-props-rail")
    await openTab(/^Activity/)
    const activity = await screen.findByTestId("task-activity")
    await waitFor(() => expect(within(activity).getByTestId("run-r1").textContent).toMatch(/Mason worked on this.*Completed/))
    expect(within(activity).getByTestId("run-handoff-r1").textContent).toContain("Peak memory down")
    expect(within(activity).getByTestId("whisper-e2").textContent).toMatch(/changed status To do → In progress/)
    expect(activity.textContent).not.toMatch(/Run \d|Run started/)
    // The top row is the only one: no second tab row or filter bar under Activity.
    expect(screen.getAllByRole("tablist")).toHaveLength(1)
    expect(activity.querySelector("[aria-pressed]")).toBeNull()
  })

  it("names an attempt still in flight as working, with no outcome", async () => {
    const detail = state.detail as WorkItemDetailWire
    state.detail = { ...detail, runs: [run("r2", { endedAt: null, outcome: null })] }
    renderTask()
    await screen.findByTestId("task-props-rail")
    await openTab(/^Activity/)
    await waitFor(() => expect(screen.getByTestId("run-r2").textContent).toMatch(/is working on this.*Running/))
  })
})

describe("Todo detail: the rail holds properties only", () => {
  it("renders no session tree, attachments, sub-tasks, comments or activity", async () => {
    renderTask()
    const rail = await screen.findByTestId("task-props-rail")
    await waitFor(() => expect(within(rail).getByTestId("rail-dispatch")).toBeTruthy())
    expect(within(rail).getByTestId("rail-status")).toBeTruthy()
    expect(within(rail).getByTestId("rail-priority")).toBeTruthy()
    expect(within(rail).getByTestId("rail-start")).toBeTruthy()
    expect(within(rail).getByTestId("rail-due")).toBeTruthy()
    expect(within(rail).queryByTestId("session-tree")).toBeNull()
    expect(within(rail).queryByTestId("task-attachments")).toBeNull()
    expect(within(rail).queryByTestId("task-subtasks")).toBeNull()
    expect(within(rail).queryByTestId("task-activity")).toBeNull()
    expect(within(rail).queryByText("A comment body")).toBeNull()
  })

  it("groups the start and the deadline under Schedule", async () => {
    renderTask()
    const rail = await screen.findByTestId("task-props-rail")
    const schedule = within(rail).getByTestId("rail-schedule")
    expect(within(schedule).getByTestId("rail-start")).toBeTruthy()
    expect(within(schedule).getByTestId("rail-due")).toBeTruthy()
  })
})

describe("Todo detail: a narrow pane", () => {
  const RealObserver = globalThis.ResizeObserver
  afterEach(() => { globalThis.ResizeObserver = RealObserver })

  /** A pane `width` wide, whose content box is 80px narrower (the page's side padding).
   *  Returns a resize: every element already observed is reported again at the new width. */
  function paneWidth(width: number): (next: number) => void {
    let current = width
    const reports = new Set<() => void>()
    globalThis.ResizeObserver = class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) {
        const report = () => {
          const entry = { target, contentRect: { width: current - 80 }, borderBoxSize: [{ inlineSize: current, blockSize: 900 }] }
          this.callback([entry as unknown as ResizeObserverEntry], this as unknown as ResizeObserver)
        }
        reports.add(report)
        report()
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    return (next) => {
      current = next
      act(() => reports.forEach((report) => report()))
    }
  }

  it("keeps the rail beside the tabs at 720px and wider, padding included", async () => {
    paneWidth(760)
    renderTask()
    const rail = await screen.findByTestId("task-props-rail")
    expect(screen.getByRole("tablist").closest("main")!.contains(rail)).toBe(false)
    expect(screen.queryByTestId("task-properties-toggle")).toBeNull()
    // With the rail beside the page there is no chip row under the title repeating it.
    expect(screen.queryByTestId("task-chip-cluster")).toBeNull()
  })

  it("folds by the scroller's width, which a scrollbar does not change, so the fold cannot feed itself", async () => {
    // An 8px scrollbar: the scroller is over the threshold while the grid inside it is under.
    globalThis.ResizeObserver = class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) {
        const inlineSize = target.getAttribute("data-testid") === "task-page-scroll" ? 724 : 716
        const entry = { target, contentRect: { width: inlineSize }, borderBoxSize: [{ inlineSize, blockSize: 900 }] }
        this.callback([entry as unknown as ResizeObserverEntry], this as unknown as ResizeObserver)
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
    renderTask()
    expect(await screen.findByTestId("task-props-rail")).toBeTruthy()
    expect(screen.queryByTestId("task-properties-toggle")).toBeNull()
  })

  it("shows the chip row while the fold is shut and the rail instead of it once it is open, never both", async () => {
    paneWidth(719)
    renderTask()
    const toggle = await screen.findByTestId("task-properties-toggle")
    expect(screen.getByTestId("task-chip-cluster")).toBeTruthy()
    expect(screen.getAllByTestId("chip-status")).toHaveLength(1)
    expect(screen.queryByTestId("rail-status")).toBeNull()

    fireEvent.click(toggle)
    expect(screen.getByTestId("rail-status")).toBeTruthy()
    expect(screen.queryByTestId("task-chip-cluster")).toBeNull()
    expect(screen.queryByTestId("chip-status")).toBeNull()

    fireEvent.click(toggle)
    expect(screen.getByTestId("task-chip-cluster")).toBeTruthy()
    expect(screen.queryByTestId("rail-status")).toBeNull()
  })

  it("folds the rail into a Properties disclosure above the description under 720px", async () => {
    paneWidth(719)
    renderTask()
    const toggle = await screen.findByTestId("task-properties-toggle")
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
    expect(screen.queryByTestId("task-props-rail")).toBeNull()
    expect(toggle.compareDocumentPosition(screen.getByTestId("task-body")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    fireEvent.click(toggle)
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
    const rail = screen.getByTestId("task-props-rail")
    expect(rail.compareDocumentPosition(screen.getByTestId("task-body")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // It stays open whichever tab is selected, and closes on its own control.
    await openTab(/^Files/)
    expect(screen.getByTestId("task-props-rail")).toBeTruthy()
    fireEvent.click(toggle)
    expect(screen.queryByTestId("task-props-rail")).toBeNull()
  })

  it("opens the folded rail when a chip asks for its picker", async () => {
    paneWidth(719)
    renderTask()
    await screen.findByTestId("task-properties-toggle")
    fireEvent.click(screen.getByTestId("chip-priority"))
    expect(await screen.findByTestId("picker-priority")).toBeTruthy()
    expect(screen.getByTestId("task-properties-toggle").getAttribute("aria-expanded")).toBe("true")
    expect(screen.getByTestId("task-props-rail").contains(screen.getByTestId("rail-priority"))).toBe(true)
  })

  it("still opens a chip's picker after the rail was collapsed from the keyboard with one open", async () => {
    paneWidth(719)
    renderTask()
    await screen.findByTestId("task-properties-toggle")
    fireEvent.click(screen.getByTestId("chip-status"))
    await screen.findByTestId("picker-status")
    // Enter on the focused toggle is a click with no pointer press, so nothing else closed the picker.
    fireEvent.click(screen.getByTestId("task-properties-toggle"))
    expect(screen.queryByTestId("task-props-rail")).toBeNull()

    fireEvent.click(screen.getByTestId("chip-priority"))
    expect(await screen.findByTestId("picker-priority")).toBeTruthy()
  })

  it("stays collapsed when a pane narrows after a picker was used in the side rail", async () => {
    const resize = paneWidth(900)
    renderTask()
    await screen.findByTestId("task-props-rail")
    fireEvent.click(screen.getByTestId("rail-priority"))
    await screen.findByTestId("picker-priority")
    fireEvent.click(screen.getByTestId("rail-priority"))
    await waitFor(() => expect(screen.queryByTestId("picker-priority")).toBeNull())

    resize(719)
    expect(screen.getByTestId("task-properties-toggle").getAttribute("aria-expanded")).toBe("false")
  })
})
