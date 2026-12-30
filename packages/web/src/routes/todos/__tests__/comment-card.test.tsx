import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemAttachmentWire, WorkItemCommentWire, WorkItemDetailWire } from "@/lib/api"
import { comment, workItemNode } from "./fixtures/task-wire"

/* The thread as speech bubbles: every comment is one, a reply is a bubble under the one it answers,
 * stepped in to any depth, the files inside the bubble, the actions under it, and the replies behind
 * one toggle. The tree behind it is in comment-thread.test.tsx. */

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
import { SessionDirectoryProvider } from "../task-page/session-ref"

/** A chat with no employee that wrote a comment: wherever its name can be seen, it is a button that opens the chat. */
const CHAT = "0b1c2d3e-0000-4000-8000-000000000001"
const DIRECTORY = { [CHAT]: { id: CHAT, employee: null, status: "idle", title: "Layout check", archived: false, missing: false } }

const file = (id: string, commentId: string, mime = "application/pdf") => ({
  id, workItemId: "TSK-12", commentId, filename: `${id}.pdf`, mime, bytes: 2048,
  sha256: id, storagePath: `/${id}`, uploadedBy: "mason", createdAt: "2026-07-22T08:00:00.000Z",
}) as WorkItemAttachmentWire

const T = (hour: number) => `2026-07-22T${String(hour).padStart(2, "0")}:00:00.000Z`
/** A reply as the gateway stores it: against the thread root, the comment it answered in repliedToId. */
const reply = (id: string, answered: string, hour: number, extra: Partial<WorkItemCommentWire> = {}) =>
  comment(id, `Text of ${id}`, T(hour), { author: "mason", parentCommentId: "op", repliedToId: answered, ...extra })

const THREAD: WorkItemCommentWire[] = [
  comment("op", "Please ship it", T(8), { authorKind: "operator", author: "operator" }),
  reply("r1", "op", 9),
  reply("r2", "op", 10, { author: "alex" }),
  comment("emp", "Separate note", "2026-07-23T08:00:00.000Z", { author: "mason" }),
]

/** op ← d1 ← d2 ← d3 ← d4 ← d5 ← d6: each answers the one before, all stored against the root. */
const CHAIN: WorkItemCommentWire[] = [
  comment("op", "Please ship it", T(8), { authorKind: "operator", author: "operator" }),
  ...[1, 2, 3, 4, 5, 6].map((n) => reply(`d${n}`, n === 1 ? "op" : `d${n - 1}`, 8 + n, { author: n % 2 ? "mason" : "alex" })),
]

function renderCards(thread: WorkItemCommentWire[] = THREAD, focusCommentId: string | null = null) {
  const detail = {
    workItem: workItemNode("TSK-12"),
    spendUsd: 0,
    events: [],
    comments: { comments: thread, total: thread.length },
  } as unknown as WorkItemDetailWire
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const page = (mobile: boolean) => (
    <QueryClientProvider client={client}>
      <MemoryRouter><SessionDirectoryProvider directory={DIRECTORY}>
        <CommentsSection detail={detail} byName={new Map()} mobile={mobile} announce={vi.fn()} focusCommentId={focusCommentId} />
      </SessionDirectoryProvider></MemoryRouter>
    </QueryClientProvider>
  )
  const { rerender } = render(page(false))
  /** The pane crosses the phone breakpoint. */
  return { phone: () => rerender(page(true)), desktop: () => rerender(page(false)), client }
}

/** `a` comes before `b` in reading order. */
const before = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
const toggle = (id = "op") => screen.getByTestId(`comment-replies-toggle-${id}`)
const indentOf = (id: string) => screen.getByTestId(`comment-row-${id}`).style.paddingLeft

