import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, within } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemAttachmentWire, WorkItemCommentWire, WorkItemDetailWire } from "@/lib/api"
import { answered, decision } from "@/components/decisions/__tests__/fixtures"
import { comment, workItemNode } from "./fixtures/task-wire"

/* A decision comment on a Todo: the decision is the body of the comment card, not a card within it. The header band is
 * its header, the option rows run edge to edge, and it brings no ground, border or radius of its own. */

const listWorkItemAttachments = vi.fn()

vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItemAttachments: (...args: unknown[]) => listWorkItemAttachments(...args),
      listWorkItemComments: vi.fn().mockResolvedValue({ comments: [], total: 0 }),
      getOrg: vi.fn().mockResolvedValue({ employees: [{ name: "scout", displayName: "Scout" }] }),
      workItemAttachmentUrl: (id: string, aid: string) => `/api/work-items/${id}/attachments/${aid}`,
    },
  }
})

import { CommentsSection } from "../task-page/activity"

const target = { kind: "todo" as const, workItemId: "TSK-12", commentId: "root" }
const file = { id: "att1", workItemId: "TSK-12", commentId: "root", filename: "notes.pdf", mime: "application/pdf", bytes: 2048, sha256: "a", storagePath: "/a", uploadedBy: "scout", createdAt: "2026-12-14T12:05:00.000Z" } as WorkItemAttachmentWire

function renderThread(thread: WorkItemCommentWire[]) {
  const detail = { workItem: workItemNode("TSK-12"), spendUsd: 0, events: [], comments: { comments: thread, total: thread.length } } as unknown as WorkItemDetailWire
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <CommentsSection detail={detail} byName={new Map()} mobile={false} announce={vi.fn()} />
    </QueryClientProvider>,
  )
}

const root = (over: Partial<WorkItemCommentWire> = {}) =>
  comment("root", "Decision: How should the export roll out?", "2026-12-14T12:04:00.000Z", { author: "scout", decision: decision({ target }) as never, ...over })
const reply = comment("r1", "I would pilot it first.", "2026-12-14T12:06:00.000Z", { author: "scout", parentCommentId: "root" })

beforeEach(() => {
  listWorkItemAttachments.mockReset().mockResolvedValue({ attachments: [file] })
})

describe("a decision comment", () => {
  it("is the body of its comment card: the header band above, and no frame of its own", () => {
    renderThread([root()])
    const card = screen.getByTestId("decision-card-dec_0123456789ab")
    expect(screen.getByTestId("comment-header-root").compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(screen.getByTestId("comment-card-root").contains(card)).toBe(true)
    // No box inside the box: no ground, border, radius or shadow on the decision itself.
    expect(card.className).not.toMatch(/(^|\s)(rounded|border|shadow|bg-)/)
    // The state chip and the Todo line are the first line of the body.
    expect(within(card).getByText("Blocks TSK-12 until answered")).toBeTruthy()
  })

  it("pads by the entry's 14px and lets the option rows reach the card's edges", () => {
    renderThread([root()])
    const card = screen.getByTestId("decision-card-dec_0123456789ab")
    expect(card.classList.contains("px-3.5")).toBe(true)
    expect(card.classList.contains("p-4")).toBe(false)
    const rows = within(card).getByRole("list", { name: "Options" })
    // The row bleed matches the padding it undoes, or the rows overflow or fall short of the edge.
    expect(rows.classList.contains("-mx-3.5")).toBe(true)
    for (const option of within(rows).getAllByRole("button")) expect(option.classList.contains("px-3.5")).toBe(true)
  })

  it("keeps its files and its replies with it, as on any comment", async () => {
    renderThread([root(), reply])
    expect(await screen.findByText("notes.pdf")).toBeTruthy()
    const section = screen.getByTestId("activity-comment-root")
    expect(section.contains(screen.getByTestId("decision-card-dec_0123456789ab"))).toBe(true)
    expect(section.contains(screen.getByText("notes.pdf"))).toBe(true)
    expect(screen.getByTestId("activity-reply-root")).toBeTruthy()
    fireEvent.click(screen.getByTestId("comment-replies-toggle-root"))
    expect(screen.getByText("I would pilot it first.")).toBeTruthy()
    expect(screen.getByTestId("comment-card-root").contains(screen.getByText("I would pilot it first."))).toBe(true)
  })

  it("draws an answered decision flush too, with Delete but never Edit", () => {
    renderThread([root({ decision: answered({ target }) as never })])
    const card = screen.getByTestId("decision-card-dec_0123456789ab")
    expect(card.className).not.toMatch(/(^|\s)(rounded|border|shadow|bg-)/)
    expect(screen.getByTestId("decision-result")).toBeTruthy()
    expect(screen.queryByTestId("activity-edit-start-root")).toBeNull()
  })

  it("falls back to the comment's text when the decision cannot be read, or the comment is deleted", () => {
    renderThread([root({ decision: { id: "dec_x" } as never })])
    expect(screen.queryByTestId("activity-decision-root")).toBeNull()
    expect(screen.getByText(/How should the export roll out/)).toBeTruthy()
  })

  it("is a tombstone, not a card, once the comment is deleted", () => {
    renderThread([root({ deletedAt: "2026-12-14T13:00:00.000Z" })])
    expect(screen.queryByTestId("decision-card-dec_0123456789ab")).toBeNull()
    expect(screen.getByText("[deleted]")).toBeTruthy()
  })
})
