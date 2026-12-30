import { latestNotice, noticeTitles } from "@/test/notices"
import { Notices } from "@/components/ui/notices"
import "@/test/preload-dialogs"
import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type {
  WorkItemAttachmentWire,
  WorkItemDetailWire,
  WorkItemFullWire,
  WorkItemRelationWire,
  WorkItemTreeNodeWire,
} from "@/lib/api"
import { CommentsSection } from "../task-page/activity"
import TaskPage from "../task-page/task-page"
import { CascadeCloseHost } from "../cascade-close-host"
import { requestComposerFocus } from "../task-page/composer-focus"
import { ApiError } from "@/lib/api"
import { answerCascadeClose } from "@/test/cascade-close"
import { comment, event, openTaskTab } from "./fixtures/task-wire"

/* The task page's tabs: Sub-tasks with hover quick actions (child status
 * popover through the SAME legality module, assign, open, add-row absent at the
 * depth cap), Files through the multipart lane, Comments (comments never
 * collapse, the composer attaches pending files to the comment it sends) and
 * Activity (the history, nothing folded). Relations: absent from a Todo that has
 * none until one is added from the More menu; "Blocks" and "Blocked by" are one
 * stored link read from two ends, so both are asserted each way. */

vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))

const getWorkItem = vi.fn()
const getWorkItemTree = vi.fn()
const setWorkItemStatus = vi.fn()
const assignWorkItem = vi.fn()
const createWorkItem = vi.fn()
const addWorkItemRelation = vi.fn()
const removeWorkItemRelation = vi.fn()
const listWorkItemAttachments = vi.fn()
const uploadWorkItemAttachment = vi.fn()
const deleteWorkItemAttachment = vi.fn()
const addWorkItemComment = vi.fn()
const editWorkItemComment = vi.fn()
const deleteWorkItemComment = vi.fn()
const listWorkItemComments = vi.fn()
const searchWorkItems = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      getWorkItem: (...args: unknown[]) => getWorkItem(...args),
      getWorkItemTree: (...args: unknown[]) => getWorkItemTree(...args),
      setWorkItemStatus: (...args: unknown[]) => setWorkItemStatus(...args),
      assignWorkItem: (...args: unknown[]) => assignWorkItem(...args),
      createWorkItem: (...args: unknown[]) => createWorkItem(...args),
      addWorkItemRelation: (...args: unknown[]) => addWorkItemRelation(...args),
      removeWorkItemRelation: (...args: unknown[]) => removeWorkItemRelation(...args),
      listWorkItemAttachments: (...args: unknown[]) => listWorkItemAttachments(...args),
      uploadWorkItemAttachment: (...args: unknown[]) => uploadWorkItemAttachment(...args),
      deleteWorkItemAttachment: (...args: unknown[]) => deleteWorkItemAttachment(...args),
      addWorkItemComment: (...args: unknown[]) => addWorkItemComment(...args),
      editWorkItemComment: (...args: unknown[]) => editWorkItemComment(...args),
      deleteWorkItemComment: (...args: unknown[]) => deleteWorkItemComment(...args),
      listWorkItemComments: (...args: unknown[]) => listWorkItemComments(...args),
      searchWorkItems: (...args: unknown[]) => searchWorkItems(...args),
      workItemAttachmentUrl: (id: string, aid: string) => `/api/work-items/${id}/attachments/${aid}`,
      updateWorkItem: vi.fn(),
      listWorkItemSessions: vi.fn().mockResolvedValue([]),
      getDepartments: vi.fn().mockResolvedValue({ departments: [] }),
      getOrg: vi.fn().mockResolvedValue({
        departments: [],
        employees: [
          { name: "mason", displayName: "Mason", department: "platform", rank: "senior", engine: "codex", model: "m", persona: "p" },
        ],
        hierarchy: { root: null, sorted: [], warnings: [] },
      }),
      listWorkItems: vi.fn().mockResolvedValue({ workItems: [], total: 0, nextOffset: null }),
      listLabels: vi.fn().mockResolvedValue({ labels: [] }),
    },
  }
})

function full(id: string, overrides: Partial<WorkItemFullWire> = {}): WorkItemFullWire {
  return {
    id, version: 3, title: `Item ${id}`, body: null, status: "executing", department: null,
    assignee: null, priority: 2, rank: null, source: "human", sourceRef: null,
    rounds: 1, budgetUsd: null,
    createdBy: "operator", parentId: null, rootId: id, depth: 0,
    dueAt: null, createdAt: "2026-07-20T08:00:00.000Z", updatedAt: "2026-07-23T08:00:00.000Z",
    closedAt: null, ...overrides,
  }
}

function detailOf(item: WorkItemFullWire, extra: Partial<WorkItemDetailWire> = {}): WorkItemDetailWire {
  return { workItem: item, spendUsd: 0, events: [], ...extra }
}

function treeNode(item: WorkItemFullWire, children: WorkItemTreeNodeWire[] = []): WorkItemTreeNodeWire {
  return { ...item, children }
}

function imageAttachment(
  id: string,
  filename: string,
  commentId: string | null = null,
): WorkItemAttachmentWire {
  return {
    id,
    workItemId: "TSK-12",
    commentId,
    filename,
    mime: "image/png",
    bytes: 1024,
    sha256: id,
    storagePath: `/tmp/${filename}`,
    uploadedBy: "operator",
    createdAt: "2026-07-22T08:00:00.000Z",
  }
}