/* jsdom lays nothing out: the list's width and the phone breakpoint are fed in, as the browser would measure them. */
let observed: ((width: number) => void) | null = null
function stubViewport({ width, phone = false }: { width: number | null; phone?: boolean }) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: phone && query.includes("700px"), addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  vi.stubGlobal("ResizeObserver", class {
    constructor(private callback: ResizeObserverCallback) {}
    observe = () => {
      if (width !== null) observed = (next) => this.callback([{ contentRect: { width: next } } as ResizeObserverEntry], this as unknown as ResizeObserver)
      observed?.(width ?? 0)
    }
    disconnect = () => {}
    unobserve = () => {}
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  observed = null
  listWorkItemAttachments.mockResolvedValue({ attachments: [file("root-file", "op"), file("reply-file", "r1")] })
  editWorkItemComment.mockResolvedValue({})
  deleteWorkItemComment.mockResolvedValue({})
  addWorkItemComment.mockResolvedValue({ comment: comment("new", "x", "2026-07-24T08:00:00.000Z") })
})
afterEach(() => vi.unstubAllGlobals())

describe("the bubble", () => {
  it("is every comment, the top-level one included: a 14px radius with a 4px top-left corner", () => {
    renderCards()
    for (const id of ["op", "emp"]) {
      const bubble = screen.getByTestId(`comment-bubble-${id}`)
      expect(bubble.className).toContain("rounded-[14px]")
      expect(bubble.className).toContain("rounded-tl-[4px]")
      expect(bubble.contains(screen.getByTestId(`comment-header-${id}`))).toBe(true)
    }
    fireEvent.click(toggle())
    expect(screen.getByTestId("comment-bubble-r1").className).toContain("rounded-tl-[4px]")
  })

  it("tints the operator's with the accent and everyone else's with the tertiary fill", () => {
    renderCards()
    fireEvent.click(toggle())
    expect(screen.getByTestId("comment-bubble-op").className).toContain("var(--accent)")
    expect(screen.getByTestId("comment-bubble-emp").className).toContain("--fill-tertiary")
    expect(screen.getByTestId("comment-bubble-emp").className).not.toContain("var(--accent)")
    expect(screen.getByTestId("comment-bubble-r1").className).toContain("--fill-tertiary")
  })

  it("holds the author, the role chip on the plain background, and the time", () => {
    renderCards()
    const operator = screen.getByTestId("comment-header-op")
    expect(operator.textContent).toContain("Operator")
    expect(within(operator).getByText("Operator").className).toContain("bg-[var(--bg)]")
    expect(screen.getByTestId("comment-header-emp").textContent).toContain("Agent")
    expect(within(screen.getByTestId("comment-header-emp")).getByText("Agent").className).toContain("bg-[var(--bg)]")
  })

  it("has no card, border or divider around a thread", () => {
    renderCards()
    fireEvent.click(toggle())
    const thread = screen.getByTestId("comment-card-op")
    for (const element of [thread, screen.getByTestId("comment-replies-op"), screen.getByTestId("comment-row-r1")]) {
      expect(element.className).not.toMatch(/border|divide|shadow|bg-|rounded|ring/)
    }
    expect(screen.getByTestId("comment-bubble-op").className).not.toMatch(/border|ring-|divide/)
    expect(thread.querySelector("hr, [class*='divide-']")).toBeNull()
    // A bubble is never inside another.
    expect(thread.querySelectorAll("[data-testid^='comment-bubble-'] [data-testid^='comment-bubble-']")).toHaveLength(0)
  })

  it("lights the bubble, not a band around it, when a link leads to the comment", async () => {
    renderCards(THREAD, "r1")
    const reply = await screen.findByTestId("activity-comment-r1")
    expect(reply.hasAttribute("data-flash")).toBe(true)
    expect(screen.getByTestId("comment-bubble-r1").className).toContain("var(--accent)")
  })
})

