import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemAttachmentWire, WorkItemCommentWire, WorkItemDetailWire } from "@/lib/api"
import { comment, workItemNode } from "./fixtures/task-wire"

/* The thread card: a header band per comment, each entry's files directly under its own text,
 * and the replies stepped in under the comment they answer, behind a toggle. */

const listWorkItemAttachments = vi.fn()
const editWorkItemComment = vi.fn()
const addWorkItemComment = vi.fn()
const deleteWorkItemComment = vi.fn()

vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItemAttachments: (...args: unknown[]) => listWorkItemAttachments(...args),
      listWorkItemComments: vi.fn().mockResolvedValue({ comments: [], total: 0 }),
      addWorkItemComment: (...args: unknown[]) => addWorkItemComment(...args),
      editWorkItemComment: (...args: unknown[]) => editWorkItemComment(...args),
      deleteWorkItemComment: (...args: unknown[]) => deleteWorkItemComment(...args),
      workItemAttachmentUrl: (id: string, aid: string) => `/api/work-items/${id}/attachments/${aid}`,
    },
  }
})

import { CommentsSection } from "../task-page/activity"

const file = (id: string, commentId: string) => ({
  id, workItemId: "TSK-12", commentId, filename: `${id}.pdf`, mime: "application/pdf", bytes: 2048,
  sha256: id, storagePath: `/${id}`, uploadedBy: "mason", createdAt: "2026-07-22T08:00:00.000Z",
}) as WorkItemAttachmentWire

const THREAD: WorkItemCommentWire[] = [
  comment("op", "Please ship it", "2026-07-22T08:00:00.000Z", { authorKind: "operator", author: "operator" }),
  comment("r1", "On it", "2026-07-22T09:00:00.000Z", { author: "mason", parentCommentId: "op" }),
  comment("r2", "Shipped", "2026-07-22T10:00:00.000Z", { author: "alex", parentCommentId: "op" }),
  comment("emp", "Separate note", "2026-07-23T08:00:00.000Z", { author: "mason" }),
]

function renderCards(thread: WorkItemCommentWire[] = THREAD, focusCommentId: string | null = null) {
  const detail = {
    workItem: workItemNode("TSK-12"),
    spendUsd: 0,
    events: [],
    comments: { comments: thread, total: thread.length },
  } as unknown as WorkItemDetailWire
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <CommentsSection detail={detail} byName={new Map()} mobile={false} announce={vi.fn()} focusCommentId={focusCommentId} />
    </QueryClientProvider>,
  )
}

/** `a` comes before `b` in reading order. */
const before = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
const toggle = () => screen.getByTestId("comment-replies-toggle-op")

beforeEach(() => {
  vi.clearAllMocks()
  listWorkItemAttachments.mockResolvedValue({ attachments: [file("root-file", "op"), file("reply-file", "r1")] })
  editWorkItemComment.mockResolvedValue({})
  deleteWorkItemComment.mockResolvedValue({})
  addWorkItemComment.mockResolvedValue({ comment: comment("new", "x", "2026-07-24T08:00:00.000Z") })
})

describe("the header band", () => {
  it("tints the operator's and labels the role, and leaves an employee's plain", () => {
    renderCards()
    const operator = screen.getByTestId("comment-header-op")
    const employee = screen.getByTestId("comment-header-emp")
    expect(operator.textContent).toContain("Operator")
    expect(operator.className).toContain("var(--accent)")
    expect(employee.textContent).toContain("Employee")
    expect(employee.className).not.toContain("var(--accent)")
  })
})