function videoAttachment(
  id: string,
  filename: string,
  commentId: string | null = null,
): WorkItemAttachmentWire {
  return { ...imageAttachment(id, filename, commentId), mime: "video/mp4" }
}

/** Where an attachment opened in the in-app viewer lands outside the chat layout: its full-screen route. */
function ViewerProbe() {
  const location = useLocation()
  return <span data-testid="viewer-route">{location.pathname}{location.search}</span>
}

const viewerRoute = (url: string, name: string) => `/view?${new URLSearchParams({ src: url, name }).toString()}`

function renderTask(path = "/todos/TSK-12") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <Notices />
      <CascadeCloseHost />
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/todos/:todoId" element={<TaskPage />} />
          <Route path="/view" element={<ViewerProbe />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { ...view, client }
}

function renderActivity(detail: WorkItemDetailWire, mobile = false) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <Notices />
      <MemoryRouter>
        <CommentsSection detail={detail} byName={new Map()} mobile={mobile} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { ...view, client }
}

beforeEach(() => {
  vi.clearAllMocks()
  getWorkItemTree.mockImplementation((id: string) =>
    Promise.resolve({ tree: { root: treeNode(full(id)), totals: {}, spendUsd: 0 } }),
  )
  listWorkItemAttachments.mockResolvedValue({ attachments: [] })
  listWorkItemComments.mockResolvedValue({ comments: [], total: 0 })
})

describe("sub-tasks", () => {
  function withChildren() {
    const item = full("TSK-12")
    getWorkItem.mockResolvedValue(detailOf(item))
    getWorkItemTree.mockResolvedValue({
      tree: {
        root: treeNode(item, [
          treeNode(full("TSK-13", { status: "done", parentId: "TSK-12", depth: 1, title: "Schema for guest orders" })),
          treeNode(full("TSK-14", { status: "executing", parentId: "TSK-12", depth: 1, assignee: "mason" }), ),
          treeNode(full("TSK-16", { status: "backlog", parentId: "TSK-12", depth: 1 })),
        ]),
        totals: {},
        spendUsd: 0,
      },
    })
    return item
  }

  it("renders rows with progress and commits a child transition through the child's legal-states popover", async () => {
    withChildren()
    setWorkItemStatus.mockResolvedValue({ workItem: full("TSK-16", { status: "executing" }), escalated: false })
    renderTask()
    await openTaskTab("Sub-Todos")

    await waitFor(() => expect(screen.getByTestId("subtasks-done").textContent).toBe("1 of 3 done"))
    expect(screen.getByTestId("subtasks-progress").style.width).toBe("33%")

    fireEvent.click(await screen.findByTestId("subtask-status-TSK-16"))
    // backlog's legal manual targets include executing (a manual start).
    fireEvent.click(await screen.findByTestId("subtask-status-option-executing"))
    await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-16", "executing"))
  })

  describe("closing a sub-task that has open sub-tasks of its own", () => {
    function withOpenGrandchild() {
      const item = full("TSK-12")
      getWorkItem.mockResolvedValue(detailOf(item))
      getWorkItemTree.mockResolvedValue({
        tree: {
          root: treeNode(item, [
            treeNode(full("TSK-14", { status: "executing", parentId: "TSK-12", depth: 1 }), [
              treeNode(full("TSK-15", { status: "backlog", parentId: "TSK-14", depth: 2, title: "Grandchild still open" })),
            ]),
          ]),
          totals: {},
          spendUsd: 0,
        },
      })
      setWorkItemStatus.mockResolvedValue({ workItem: full("TSK-14", { status: "done" }), escalated: false })
      renderTask()
    }
    async function chooseDone() {
      withOpenGrandchild()
      await openTaskTab("Sub-Todos")
      fireEvent.click(await screen.findByTestId("subtask-status-TSK-14"))
      fireEvent.click(await screen.findByTestId("subtask-status-option-done"))
    }

    it("asks first, and a Cancel changes nothing", async () => {
      await chooseDone()
      await answerCascadeClose("cancel")
      await waitFor(() => expect(screen.queryByTestId("cascade-close-dialog")).toBeNull())
      expect(setWorkItemStatus).not.toHaveBeenCalled()
    })

    it("sends the cascade once, and only after Confirm", async () => {
      await chooseDone()
      await screen.findByTestId("cascade-close-dialog")
      expect(setWorkItemStatus).not.toHaveBeenCalled()
      await answerCascadeClose("confirm")
      await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledTimes(1))
      expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-14", "done", undefined, { cascade: true })
    })
  })

  it("assigns a child through the quick action's roster picker", async () => {
    withChildren()
    assignWorkItem.mockResolvedValue({ workItem: full("TSK-16", { assignee: "mason" }) })
    renderTask()
    await openTaskTab("Sub-Todos")

    await screen.findByTestId("subtask-row-TSK-16")
    fireEvent.click(screen.getByTestId("subtask-assign-TSK-16"))
    fireEvent.click(await screen.findByTestId("assignee-option-mason"))
    await waitFor(() => expect(assignWorkItem).toHaveBeenCalledWith("TSK-16", "mason"))
  })

  it("adds a sub-task from the header's +, and the row is in the list before the gateway answers", async () => {
    withChildren()
    let settle: (value: unknown) => void = () => {}
    createWorkItem.mockImplementation(() => new Promise((resolve) => (settle = resolve)))
    renderTask()
    await openTaskTab("Sub-Todos")
    fireEvent.click(await screen.findByTestId("subtask-add"))
    const input = screen.getByTestId("subtask-add-input")
    fireEvent.change(input, { target: { value: "E-mail receipts" } })
    fireEvent.keyDown(input, { key: "Enter" })
    expect((await screen.findByTestId("subtask-pending-row")).textContent).toContain("E-mail receipts")
    expect(createWorkItem).toHaveBeenCalledWith({ title: "E-mail receipts", parentId: "TSK-12" })
    await act(async () => settle({ workItem: full("TSK-23", { parentId: "TSK-12" }) }))
  })

  it("the add row simply doesn't exist at the depth cap — the caption explains", async () => {
    const item = full("TSK-22", { depth: 3, rootId: "TSK-12", parentId: "TSK-14" })
    getWorkItem.mockResolvedValue(detailOf(item))
    getWorkItemTree.mockResolvedValue({ tree: { root: treeNode(full("TSK-12"), []), totals: {}, spendUsd: 0 } })
    renderTask("/todos/TSK-22")
    await openTaskTab("Sub-Todos")

    await screen.findByTestId("task-title")
    await waitFor(() => expect(screen.queryByTestId("subtask-add")).toBeNull())
    // No node in the stub tree, so no children — and a childless group at the cap can offer nothing, so it stays out.
  })
})

