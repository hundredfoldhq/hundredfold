import "@/test/preload-dialogs"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemAttachmentWire, WorkItemDetailWire, WorkItemFullWire, WorkItemTreeNodeWire } from "@/lib/api"
import type { SessionTreeNodeWire, SessionTreeWire } from "@/lib/session-tree-api"
import TaskPage from "../task-page/task-page"
import { comment, event, run } from "./fixtures/task-wire"

/* Todo detail is one tab row (Overview · Comments · Activity · Sub-tasks · Sessions · Files) beside a
 * rail of properties only. Nothing that has its own tab repeats in the rail, Activity is the history
 * with each run as one plain line, and under 720px of pane width the rail folds into Overview. */

vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))

const { state, writes } = vi.hoisted(() => ({
  state: { detail: undefined as unknown, tree: undefined as unknown, sessionTree: undefined as unknown, attachments: [] as unknown[] },
  writes: { addComment: undefined as unknown as (...args: unknown[]) => Promise<unknown>, upload: undefined as unknown as (...args: unknown[]) => Promise<unknown>, editComment: undefined as unknown as (...args: unknown[]) => Promise<unknown> },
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
      updateWorkItem: vi.fn(),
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
  fireEvent.change(screen.getByTestId("composer-input"), { target: { value: text } })
  fireEvent.change(screen.getByTestId("composer-file-input"), { target: { files: [new File(["log"], "trace.txt", { type: "text/plain" })] } })
}

describe("Todo detail: one tab row", () => {
  it("has exactly one tab row, with the six tabs in order", async () => {
    renderTask()
    await screen.findByTestId("task-props-rail")
    const lists = screen.getAllByRole("tablist")
    expect(lists).toHaveLength(1)
    const names = within(lists[0]).getAllByRole("tab").map((tab) => tab.querySelector("[data-tab-label]")?.textContent)
    expect(names).toEqual(["Overview", "Comments", "Activity", "Sub-tasks", "Sessions", "Files"])
    expect(within(lists[0]).getByRole("tab", { name: /^Overview/ }).getAttribute("aria-selected")).toBe("true")
  })

  it("shows the description on Overview, and no comment, run or sub-task there", async () => {
    renderTask()
    await screen.findByText("The description")
    expect(screen.queryByText("A comment body")).toBeNull()
    expect(screen.queryByTestId("task-activity")).toBeNull()
    expect(screen.queryByTestId("task-subtasks")).toBeNull()
  })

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
    await openTab(/^Sub-tasks/)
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
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "half-written comment" } })
    const staged = new File(["log"], "trace.txt", { type: "text/plain" })
    fireEvent.change(screen.getByTestId("composer-file-input"), { target: { files: [staged] } })
    fireEvent.click(screen.getByTestId("activity-edit-start-c2"))
    fireEvent.change(screen.getByTestId("activity-edit-c2"), { target: { value: "My edited words" } })

    await openTab(/^Activity/)
    expect(screen.queryByTestId("composer-input")).toBeNull()
    await openTab(/^Comments/)

    expect((screen.getByTestId("composer-input") as HTMLTextAreaElement).value).toBe("half-written comment")
    expect(screen.getByTestId("composer-input").getAttribute("aria-label")).toBe("Reply")
    expect(screen.getByTestId("composer-pending").textContent).toContain("trace.txt")
    expect((screen.getByTestId("activity-edit-c2") as HTMLTextAreaElement).value).toBe("My edited words")
  })
})

describe("Todo detail: a send that settles after its tab has gone", () => {
  it("leaves an empty composer once it lands, with no reply target or staged files", async () => {
    twoComments()
    const send = held()
    writes.addComment = () => send.promise
    await writeReply("sent while switching")
    fireEvent.click(screen.getByTestId("composer-send"))

    await openTab(/^Activity/)
    await act(async () => { send.settle(true) })
    await openTab(/^Comments/)

    expect((screen.getByTestId("composer-input") as HTMLTextAreaElement).value).toBe("")
    expect(screen.getByTestId("composer-input").getAttribute("aria-label")).toBe("Add a comment")
    expect(screen.queryByTestId("composer-pending")).toBeNull()
  })

  it("puts a failed send's draft back, reply target and files with it", async () => {
    twoComments()
    const send = held()
    writes.addComment = () => send.promise
    await writeReply("this one fails")
    fireEvent.click(screen.getByTestId("composer-send"))
    expect((screen.getByTestId("composer-input") as HTMLTextAreaElement).value).toBe("")

    await openTab(/^Activity/)
    await act(async () => { send.settle(false) })
    await openTab(/^Comments/)

    expect((screen.getByTestId("composer-input") as HTMLTextAreaElement).value).toBe("this one fails")
    expect(screen.getByTestId("composer-input").getAttribute("aria-label")).toBe("Reply")
    expect(screen.getByTestId("composer-pending").textContent).toContain("trace.txt")
    expect(screen.getByTestId("task-callout").textContent).toBeTruthy()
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

describe("Todo detail: Activity is the history", () => {
  it("shows field changes old → new and each run as one plain line with its handoff", async () => {
    renderTask()
    await screen.findByTestId("task-props-rail")
    await openTab(/^Activity/)
    const activity = await screen.findByTestId("task-activity")
    await waitFor(() => expect(within(activity).getByTestId("run-r1").textContent).toMatch(/Mason worked on this · Completed/))
    expect(within(activity).getByTestId("run-handoff-r1").textContent).toContain("Peak memory down")
    expect(within(activity).getByTestId("whisper-e2").textContent).toMatch(/changed status To do → In progress/)
    expect(activity.textContent).not.toMatch(/Run \d|Run started/)
    // Comments have their own tab; no filter bar or second tab row under Activity.
    expect(within(activity).queryByText("A comment body")).toBeNull()
    expect(within(activity).queryByRole("tablist")).toBeNull()
  })

  it("names an attempt still in flight as working, with no outcome", async () => {
    const detail = state.detail as WorkItemDetailWire
    state.detail = { ...detail, runs: [run("r2", { endedAt: null, outcome: null })] }
    renderTask()
    await screen.findByTestId("task-props-rail")
    await openTab(/^Activity/)
    await waitFor(() => expect(screen.getByTestId("run-r2").textContent).toMatch(/is working on this · Running/))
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

  /** A pane `width` wide, whose content box is 80px narrower (the page's side padding). */
  function paneWidth(width: number) {
    globalThis.ResizeObserver = class {
      constructor(private callback: ResizeObserverCallback) {}
      observe(target: Element) {
        const entry = { target, contentRect: { width: width - 80 }, borderBoxSize: [{ inlineSize: width, blockSize: 900 }] }
        this.callback([entry as unknown as ResizeObserverEntry], this as unknown as ResizeObserver)
      }
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver
  }

  it("keeps the rail beside the tabs at 720px and wider, padding included", async () => {
    paneWidth(760)
    renderTask()
    const rail = await screen.findByTestId("task-props-rail")
    expect(screen.getByTestId("task-tab-overview").contains(rail)).toBe(false)
  })

  it("folds the rail into the top of Overview under 720px", async () => {
    paneWidth(719)
    renderTask()
    const rail = await screen.findByTestId("task-props-rail")
    expect(screen.getByTestId("task-tab-overview").contains(rail)).toBe(true)
    await openTab(/^Comments/)
    expect(screen.queryByTestId("task-props-rail")).toBeNull()
  })
})