describe("replies", () => {
  it("are folded behind a toggle that says how many and who was last", () => {
    renderCards()
    expect(toggle().textContent).toContain("2 replies · last by")
    expect(toggle().textContent).toContain("alex")
    expect(toggle().getAttribute("aria-expanded")).toBe("false")
    expect(screen.queryByTestId("activity-comment-r1")).toBeNull()
  })

  it("open on their own when a link leads to one of them, and light it", async () => {
    renderCards(THREAD, "r1")
    const reply = await screen.findByTestId("activity-comment-r1")
    expect(toggle().getAttribute("aria-expanded")).toBe("true")
    expect(reply.hasAttribute("data-flash")).toBe(true)
  })

  // A reply that shares the root's left edge, or has a full-width line or band, reads as another item in the card.
  it("step in under their comment, with no divider and no band of their own", () => {
    renderCards([...THREAD, comment("r3", "Thanks", "2026-07-22T11:00:00.000Z", { authorKind: "operator", author: "operator", parentCommentId: "op" })])
    fireEvent.click(toggle())
    const list = screen.getByTestId("comment-replies-op")
    expect(list.className).toMatch(/(^| )pl-\d/)
    expect(toggle().parentElement?.className).toMatch(/(^| )pl-\d/)
    expect(list.className).not.toMatch(/divide-|border-/)
    for (const id of ["r1", "r2", "r3"]) expect(screen.getByTestId(`comment-header-${id}`).className).not.toMatch(/bg-|border-/)
    // The operator's tint moves to the role chip.
    expect(within(screen.getByTestId("comment-header-r3")).getByText("Operator").className).toContain("var(--accent)")
  })

  it("open inside the same card, and fold again", () => {
    renderCards()
    fireEvent.click(toggle())
    const card = screen.getByTestId("comment-card-op")
    expect(toggle().getAttribute("aria-expanded")).toBe("true")
    expect(within(card).getByTestId("activity-comment-r1")).toBeTruthy()
    expect(within(card).getByTestId("activity-comment-r2")).toBeTruthy()
    fireEvent.click(toggle())
    expect(screen.queryByTestId("activity-comment-r1")).toBeNull()
  })

  it("open when a reply to the thread is sent", async () => {
    renderCards()
    fireEvent.click(screen.getByTestId("activity-reply-op"))
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "One more" } })
    fireEvent.click(screen.getByTestId("composer-send"))
    await waitFor(() => expect(addWorkItemComment).toHaveBeenCalledWith("TSK-12", "One more", "op"))
    expect(toggle().getAttribute("aria-expanded")).toBe("true")
  })

  it("have no toggle on a comment nobody answered", () => {
    renderCards()
    expect(screen.queryByTestId("comment-replies-toggle-emp")).toBeNull()
  })
})

describe("attachments", () => {
  it("sit directly under their own comment's text, before its actions and the replies", async () => {
    renderCards()
    const chip = await screen.findByTestId("comment-attachment-root-file")
    const root = screen.getByTestId("activity-comment-op")
    expect(root.contains(chip)).toBe(true)
    expect(before(within(root).getByText("Please ship it"), chip)).toBe(true)
    expect(before(chip, screen.getByTestId("activity-reply-op"))).toBe(true)
    expect(before(chip, toggle())).toBe(true)
    fireEvent.click(toggle())
    expect(before(chip, screen.getByTestId("activity-comment-r1"))).toBe(true)
  })

  it("on a reply sit under that reply's text, before its actions and the next reply", async () => {
    renderCards()
    await screen.findByTestId("comment-attachment-root-file")
    fireEvent.click(toggle())
    const chip = screen.getByTestId("comment-attachment-reply-file")
    const reply = screen.getByTestId("activity-comment-r1")
    expect(reply.contains(chip)).toBe(true)
    expect(before(within(reply).getByText("On it"), chip)).toBe(true)
    expect(before(chip, screen.getByTestId("activity-reply-r1"))).toBe(true)
    // Replies run newest first, so r2 comes before r1; the file still belongs to r1 alone.
    expect(screen.getByTestId("activity-comment-r2").contains(chip)).toBe(false)
  })
})

describe("edit and delete", () => {
  it("leave a long comment opened by Show more open after an edit is cancelled", () => {
    renderCards([comment("long", "word ".repeat(100), "2026-07-22T08:00:00.000Z", { authorKind: "operator", author: "operator" })])
    fireEvent.click(screen.getByRole("button", { name: "Show more" }))
    fireEvent.click(screen.getByTestId("activity-edit-start-long"))
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    expect(screen.getByRole("button", { name: "Show less" })).toBeTruthy()
  })

  it("still save an edit and delete after asking", async () => {
    renderCards()
    fireEvent.click(screen.getByTestId("activity-edit-start-op"))
    fireEvent.change(screen.getByTestId("activity-edit-op"), { target: { value: "Ship it today" } })
    fireEvent.click(screen.getByTestId("activity-edit-save-op"))
    await waitFor(() => expect(editWorkItemComment).toHaveBeenCalledWith("TSK-12", "op", "Ship it today"))

    fireEvent.click(toggle())
    fireEvent.click(screen.getByTestId("activity-delete-r1"))
    expect(deleteWorkItemComment).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId("activity-delete-yes-r1"))
    await waitFor(() => expect(deleteWorkItemComment).toHaveBeenCalledWith("TSK-12", "r1"))
  })
})