describe("relations", () => {
  const outgoing: WorkItemRelationWire = { kind: "blocks", direction: "out", other: { id: "MKT-7", title: "Store launch campaign", status: "backlog" }, createdBy: "operator", createdAt: "2026-07-21T08:00:00.000Z" }
  const incoming: WorkItemRelationWire = { kind: "blocks", direction: "in", other: { id: "TSK-9", title: "Vendor keys", status: "blocked" }, createdBy: "operator", createdAt: "2026-07-21T08:00:00.000Z" }

  async function addFromMenu() {
    await screen.findByTestId("task-title")
    fireEvent.pointerDown(screen.getByTestId("task-crumb-more"), { button: 0, ctrlKey: false })
    fireEvent.click(await screen.findByTestId("task-add-relation"))
  }

  /** Picks `id` in the open add form, under the kind given. */
  async function pick(kind: "blocks" | "blocked-by", id: string) {
    fireEvent.click(await screen.findByTestId(`relation-kind-${kind}`))
    fireEvent.change(screen.getByTestId("relation-search"), { target: { value: "vendor" } })
    fireEvent.click(await screen.findByTestId(`relation-result-${id}`))
  }

  beforeEach(() => {
    searchWorkItems.mockResolvedValue({ workItems: [full("TSK-12"), full("TSK-9")], total: 2, nextOffset: null })
    addWorkItemRelation.mockResolvedValue({ relation: {} })
    removeWorkItemRelation.mockResolvedValue({ removed: true })
  })

  it("shows nothing for a Todo with no links until one is added from the More menu", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12"), { relations: [] }))
    renderTask()

    await screen.findByTestId("task-title")
    expect(screen.queryByTestId("task-relations")).toBeNull()
    await addFromMenu()
    await screen.findByTestId("relation-add-form")
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("relation-search")))

    fireEvent.click(screen.getByTestId("relation-add-cancel"))
    expect(screen.queryByTestId("task-relations")).toBeNull()
  })

  it.each([
    ["blocks" as const, ["TSK-12", "blocks", "TSK-9"]],
    ["blocked-by" as const, ["TSK-9", "blocks", "TSK-12"]],
  ])("adds a '%s' link on the right end, and shows what the gateway then holds", async (kind, call) => {
    getWorkItem.mockResolvedValueOnce(detailOf(full("TSK-12"), { relations: [] }))
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12"), { relations: [kind === "blocks" ? { ...incoming, direction: "out" } : incoming] }))
    renderTask()
    await addFromMenu()
    // The Todo itself is never offered as its own link.
    fireEvent.change(await screen.findByTestId("relation-search"), { target: { value: "item" } })
    await screen.findByTestId("relation-result-TSK-9")
    expect(screen.queryByTestId("relation-result-TSK-12")).toBeNull()

    await pick(kind, "TSK-9")

    await waitFor(() => expect(addWorkItemRelation).toHaveBeenCalledWith(...call))
    const row = await screen.findByTestId("relation-row-TSK-9")
    expect(row.textContent).toContain(kind === "blocks" ? "Blocks" : "Blocked by")
    expect(screen.queryByTestId("relation-add-form")).toBeNull()
  })

  it.each([
    ["Blocks", outgoing, ["TSK-12", "blocks", "MKT-7"]],
    ["Blocked by", incoming, ["TSK-9", "blocks", "TSK-12"]],
  ])("removes a '%s' link from the end that owns it, and the section goes with the last one", async (label, relation, call) => {
    getWorkItem.mockResolvedValueOnce(detailOf(full("TSK-12"), { relations: [relation] }))
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12"), { relations: [] }))
    renderTask()

    const row = await screen.findByTestId(`relation-row-${relation.other.id}`)
    expect(row.textContent).toContain(label)
    fireEvent.click(screen.getByRole("button", { name: `Remove ${label} ${relation.other.id}` }))

    await waitFor(() => expect(removeWorkItemRelation).toHaveBeenCalledWith(...call))
    await waitFor(() => expect(screen.queryByTestId("task-relations")).toBeNull())
  })

  it("says why the gateway refused a circular blocks link, and adds no row", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12"), { relations: [incoming] }))
    const why = "TSK-12 blocks TSK-9 would create a cycle: TSK-12 → TSK-9 → TSK-12"
    addWorkItemRelation.mockRejectedValue(new ApiError(400, why))
    renderTask()
    await screen.findByTestId("relation-row-TSK-9")
    fireEvent.click(screen.getByTestId("relation-add"))
    await pick("blocks", "TSK-9")

    await waitFor(() => expect(latestNotice()).toBe(why))
    expect(screen.getByTestId("relation-row-TSK-9").textContent).toContain("Blocked by")
    expect(screen.getAllByTestId("relation-row-TSK-9")).toHaveLength(1)
  })

  it("says nothing when the link being removed had already gone, and drops the row", async () => {
    getWorkItem.mockResolvedValueOnce(detailOf(full("TSK-12"), { relations: [outgoing] }))
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12"), { relations: [] }))
    removeWorkItemRelation.mockRejectedValue(new ApiError(404, "Not found"))
    renderTask()
    fireEvent.click(await screen.findByTestId("relation-remove-MKT-7"))

    await waitFor(() => expect(screen.queryByTestId("task-relations")).toBeNull())
    expect(noticeTitles()).toEqual([])
  })

  it("gives way to a request for the comment composer on a phone, where the form holds the bar aside", async () => {
    const desktop = window.matchMedia
    window.matchMedia = ((query: string) => ({ matches: query === "(max-width: 700px)", media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false })) as typeof window.matchMedia
    try {
      getWorkItem.mockResolvedValue(detailOf(full("TSK-12"), { relations: [] }))
      renderTask()
      await addFromMenu()
      const bar = await screen.findByTestId("task-composer-mobile")
      await waitFor(() => expect(bar.hidden).toBe(true))

      act(() => requestComposerFocus("TSK-12"))

      await waitFor(() => expect(bar.contains(document.activeElement) && document.activeElement?.tagName).toBe("TEXTAREA"))
      expect(bar.hidden).toBe(false)
      expect(screen.queryByTestId("relation-add-form")).toBeNull()
    } finally {
      window.matchMedia = desktop
    }
  })

  it("shows a link made elsewhere once the Todo is refetched", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12"), { relations: [] }))
    const { client } = renderTask()
    await screen.findByTestId("task-title")
    expect(screen.queryByTestId("task-relations")).toBeNull()

    getWorkItem.mockResolvedValue(detailOf(full("TSK-12"), { relations: [outgoing] }))
    await act(async () => { await client.invalidateQueries({ queryKey: ["work-item", "TSK-12"] }) })

    expect((await screen.findByTestId("relation-row-MKT-7")).textContent).toContain("Store launch campaign")
  })
})