describe("order inside a comment", () => {
  it("is body, then its files inside the bubble, then the actions under it", async () => {
    renderCards()
    const chip = await screen.findByTestId("comment-attachment-root-file")
    const bubble = screen.getByTestId("comment-bubble-op")
    const actions = screen.getByTestId("activity-reply-op")
    expect(bubble.contains(chip)).toBe(true)
    expect(before(within(bubble).getByText("Please ship it"), chip)).toBe(true)
    expect(before(within(bubble).getByTestId("comment-header-op"), within(bubble).getByText("Please ship it"))).toBe(true)
    expect(bubble.contains(actions)).toBe(false)
    expect(before(bubble, actions)).toBe(true)
    expect(before(chip, actions)).toBe(true)
    expect(before(actions, toggle())).toBe(true)
  })

  it("keeps a reply's file in that reply's bubble, before its actions and the next reply", async () => {
    renderCards()
    await screen.findByTestId("comment-attachment-root-file")
    fireEvent.click(toggle())
    const chip = screen.getByTestId("comment-attachment-reply-file")
    expect(screen.getByTestId("comment-bubble-r1").contains(chip)).toBe(true)
    expect(screen.getByTestId("comment-bubble-r2").contains(chip)).toBe(false)
    expect(before(chip, screen.getByTestId("activity-reply-r1"))).toBe(true)
  })

  it("draws a file chip on the page background with a hairline, so it stands out from the bubble's fill", async () => {
    renderCards()
    const chip = await screen.findByTestId("comment-attachment-root-file")
    expect(chip.className).toMatch(/bg-\[var\(--bg\)\]/)
    expect(chip.className).toMatch(/border/)
    expect(chip.className).not.toContain("--fill-tertiary")
  })
})

describe("the fold", () => {
  it("says how many replies at every level and who was last, and starts folded", () => {
    renderCards(CHAIN)
    expect(toggle().textContent).toContain("6 replies · last by")
    expect(toggle().textContent).toContain("alex")
    expect(toggle().getAttribute("aria-expanded")).toBe("false")
    expect(screen.queryByTestId("activity-comment-d1")).toBeNull()
    expect(screen.getAllByTestId(/^comment-replies-toggle-/)).toHaveLength(1)
  })

  it("opens to every level at once, and folds again", () => {
    renderCards(CHAIN)
    fireEvent.click(toggle())
    expect(toggle().getAttribute("aria-expanded")).toBe("true")
    for (const n of [1, 2, 3, 4, 5, 6]) expect(within(screen.getByTestId("comment-card-op")).getByTestId(`activity-comment-d${n}`)).toBeTruthy()
    fireEvent.click(toggle())
    expect(screen.queryByTestId("activity-comment-d1")).toBeNull()
  })

  it("has no toggle on a comment nobody answered", () => {
    renderCards()
    expect(screen.queryByTestId("comment-replies-toggle-emp")).toBeNull()
  })

  it("opens by itself when a link leads to a reply many levels down, and lights it", async () => {
    renderCards(CHAIN, "d5")
    const target = await screen.findByTestId("activity-comment-d5")
    expect(toggle().getAttribute("aria-expanded")).toBe("true")
    expect(target.hasAttribute("data-flash")).toBe(true)
  })

  it("opens when a reply to a deep reply is sent, and sends that reply's id", async () => {
    renderCards(CHAIN)
    fireEvent.click(toggle())
    fireEvent.click(screen.getByTestId("activity-reply-d3"))
    fireEvent.change(screen.getByTestId("reply-composer-input"), { target: { value: "Deeper" } })
    fireEvent.click(screen.getByTestId("reply-composer-send"))
    await waitFor(() => expect(addWorkItemComment).toHaveBeenCalledWith("TSK-12", "Deeper", "d3"))
    expect(toggle().getAttribute("aria-expanded")).toBe("true")
  })
})