describe("attachments + activity", () => {
  it("previews an item-level video and opens it in the in-app viewer, not a dialog", async () => {
    const video = videoAttachment("wia_video", "walkthrough.mp4")
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    listWorkItemAttachments.mockResolvedValue({ attachments: [video] })
    renderTask()
    await openTaskTab("Files")

    const tile = await screen.findByTestId("attachment-tile-wia_video")
    expect(tile.getAttribute("aria-label")).toBe("Play walkthrough.mp4")
    expect((screen.getByAltText("walkthrough.mp4 preview") as HTMLImageElement).getAttribute("src"))
      .toBe("/api/work-items/TSK-12/attachments/wia_video?poster=1")
    fireEvent.click(tile)
    expect((await screen.findByTestId("viewer-route")).textContent)
      .toBe(viewerRoute("/api/work-items/TSK-12/attachments/wia_video", "walkthrough.mp4"))
    expect(screen.queryByTestId("attachment-video-dialog")).toBeNull()
  })

  it("opens a comment-level video in the in-app viewer too", async () => {
    const note = comment("wic_video", "Video attached", "2026-07-22T08:00:00.000Z")
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    listWorkItemComments.mockResolvedValue({ comments: [note], total: 1 })
    listWorkItemAttachments.mockResolvedValue({ attachments: [videoAttachment("wia_comment_video", "result.mp4", note.id)] })
    renderTask()
    await openTaskTab("Comments")

    fireEvent.click(await screen.findByTestId("comment-attachment-wia_comment_video"))
    expect((await screen.findByTestId("viewer-route")).textContent)
      .toBe(viewerRoute("/api/work-items/TSK-12/attachments/wia_comment_video", "result.mp4"))
    expect(screen.queryByTestId("attachment-video-dialog")).toBeNull()
  })

  it("chips the Todo's and its comments' attachments on the Files tab, uploads, and removes by id", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    listWorkItemAttachments.mockResolvedValue({ attachments: [
      imageAttachment("wia_1", "checkout-flow.png"),
      imageAttachment("wia_2", "region-matrix.csv", "wic_1"),
      { ...imageAttachment("wia_3", "release-notes.pdf"), mime: "application/pdf" },
    ] })
    renderTask()
    await openTaskTab("Files")

    await screen.findByTestId("task-attachments")
    // Files holds the Todo's own files and its comments': the description sits above the tabs, and no sub-tasks come beside them.
    expect(screen.getByTestId("task-tab-files").contains(screen.getByTestId("task-body"))).toBe(false)
    expect(screen.queryByTestId("task-subtasks")).toBeNull()
    expect(screen.getByTestId("attachment-title-wia_1").textContent).toBe("checkout-flow.png")
    expect(screen.getByTestId("attachment-title-wia_3").textContent).toBe("release-notes.pdf")
    expect(screen.getByTestId("attachment-chip-wia_3").getAttribute("aria-label")).toBe("Open release-notes.pdf")
    // The comment-level attachment is listed too, apart from the item row, and says where it came from.
    expect(within(screen.getByTestId("attachment-strip")).queryByTestId("attachment-tile-wia_2")).toBeNull()
    expect(within(screen.getByTestId("attachment-comment-files")).getByTestId("attachment-tile-wia_2")).toBeTruthy()
    expect(screen.getByTestId("attachment-comment-link-wia_2").textContent).toBe("From a comment")
    const file = new File(["bytes"], "spec.md", { type: "text/markdown" })
    fireEvent.change(screen.getByTestId("attachment-file-input"), { target: { files: [file] } })
    await waitFor(() => expect(uploadWorkItemAttachment).toHaveBeenCalledWith("TSK-12", file))
    fireEvent.click(screen.getByTestId("attachment-remove-wia_3"))
    expect(deleteWorkItemAttachment).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId("attachment-remove-confirm"))
    await waitFor(() => expect(deleteWorkItemAttachment).toHaveBeenCalledWith("TSK-12", "wia_3"))
  })

  it("renders the paperclip alone when nothing is attached to the Todo", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    renderTask()
    await openTaskTab("Files")
    const row = await screen.findByTestId("task-attachments")
    expect(within(row).getByTestId("attachment-add").getAttribute("aria-label")).toBe("Attach a file")
    expect(row.textContent).toBe("")
    expect(screen.queryByTestId("attachment-strip")).toBeNull()
  })

  it("fetches the thumbnail variant for an image tile and opens the full original in the in-app viewer", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    listWorkItemAttachments.mockResolvedValue({ attachments: [imageAttachment("wia_shot", "shot.png")] })
    renderTask()
    await openTaskTab("Files")

    const tile = await screen.findByTestId("attachment-tile-wia_shot")
    expect((screen.getByAltText("shot.png") as HTMLImageElement).getAttribute("src"))
      .toBe("/api/work-items/TSK-12/attachments/wia_shot?thumb=1")

    fireEvent.click(tile)
    expect((await screen.findByTestId("viewer-route")).textContent)
      .toBe(viewerRoute("/api/work-items/TSK-12/attachments/wia_shot", "shot.png"))
    expect(screen.queryByTestId("attachment-lightbox")).toBeNull()
  })

  it("opens the image tapped, not a gallery: each tile is its own file in the viewer", async () => {
    const first = imageAttachment("wia_first", "first.png")
    const second = imageAttachment("wia_second", "second.png")
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    listWorkItemAttachments.mockResolvedValue({ attachments: [first, second] })
    renderTask()
    await openTaskTab("Files")

    fireEvent.click(await screen.findByTestId("attachment-tile-wia_second"))
    expect((await screen.findByTestId("viewer-route")).textContent)
      .toBe(viewerRoute("/api/work-items/TSK-12/attachments/wia_second", "second.png"))
    expect(screen.queryByTestId("attachment-lightbox-prev")).toBeNull()
    expect(screen.queryByTestId("attachment-lightbox-next")).toBeNull()
  })

  it("opens a comment's image in the viewer, the one tapped", async () => {
    const rootComment = comment("wic_gallery", "Gallery", "2026-07-22T08:00:00.000Z")
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    listWorkItemComments.mockResolvedValue({ comments: [rootComment], total: 1 })
    listWorkItemAttachments.mockResolvedValue({
      attachments: [
        imageAttachment("wia_item", "item.png"),
        imageAttachment("wia_comment_a", "comment-a.png", "wic_gallery"),
        imageAttachment("wia_comment_b", "comment-b.png", "wic_gallery"),
      ],
    })
    renderTask()
    await openTaskTab("Comments")

    fireEvent.click(await screen.findByTestId("comment-attachment-wia_comment_b"))
    expect((await screen.findByTestId("viewer-route")).textContent)
      .toBe(viewerRoute("/api/work-items/TSK-12/attachments/wia_comment_b", "comment-b.png"))
  })

  it("renders comments in the delegation grammar with their attachment chips, keeps field changes on Activity, and sends with pending files", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12"), {
      events: [
        event("e1", "created", "2026-07-20T08:00:00.000Z", { actor: "human" }),
        event("e2", "metadata_edited", "2026-07-20T08:10:00.000Z"),
        event("e3", "label_changed", "2026-07-20T08:20:00.000Z"),
        event("e4", "relation_added", "2026-07-20T08:30:00.000Z"),
      ],
    }))
    listWorkItemComments.mockResolvedValue({
      comments: [
        comment("wic_1", "Form states are in — screenshot attached.", "2026-07-22T08:00:00.000Z"),
        comment("wic_2", "Good call — ship without it.", "2026-07-22T09:00:00.000Z", { authorKind: "operator", author: "operator", parentCommentId: "wic_1" }),
      ],
      total: 2,
    })
    listWorkItemAttachments.mockResolvedValue({
      attachments: [
        { id: "wia_9", workItemId: "TSK-12", commentId: "wic_1", filename: "form-states.png", mime: "image/png", bytes: 1024, sha256: "c", storagePath: "/z", uploadedBy: "mason", createdAt: "2026-07-22T08:00:00.000Z" },
      ],
    })
    addWorkItemComment.mockResolvedValue({ comment: comment("wic_3", "New note", "2026-07-23T08:00:00.000Z") })
    uploadWorkItemAttachment.mockResolvedValue({})
    renderTask()
    await openTaskTab("Comments")

    const thread = screen.getByTestId("task-comments")
    await waitFor(() => expect(thread.textContent).toContain("Form states are in"))
    // The reply sits folded under the thread root until the card's footer opens it.
    expect(screen.queryByTestId("activity-comment-wic_2")).toBeNull()
    fireEvent.click(screen.getByTestId("comment-replies-toggle-wic_1"))
    expect(screen.getByTestId("comment-replies-wic_1").contains(screen.getByTestId("activity-comment-wic_2"))).toBe(true)
    // The comment's attachment renders as a chip under its message.
    expect(await screen.findByTestId("comment-attachment-wia_9")).toBeTruthy()
    // Field changes are Activity's, not the thread's.
    expect(thread.textContent).not.toContain("created this Todo")

    // Send with a staged file: the comment posts first, the file attaches to it.
    const staged = new File(["img"], "shot.png", { type: "image/png" })
    fireEvent.change(screen.getByTestId("composer-file-input"), { target: { files: [staged] } })
    expect((await screen.findByTestId("composer-pending")).textContent).toContain("shot.png")
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "New note" } })
    fireEvent.click(screen.getByTestId("composer-send"))
    await waitFor(() => expect(addWorkItemComment).toHaveBeenCalledWith("TSK-12", "New note", undefined))
    await waitFor(() => expect(uploadWorkItemAttachment).toHaveBeenCalledWith("TSK-12", staged, "wic_3"))

    await openTaskTab("Activity")
    const history = screen.getByTestId("task-activity")
    fireEvent.click(within(history).getByRole("button", { name: /field changes/ }))
    expect(history.textContent).toContain("You created this Todo")
    expect(history.textContent).toContain("changed the labels")
  })

  it("renders comment markdown and line breaks while hiding pipeline markers", async () => {
    const body = [
      "<!-- pipeline-status -->",
      "**PLAN done** and `code`",
      "- item",
      "1. item",
      "[text](https://example.com)",
      "<!-- /pipeline-status -->",
    ].join("\n")
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    listWorkItemComments.mockResolvedValue({
      comments: [comment("wic_markdown", body, "2026-07-22T08:00:00.000Z")],
      total: 1,
    })
    renderTask()
    await openTaskTab("Comments")

    const block = await screen.findByTestId("activity-comment-wic_markdown")
    expect(block.querySelector("strong")?.textContent).toBe("PLAN done")
    expect(block.querySelector("code")?.textContent).toBe("code")
    expect(block.querySelector('a[href="https://example.com"]')?.textContent).toBe("text")
    expect(block.textContent).not.toContain("**")
    expect(block.textContent).not.toContain("`")
    expect(block.textContent).not.toContain("pipeline-status")

    expect(block.querySelector("ul li")?.textContent?.trim()).toBe("item")
    expect(block.querySelector("ol li")?.textContent?.replace(/\s+/g, " ").trim()).toBe("item text")
  })

  it("shows threads newest first with replies newest first under their root, and the history oldest first, every change listed", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12"), {
      events: [
        event("e1", "created", "2026-07-20T08:00:00.000Z", { actor: "human" }),
        event("e2", "metadata_edited", "2026-07-20T09:00:00.000Z"),
        event("e3", "label_changed", "2026-07-20T10:00:00.000Z"),
        event("e4", "relation_added", "2026-07-20T11:00:00.000Z"),
      ],
    }))
    listWorkItemComments.mockResolvedValue({
      comments: [
        comment("wic_parent", "Parent", "2026-07-21T08:00:00.000Z"),
        comment("wic_reply_1", "First reply", "2026-07-21T09:00:00.000Z", { parentCommentId: "wic_parent" }),
        comment("wic_reply_2", "Second reply", "2026-07-21T10:00:00.000Z", { parentCommentId: "wic_parent" }),
        comment("wic_newest", "Newest", "2026-07-22T08:00:00.000Z"),
      ],
      total: 4,
    })
    renderTask()
    await openTaskTab("Comments")

    await screen.findByTestId("activity-comment-wic_newest")
    fireEvent.click(screen.getByTestId("comment-replies-toggle-wic_parent"))
    const thread = screen.getByTestId("task-comments")
    const comments = [...thread.querySelectorAll('[data-testid^="activity-comment-"]')]
      .map((node) => node.getAttribute("data-testid"))
    expect(comments).toEqual([
      "activity-comment-wic_newest",
      "activity-comment-wic_parent",
      "activity-comment-wic_reply_2",
      "activity-comment-wic_reply_1",
    ])

    await openTaskTab("Activity")
    fireEvent.click(within(screen.getByTestId("task-activity")).getByRole("button", { name: /field changes/ }))
    const history = [...screen.getByTestId("task-activity").querySelectorAll('[data-testid^="whisper-"]')]
      .map((node) => node.getAttribute("data-testid"))
    expect(history).toEqual(["whisper-e1", "whisper-e2", "whisper-e3", "whisper-e4"])
  })

  it("places the desktop composer above the thread, and a newer comment lands at the top, just under it", async () => {
    const events = [
      event("e1", "created", "2026-07-20T08:00:00.000Z", { actor: "human" }),
      event("e2", "metadata_edited", "2026-07-20T09:00:00.000Z"),
      event("e3", "label_changed", "2026-07-20T10:00:00.000Z"),
      event("e4", "relation_added", "2026-07-20T11:00:00.000Z"),
    ]
    const older = comment("wic_older", "Older", "2026-07-21T08:00:00.000Z")
    const detail = detailOf(full("TSK-12"), {
      events,
      comments: { comments: [older], total: 1 },
    })
    const { client } = renderActivity(detail)

    const olderBlock = await screen.findByTestId("activity-comment-wic_older")
    const composer = screen.getByTestId("task-composer")
    expect(composer.compareDocumentPosition(olderBlock) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    const newer = comment("wic_newer", "Newer", "2026-07-22T08:00:00.000Z")
    act(() => {
      client.setQueryData(["work-item-comments", "TSK-12", 0], {
        comments: [older, newer],
        total: 2,
      })
    })

    const newerBlock = await screen.findByTestId("activity-comment-wic_newer")
    expect(composer.compareDocumentPosition(newerBlock) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(newerBlock.compareDocumentPosition(olderBlock) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it("on a phone the same order holds, with the comment bar fixed at the bottom edge", async () => {
    const root = comment("wic_root", "Root", "2026-07-21T08:00:00.000Z")
    const reply = comment("wic_reply", "Reply", "2026-07-21T09:00:00.000Z", { parentCommentId: "wic_root" })
    const reply2 = comment("wic_reply2", "Reply 2", "2026-07-21T10:00:00.000Z", { parentCommentId: "wic_root" })
    const newest = comment("wic_newest", "Newest", "2026-07-22T08:00:00.000Z")
    renderActivity(detailOf(full("TSK-12"), { comments: { comments: [root, reply, reply2, newest], total: 4 } }), true)
    await screen.findByTestId("activity-comment-wic_root")
    fireEvent.click(screen.getByTestId("comment-replies-toggle-wic_root"))
    const ids = [...screen.getByTestId("task-comments").querySelectorAll('[data-testid^="activity-comment-"]')]
      .map((node) => node.getAttribute("data-testid"))
    expect(ids).toEqual(["wic_newest", "wic_root", "wic_reply2", "wic_reply"].map((id) => `activity-comment-${id}`))
    expect(screen.getByTestId("task-composer-mobile")).toBeTruthy()
    expect(screen.queryByTestId("task-composer")).toBeNull()
  })

  it("a reply that arrives live sits right under its root without moving the thread, and Reply opens a box under that comment and focuses it", async () => {
    const root = comment("wic_root", "Root", "2026-07-21T08:00:00.000Z")
    const other = comment("wic_other", "Newer thread", "2026-07-22T08:00:00.000Z")
    const first = comment("wic_first", "First reply", "2026-07-21T09:00:00.000Z", { parentCommentId: "wic_root" })
    const { client } = renderActivity(detailOf(full("TSK-12"), { comments: { comments: [root, first, other], total: 3 } }))
    await screen.findByTestId("activity-comment-wic_root")
    fireEvent.click(screen.getByTestId("comment-replies-toggle-wic_root"))

    const late = comment("wic_late", "Late reply", "2026-07-23T08:00:00.000Z", { parentCommentId: "wic_root" })
    act(() => {
      client.setQueryData(["work-item-comments", "TSK-12", 0], { comments: [root, first, other, late], total: 4 })
    })
    await screen.findByTestId("activity-comment-wic_late")
    const ids = [...screen.getByTestId("task-comments").querySelectorAll('[data-testid^="activity-comment-"]')]
      .map((node) => node.getAttribute("data-testid"))
    expect(ids).toEqual(["wic_other", "wic_root", "wic_late", "wic_first"].map((id) => `activity-comment-${id}`))

    fireEvent.click(screen.getByTestId("activity-reply-wic_other"))
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("reply-composer-input")))
    expect(screen.getByTestId("activity-comment-wic_other").contains(document.activeElement)).toBe(true)
  })

  it("keeps tombstones italic and renders deleted text instead of stored markdown", async () => {
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    listWorkItemComments.mockResolvedValue({
      comments: [
        comment("wic_deleted", "**should stay hidden**", "2026-07-22T08:00:00.000Z", {
          deletedAt: "2026-07-23T09:00:00.000Z",
        }),
      ],
      total: 1,
    })
    renderTask()
    await openTaskTab("Comments")

    const block = await screen.findByTestId("activity-comment-wic_deleted")
    const deleted = block.querySelector("span.italic")
    expect(deleted?.textContent).toBe("[deleted]")
    expect(block.textContent).not.toContain("should stay hidden")
  })

  it("carries comment edit/delete from the retired sheet: Edit only on operator-authored, Delete on any, wire round-trips (cutover)", async () => {
    const rawBody = "**operator words**\n`raw code`"
    const editedBody = "**operator words v2**\n`raw code`\n"
    getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
    listWorkItemComments.mockResolvedValue({
      comments: [
        comment("wic_mine", rawBody, "2026-07-22T08:00:00.000Z", { authorKind: "operator", author: "operator" }),
        comment("wic_theirs", "agent words", "2026-07-22T09:00:00.000Z"),
      ],
      total: 2,
    })
    editWorkItemComment.mockResolvedValue({ comment: comment("wic_mine", editedBody, "2026-07-22T08:00:00.000Z", { authorKind: "operator", author: "operator", editedAt: "2026-07-23T09:00:00.000Z" }) })
    deleteWorkItemComment.mockResolvedValue({ comment: comment("wic_theirs", "", "2026-07-22T09:00:00.000Z", { deletedAt: "2026-07-23T09:00:00.000Z" }) })
    renderTask()
    await openTaskTab("Comments")

    await screen.findByTestId("activity-comment-wic_mine")
    // Edit authority: only the operator's own words edit here.
    expect(screen.getByTestId("activity-edit-start-wic_mine")).toBeTruthy()
    expect(screen.queryByTestId("activity-edit-start-wic_theirs")).toBeNull()
    expect(screen.getByTestId("activity-delete-wic_theirs")).toBeTruthy()

    fireEvent.click(screen.getByTestId("activity-edit-start-wic_mine"))
    const editBox = screen.getByTestId("activity-edit-wic_mine") as HTMLTextAreaElement
    expect(editBox.value).toBe(rawBody)
    fireEvent.change(editBox, { target: { value: editedBody } })
    fireEvent.click(screen.getByTestId("activity-edit-save-wic_mine"))
    await waitFor(() => expect(editWorkItemComment).toHaveBeenCalledWith("TSK-12", "wic_mine", editedBody))

    fireEvent.click(screen.getByTestId("activity-delete-wic_theirs"))
    fireEvent.click(await screen.findByTestId("activity-delete-yes-wic_theirs"))
    await waitFor(() => expect(deleteWorkItemComment).toHaveBeenCalledWith("TSK-12", "wic_theirs"))
  })

  describe("comment delete confirmation", () => {
    async function openThread() {
      getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
      listWorkItemComments.mockResolvedValue({
        comments: [comment("wic_theirs", "agent words", "2026-07-22T09:00:00.000Z")],
        total: 1,
      })
      deleteWorkItemComment.mockResolvedValue({ comment: comment("wic_theirs", "", "2026-07-22T09:00:00.000Z", { deletedAt: "2026-07-23T09:00:00.000Z" }) })
      renderTask()
      await openTaskTab("Comments")
      await screen.findByTestId("activity-comment-wic_theirs")
    }

    it("the first click only asks: no DELETE is sent, and Reply stays a separate control", async () => {
      await openThread()
      const reply = screen.getByTestId("activity-reply-wic_theirs")
      const del = screen.getByTestId("activity-delete-wic_theirs")
      expect(reply).not.toBe(del)
      expect(reply.textContent).toBe("Reply")

      fireEvent.click(del)

      expect(screen.getByText("Delete this comment?")).toBeTruthy()
      expect(screen.getByTestId("activity-delete-yes-wic_theirs")).toBeTruthy()
      // react-query fires mutationFn a tick after mutate(), so let it run before asserting nothing went out.
      await new Promise((resolve) => setTimeout(resolve, 50))
      expect(deleteWorkItemComment).not.toHaveBeenCalled()
    })

    it("starting an edit drops the pending confirmation, so cancelling the edit does not bring it back", async () => {
      getWorkItem.mockResolvedValue(detailOf(full("TSK-12")))
      listWorkItemComments.mockResolvedValue({
        comments: [comment("wic_mine", "my words", "2026-07-22T08:00:00.000Z", { authorKind: "operator", author: "operator" })],
        total: 1,
      })
      renderTask()
      await openTaskTab("Comments")
      await screen.findByTestId("activity-comment-wic_mine")
      fireEvent.click(screen.getByTestId("activity-delete-wic_mine"))
      expect(screen.getByText("Delete this comment?")).toBeTruthy()

      fireEvent.click(screen.getByTestId("activity-edit-start-wic_mine"))
      expect(screen.queryByText("Delete this comment?")).toBeNull()
      fireEvent.click(screen.getByText("Cancel"))

      expect(screen.queryByText("Delete this comment?")).toBeNull()
      expect(screen.getByTestId("activity-delete-wic_mine")).toBeTruthy()
      expect(deleteWorkItemComment).not.toHaveBeenCalled()
    })

    it("Confirm sends the DELETE exactly once", async () => {
      await openThread()
      fireEvent.click(screen.getByTestId("activity-delete-wic_theirs"))
      fireEvent.click(screen.getByTestId("activity-delete-yes-wic_theirs"))
      await waitFor(() => expect(deleteWorkItemComment).toHaveBeenCalledTimes(1))
      expect(deleteWorkItemComment).toHaveBeenCalledWith("TSK-12", "wic_theirs")
    })

    it("Cancel sends nothing, leaves the comment, and returns focus to Delete", async () => {
      await openThread()
      fireEvent.click(screen.getByTestId("activity-delete-wic_theirs"))
      const cancel = screen.getByTestId("activity-delete-cancel-wic_theirs")
      await waitFor(() => expect(document.activeElement).toBe(cancel))

      fireEvent.click(cancel)

      expect(screen.queryByText("Delete this comment?")).toBeNull()
      const del = screen.getByTestId("activity-delete-wic_theirs")
      await waitFor(() => expect(document.activeElement).toBe(del))
      expect(screen.getByText("agent words")).toBeTruthy()
      expect(deleteWorkItemComment).not.toHaveBeenCalled()
    })

    it("Escape cancels from the confirmation", async () => {
      await openThread()
      fireEvent.click(screen.getByTestId("activity-delete-wic_theirs"))
      fireEvent.keyDown(screen.getByTestId("activity-delete-cancel-wic_theirs"), { key: "Escape" })

      expect(screen.queryByText("Delete this comment?")).toBeNull()
      await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("activity-delete-wic_theirs")))
      expect(deleteWorkItemComment).not.toHaveBeenCalled()
    })
  })
})