describe("the order of replies", () => {
  it("runs newest first among siblings, with a reply's own replies directly under it", () => {
    renderCards([
      comment("op", "Root", T(8), { authorKind: "operator", author: "operator" }),
      reply("a", "op", 9),
      reply("b", "op", 10),
      reply("a1", "a", 11),
      reply("a2", "a", 12),
      reply("a1x", "a1", 13),
    ])
    fireEvent.click(toggle())
    const order = [...screen.getByTestId("comment-replies-op").querySelectorAll("[data-testid^='comment-row-']")].map((row) => row.getAttribute("data-testid"))
    expect(order).toEqual(["comment-row-b", "comment-row-a", "comment-row-a2", "comment-row-a1", "comment-row-a1x"])
  })

  it("keeps a deleted comment where it was, so its replies stay under it", () => {
    renderCards([
      comment("op", "Root", T(8), { authorKind: "operator", author: "operator" }),
      reply("gone", "op", 9, { deletedAt: T(20), body: "" }),
      reply("kid", "gone", 10),
    ])
    fireEvent.click(toggle())
    expect(within(screen.getByTestId("activity-comment-gone")).getByText("[deleted]")).toBeTruthy()
    expect(screen.getByTestId("comment-row-kid").getAttribute("data-depth")).toBe("2")
    expect(before(screen.getByTestId("activity-comment-gone"), screen.getByTestId("activity-comment-kid"))).toBe(true)
  })

  it("keeps a reply whose answered comment is not loaded under its thread root", () => {
    renderCards([comment("op", "Root", T(8)), reply("r", "wic_unloaded", 9)])
    fireEvent.click(toggle())
    expect(screen.getByTestId("comment-row-r").getAttribute("data-depth")).toBe("1")
  })
})

describe("the step", () => {
  it("is 24px a level on desktop, from one bubble's edge to the next", () => {
    stubViewport({ width: 900 })
    renderCards(CHAIN)
    fireEvent.click(toggle())
    expect(["d1", "d2", "d3", "d4"].map(indentOf)).toEqual(["24px", "48px", "72px", "96px"])
    // The fold's toggle starts where the first reply does.
    expect(toggle().parentElement?.style.paddingLeft).toBe("24px")
    expect(screen.queryByTestId("activity-replied-to-d4")).toBeNull()
  })

  it("tells a screen reader whom a reply answers where only its position shows it, with nothing to tab to", () => {
    stubViewport({ width: 900 })
    renderCards([CHAIN[0], reply("d1", "op", 9, { author: `session:${CHAT}` }), reply("d2", "d1", 10)])
    fireEvent.click(toggle())
    expect(screen.getByTestId("activity-replied-to-hidden-d1").textContent).toBe("replying to You")
    expect(within(screen.getByTestId("comment-header-d1")).getByRole("button").textContent).toContain("Layout check")
    const hidden = screen.getByTestId("activity-replied-to-hidden-d2")
    expect(hidden.textContent).toBe("replying to Layout check")
    expect(hidden.querySelector("a, button, [tabindex]")).toBeNull()
  })

  it("is 18px a level at 700px wide and below", () => {
    stubViewport({ width: 900, phone: true })
    renderCards(CHAIN)
    fireEvent.click(toggle())
    expect(["d1", "d2", "d3", "d4"].map(indentOf)).toEqual(["18px", "36px", "54px", "72px"])
  })

  it("stops growing when another step would leave a bubble under 215px, and from there says whom each reply answers", () => {
    // 330 wide: 28px of avatar, then a bubble that must stay 215 wide, leaves 87px of step: three of 24.
    stubViewport({ width: 330 })
    renderCards(CHAIN)
    fireEvent.click(toggle())
    expect(["d1", "d2", "d3", "d4", "d5", "d6"].map(indentOf)).toEqual(["24px", "48px", "72px", "72px", "72px", "72px"])
    for (const n of [1, 2, 3]) {
      expect(screen.getByTestId(`comment-row-d${n}`).hasAttribute("data-step-stopped")).toBe(false)
      expect(screen.queryByTestId(`activity-replied-to-d${n}`)).toBeNull()
    }
    for (const n of [4, 5, 6]) {
      expect(screen.getByTestId(`comment-row-d${n}`).hasAttribute("data-step-stopped")).toBe(true)
      expect(screen.getByTestId(`activity-replied-to-d${n}`).textContent).toContain("replying to")
    }
    // d5 answered d4, which mason wrote: the line names the comment actually answered.
    expect(screen.getByTestId("activity-replied-to-d5").textContent).toContain("alex")
    expect(screen.getByTestId("activity-replied-to-d6").textContent).toContain("mason")
  })

  it("stops sooner on a phone's smaller step only by fitting more levels, never by narrowing a bubble", () => {
    stubViewport({ width: 330, phone: true })
    renderCards(CHAIN)
    fireEvent.click(toggle())
    // floor(87 / 18) = 4 levels, 72px.
    expect(["d1", "d2", "d3", "d4", "d5", "d6"].map(indentOf)).toEqual(["18px", "36px", "54px", "72px", "72px", "72px"])
    expect(screen.queryByTestId("activity-replied-to-d4")).toBeNull()
    expect(screen.getByTestId("activity-replied-to-d5")).toBeTruthy()
  })

  it("does not step in at all in a list too narrow to hold a 215px bubble, and names whom each reply answers", () => {
    stubViewport({ width: 245 })
    renderCards(CHAIN)
    fireEvent.click(toggle())
    expect(["d1", "d2", "d6"].map(indentOf)).toEqual(["0px", "0px", "0px"])
    expect(screen.getByTestId("activity-replied-to-d1").textContent).toContain("You")
  })

  it("follows the pane as it is resized", () => {
    stubViewport({ width: 900 })
    renderCards(CHAIN)
    fireEvent.click(toggle())
    expect(indentOf("d6")).toBe("144px")
    observed?.(330)
    return waitFor(() => expect(indentOf("d6")).toBe("72px"))
  })

  it("goes on to a depth of twelve and more without a limit in the tree", () => {
    stubViewport({ width: 1280 })
    const deep = [comment("op", "Root", T(1), { authorKind: "operator", author: "operator" })]
    for (let n = 1; n <= 14; n += 1) deep.push(reply(`d${n}`, n === 1 ? "op" : `d${n - 1}`, 1, { createdAt: `2026-07-22T02:${String(n).padStart(2, "0")}:00.000Z` }))
    renderCards(deep)
    expect(toggle().textContent).toContain("14 replies")
    fireEvent.click(toggle())
    expect(indentOf("d12")).toBe("288px")
    expect(screen.getByTestId("comment-row-d14").getAttribute("data-depth")).toBe("14")
  })
})

describe("the reply line", () => {
  const lines = (id: string) => [...screen.getByTestId(id).querySelectorAll(":scope > [data-thread-line]")].map((line) => line.getAttribute("data-thread-line"))

  it("comes down from a comment to its toggle while folded, and on to the last reply once open", () => {
    stubViewport({ width: 900 })
    renderCards()
    const row = toggle().parentElement as HTMLElement
    const pieces = () => [...row.querySelectorAll(":scope > [data-thread-line]")].map((line) => line.getAttribute("data-thread-line"))
    expect(screen.getByTestId("comment-card-op").querySelector("[data-thread-line='start']")).toBeTruthy()
    expect(pieces()).toEqual(["join"])
    fireEvent.click(toggle())
    expect(pieces()).toEqual(["passing", "join"])
    // Newest first: r2 is listed above r1, so the line passes r2 and ends at r1.
    expect(lines("comment-row-r2")).toEqual(["passing", "join"])
    expect(lines("comment-row-r1")).toEqual(["join"])
  })

  it("is not drawn on a comment nobody answered, and says nothing to a screen reader", () => {
    renderCards()
    expect(screen.getByTestId("comment-card-emp").querySelector("[data-thread-line]")).toBeNull()
    for (const line of document.querySelectorAll("[data-thread-line]")) expect(line.getAttribute("aria-hidden")).toBe("true")
  })
})

describe("the reply box", () => {
  it("opens under the comment being answered, above its replies, and leaves the new-comment box alone", () => {
    renderCards()
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "A new comment" } })
    fireEvent.click(screen.getByTestId("activity-reply-op"))
    const box = screen.getByTestId("reply-box-op")
    expect(before(screen.getByTestId("comment-bubble-op"), box)).toBe(true)
    expect(before(box, toggle())).toBe(true)
    expect((screen.getByTestId("reply-composer-input") as HTMLTextAreaElement).value).toBe("")
    expect((screen.getByTestId("composer-input") as HTMLTextAreaElement).value).toBe("A new comment")
    expect(screen.getByTestId("composer-input").getAttribute("aria-label")).toBe("Add a comment")
  })

  it("moves to another comment, and keeps what was written under the first", () => {
    renderCards()
    fireEvent.click(screen.getByTestId("activity-reply-op"))
    fireEvent.change(screen.getByTestId("reply-composer-input"), { target: { value: "For op" } })
    fireEvent.click(screen.getByTestId("activity-reply-emp"))
    expect(screen.queryByTestId("reply-box-op")).toBeNull()
    expect((screen.getByTestId("reply-composer-input") as HTMLTextAreaElement).value).toBe("")
    fireEvent.click(screen.getByTestId("activity-reply-op"))
    expect((screen.getByTestId("reply-composer-input") as HTMLTextAreaElement).value).toBe("For op")
  })

  const typed = (id: string) => (screen.getByTestId(id) as HTMLTextAreaElement).value
  const write = (id: string, value: string) => fireEvent.change(screen.getByTestId(id), { target: { value } })

  it("takes its text to the phone's one bar, and the new comment is still there after Cancel", () => {
    const view = renderCards()
    write("composer-input", "A new comment")
    fireEvent.click(screen.getByTestId("activity-reply-op"))
    write("reply-composer-input", "A reply")
    view.phone()
    expect(screen.queryByTestId("reply-composer-input")).toBeNull()
    expect(screen.getByTestId("composer-input").getAttribute("aria-label")).toBe("Reply")
    expect(typed("composer-input")).toBe("A reply")
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    expect(typed("composer-input")).toBe("A new comment")
  })

  it("takes a reply begun on the phone under its comment on desktop, and leaves the top box as it was", async () => {
    const view = renderCards()
    view.phone()
    write("composer-input", "A new comment")
    fireEvent.click(screen.getByTestId("activity-reply-op"))
    expect(typed("composer-input")).toBe("")
    write("composer-input", "A reply")
    view.desktop()
    expect(typed("composer-input")).toBe("A new comment")
    expect(typed("reply-composer-input")).toBe("A reply")
    fireEvent.click(screen.getByTestId("reply-composer-send"))
    await waitFor(() => expect(addWorkItemComment).toHaveBeenCalledWith("TSK-12", "A reply", "op"))
  })

  it("stays, with its text, when the comment being answered is deleted", async () => {
    const { client } = renderCards()
    fireEvent.click(screen.getByTestId("activity-reply-emp"))
    write("reply-composer-input", "Half a reply")
    act(() => {
      client.setQueryData(["work-item-comments", "TSK-12", 0], { comments: THREAD.map((c) => (c.id === "emp" ? { ...c, body: "", deletedAt: T(20) } : c)), total: THREAD.length })
    })
    await waitFor(() => expect(within(screen.getByTestId("activity-comment-emp")).getByText("[deleted]")).toBeTruthy())
    expect(typed("reply-composer-input")).toBe("Half a reply")
  })

  it("gets a failed reply's text back even when it was opened again before the failure arrived", async () => {
    let fail = (_: Error) => {}
    addWorkItemComment.mockReturnValue(new Promise((_, reject) => { fail = reject }))
    renderCards()
    fireEvent.click(screen.getByTestId("activity-reply-op"))
    write("reply-composer-input", "This one fails")
    fireEvent.click(screen.getByTestId("reply-composer-send"))
    await waitFor(() => expect(addWorkItemComment).toHaveBeenCalled())
    fireEvent.click(screen.getByTestId("activity-reply-op"))
    expect(typed("reply-composer-input")).toBe("")
    await act(async () => fail(new Error("no")))
    await waitFor(() => expect(typed("reply-composer-input")).toBe("This one fails"))
  })

  it("comes into view when it opens, and gives focus back to Reply when it is sent or cancelled", async () => {
    const scrolled: Element[] = []
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element) { scrolled.push(this) }
    try {
      renderCards()
      fireEvent.click(screen.getByTestId("activity-reply-op"))
      await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("reply-composer-input")))
      expect(scrolled).toContain(screen.getByTestId("reply-box-op"))
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
      await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("activity-reply-op")))
      fireEvent.click(screen.getByTestId("activity-reply-op"))
      write("reply-composer-input", "Sent")
      fireEvent.click(screen.getByTestId("reply-composer-send"))
      await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("activity-reply-op")))
    } finally {
      Element.prototype.scrollIntoView = original
    }
  })

  it("stays open when a new comment is sent from the other box", async () => {
    renderCards()
    fireEvent.click(screen.getByTestId("activity-reply-op"))
    fireEvent.change(screen.getByTestId("reply-composer-input"), { target: { value: "Not yet" } })
    fireEvent.change(screen.getByTestId("composer-input"), { target: { value: "A new comment" } })
    fireEvent.click(screen.getByTestId("composer-send"))
    await waitFor(() => expect(addWorkItemComment).toHaveBeenCalledWith("TSK-12", "A new comment", undefined))
    expect((screen.getByTestId("reply-composer-input") as HTMLTextAreaElement).value).toBe("Not yet")
  })
})

describe("edit and delete", () => {
  it("leave a long comment opened by Show more open after an edit is cancelled", () => {
    renderCards([comment("long", "word ".repeat(100), T(8), { authorKind: "operator", author: "operator" })])
    fireEvent.click(screen.getByRole("button", { name: "Show more" }))
    fireEvent.click(screen.getByTestId("activity-edit-start-long"))
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    expect(screen.getByRole("button", { name: "Show less" })).toBeTruthy()
  })

  it("neither asks nor takes the question back on the repeats of a held Enter", () => {
    renderCards([comment("mine", "Mine", T(8), { authorKind: "operator", author: "operator" })])
    const held = (testId: string) => fireEvent.keyDown(screen.getByTestId(testId), { key: "Enter", repeat: true })

    expect(held("activity-delete-mine")).toBe(false)
    fireEvent.click(screen.getByTestId("activity-delete-mine"))
    expect(held("activity-delete-cancel-mine")).toBe(false)
    expect(held("activity-delete-yes-mine")).toBe(false)
  })

  it("edit in place inside the bubble, and delete after asking, at any depth", async () => {
    renderCards(CHAIN)
    fireEvent.click(screen.getByTestId("activity-edit-start-op"))
    expect(screen.getByTestId("comment-bubble-op").contains(screen.getByTestId("activity-edit-op"))).toBe(true)
    fireEvent.change(screen.getByTestId("activity-edit-op"), { target: { value: "Ship it today" } })
    fireEvent.click(screen.getByTestId("activity-edit-save-op"))
    await waitFor(() => expect(editWorkItemComment).toHaveBeenCalledWith("TSK-12", "op", "Ship it today"))

    fireEvent.click(toggle())
    fireEvent.click(screen.getByTestId("activity-delete-d5"))
    expect(deleteWorkItemComment).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId("activity-delete-yes-d5"))
    await waitFor(() => expect(deleteWorkItemComment).toHaveBeenCalledWith("TSK-12", "d5"))
  })
})
