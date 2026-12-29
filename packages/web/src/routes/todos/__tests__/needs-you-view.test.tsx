import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, fireEvent, waitFor, within, act } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import type { WorkItemCompactWire, WorkItemOpenDetailWire, WorkItemStatusWire } from "@/lib/api"
import { createBrowserGatewayTransport, installGatewayTransport } from "@/lib/gateway-transport"
import { NeedsYouView, attentionIdLine } from "../needs-you-view"
import { CascadeCloseHost } from "../cascade-close-host"
import { answerCascadeClose } from "@/test/cascade-close"
import "@/test/preload-dialogs"

/* Todos v2 slice 6 stage C — the Attention inbox restyled to states.html §1:
 * fixed kicker order, oldest-first within a group, mono ID line, the voice's
 * rail quote (reason notes from detail enrichment), and blocked items route
 * through legalTargets() menus. */

vi.mock("@/routes/settings-provider", () => ({
  useSettings: () => ({ settings: { employeeOverrides: {} } }),
}))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => ({ principal: null, authState: { accountsEnabled: true, hasAccounts: true } }) }))
vi.mock("@/lib/accounts-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/accounts-api")>()
  return { ...actual, accountsApi: { ...actual.accountsApi, listPeople: async () => [{ id: "mia1", displayName: "Mia Member", initials: "MM", email: "m@example.test", instanceRole: "member", status: "active", boards: [] }] } }
})

const getWorkItem = vi.fn()
const getWorkItemTree = vi.fn()
const getWorkItems = vi.fn()
const getWorkItemTrees = vi.fn()
const setWorkItemStatus = vi.fn()
const ACTIVE_ORIGIN = "https://qa-a.example:7779"

let restoreTransport: (() => void) | null = null

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      ...actual.api,
      getWorkItem: (...a: unknown[]) => getWorkItem(...a),
      getWorkItemTree: (...a: unknown[]) => getWorkItemTree(...a),
      getWorkItems: (...a: unknown[]) => getWorkItems(...a),
      getWorkItemTrees: (...a: unknown[]) => getWorkItemTrees(...a),
      setWorkItemStatus: (...a: unknown[]) => setWorkItemStatus(...a),
    },
  }
})

function item(
  id: string,
  status: WorkItemStatusWire,
  over: Partial<WorkItemCompactWire> = {},
): WorkItemCompactWire {
  return {
    id,
    title: "Review this Todo",
    status,
    department: null,
    assignee: null,
    source: "cron",
    sourceRef: "cron:job:2026",
    updatedAt: "2026-07-05T11:00:00.000Z",
    ...over,
  }
}

/** Detail enrichment that gives every card the same blocked-reason note. */
function stopNote(note: string) {
  getWorkItems.mockImplementation((ids: string[]) =>
    Promise.resolve({
      workItems: ids.map((id) => ({
        workItem: { id, version: 3, rounds: 0, source: "cron" },
        events: [
          {
            id: "e1", workItemId: id, kind: "status_change", fromStatus: "executing",
            toStatus: "blocked", actor: "mason", detail: { note },
            createdAt: "2026-07-04T09:00:00.000Z",
          },
        ],
      })),
    }),
  )
}

function renderView(items: WorkItemCompactWire[]) {
  const onOpen = vi.fn<(id: string) => void>()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <CascadeCloseHost />
        <NeedsYouView items={items} byName={new Map()} onOpen={onOpen} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { onOpen, container: view.container }
}

beforeEach(() => {
  restoreTransport = installGatewayTransport(createBrowserGatewayTransport({
    origin: ACTIVE_ORIGIN,
    request: vi.fn(),
    navigate: vi.fn(),
  }))
  vi.clearAllMocks()
  getWorkItem.mockRejectedValue(Object.assign(new Error("nf"), { status: 404 }))
  getWorkItemTree.mockRejectedValue(Object.assign(new Error("nf"), { status: 404 }))
  getWorkItems.mockResolvedValue({ workItems: [] })
  getWorkItemTrees.mockResolvedValue({ trees: {} })
})

afterEach(() => {
  restoreTransport?.()
  restoreTransport = null
})

describe("NeedsYouView", () => {
  it("names a Todo's creator as the member's agent when it made it, in the gateway's words, and as the member when the member did", async () => {
    renderView([
      item("wi_private_pat", "in_review", { title: "Made by Pat", source: "connector", sourceRef: null, createdBy: "user:mia1", createdByLabel: "Pat (for Mia Member, a board member)" }),
      item("wi_private_mia", "in_review", { title: "Made by Mia", source: "connector", sourceRef: null, createdBy: "user:mia1" }),
    ])
    const pat = screen.getByText("Made by Pat").closest('[data-testid="needs-item"]') as HTMLElement
    const mia = screen.getByText("Made by Mia").closest('[data-testid="needs-item"]') as HTMLElement
    expect(pat.textContent).toContain("Pat (for Mia Member, a board member)")
    expect(pat.querySelector('[data-testid="human-avatar"], [data-testid="human-avatar-pending"]')).toBeNull()
    await waitFor(() => expect(mia.textContent).toContain("Mia Member"))
    expect(mia.textContent).not.toContain("Pat")
  })

  it("shows the All quiet. zero state when nothing needs the caller (states mock §6)", () => {
    renderView([])
    expect(screen.getByTestId("needs-you-empty")).toBeTruthy()
    expect(screen.getByText("All quiet.")).toBeTruthy()
  })

  it("groups by kind in fixed kicker order — Recovering, Manager, Blocked — oldest first within a group", () => {
    renderView([
      item("wi_private_blocked_new", "blocked", { title: "Newer block", updatedAt: "2026-07-05T11:00:00.000Z" }),
      item("wi_private_blocked_old", "blocked", { title: "Older block", updatedAt: "2026-07-01T09:00:00.000Z" }),
      item("wi_private_manager", "in_review", { title: "Manager item", attentionLane: "manager" }),
      item("wi_private_recovering", "blocked", { title: "Recovering item", attentionLane: "recovering" }),
    ])
    const groups = screen.getAllByTestId(/needs-group-/).map((el) => el.getAttribute("data-testid"))
    expect(groups).toEqual(["needs-group-recovering", "needs-group-manager", "needs-group-blocked"])
    // Oldest-first inside Blocked: the longest-waiting ask wins.
    const blocked = screen.getByTestId("needs-group-blocked")
    const titles = Array.from(blocked.querySelectorAll('[data-testid="needs-item"]')).map((el) => el.textContent ?? "")
    expect(titles[0]).toContain("Older block")
    expect(titles[1]).toContain("Newer block")
  })

  it("offers no approve or reject controls on any card", () => {
    renderView([item("wi_private_blocked", "blocked"), item("wi_private_review", "in_review", { attentionLane: "manager" })])
    expect(screen.queryByTestId("needs-approve")).toBeNull()
    expect(screen.queryByTestId("needs-reject")).toBeNull()
    expect(screen.queryByTestId("needs-group-approval")).toBeNull()
  })

  it("shows an attachment ref in the card's quote as a thumbnail, not a token", async () => {
    stopNote("Ship this? attachment:TSK-12:wia_ab12cd34ef56:image/png")
    renderView([item("TSK-12", "blocked")])
    await screen.findByTestId("attachment-ref-thumb-wia_ab12cd34ef56")
    const card = screen.getByTestId("needs-item")
    expect(card.textContent).toContain("Ship this?")
    expect(card.textContent).not.toContain("wia_ab12cd34ef56:image/png")
    const thumb = screen.getByTestId("attachment-ref-thumb-wia_ab12cd34ef56")
    expect(thumb.querySelector("img")?.getAttribute("src"))
      .toBe(`/api/work-items/TSK-12/attachments/wia_ab12cd34ef56?thumb=1`)
  })

  it("shows a ref whose bytes are gone as a named file row rather than a broken image", async () => {
    stopNote("Still there? attachment:TSK-12:wia_ab12cd34ef56:image/png")
    renderView([item("TSK-12", "blocked")])
    fireEvent.error((await screen.findByTestId("attachment-ref-thumb-wia_ab12cd34ef56")).querySelector("img")!)

    expect(screen.queryByTestId("attachment-ref-thumb-wia_ab12cd34ef56")).toBeNull()
    expect(screen.getByTestId("attachment-ref-file-wia_ab12cd34ef56")).toBeTruthy()
  })

  it("Unblock… lists the legal exits from legalTargets() and commits the chosen transition", async () => {
    setWorkItemStatus.mockResolvedValue({ workItem: {}, escalated: false })
    renderView([item("wi_private_blocked", "blocked", { title: "Blocked item" })])
    const trigger = screen.getByTestId("needs-unblock")
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" })
    fireEvent.click(trigger)
    // The legality module's edges from blocked — backlog leads the manual
    // exits, and executing resumes the work in place.
    const backlog = await screen.findByTestId("needs-unblock-backlog")
    expect(screen.getByTestId("needs-unblock-in_review")).toBeTruthy()
    expect(screen.getByTestId("needs-unblock-executing")).toBeTruthy()
    fireEvent.click(backlog)
    await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("wi_private_blocked", "backlog", undefined))
  })

  describe("Done over open sub-Todos", () => {
    const subtree = {
      root: { ...item("wi_private_blocked", "blocked"), children: [{ ...item("wi_private_child", "executing", { title: "Open child" }), children: [] }] },
      totals: { blocked: 1, executing: 1 }, // the root counts itself
      spendUsd: 0,
    }
    async function chooseDone() {
      getWorkItemTrees.mockResolvedValue({ trees: { wi_private_blocked: subtree } })
      getWorkItemTree.mockResolvedValue({ tree: subtree })
      setWorkItemStatus.mockResolvedValue({ workItem: {}, escalated: false })
      renderView([item("wi_private_blocked", "blocked", { title: "Blocked item" })])
      const trigger = screen.getByTestId("needs-unblock")
      fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" })
      fireEvent.click(trigger)
      // The menu offers Done live, naming what it also closes, once the sub-Todos are counted.
      await waitFor(() => expect(screen.getByTestId("needs-unblock-done").textContent).toContain("also closes 1 open sub-Todo"))
      fireEvent.click(screen.getByTestId("needs-unblock-done"))
    }

    it("asks first, and a Cancel leaves the Todo untouched", async () => {
      await chooseDone()
      await answerCascadeClose("cancel")
      await waitFor(() => expect(screen.queryByTestId("cascade-close-dialog")).toBeNull())
      expect(setWorkItemStatus).not.toHaveBeenCalled()
    })

    it("closes it with its sub-Todos once Confirm is pressed, and not before", async () => {
      await chooseDone()
      await screen.findByTestId("cascade-close-dialog")
      expect(setWorkItemStatus).not.toHaveBeenCalled()
      await answerCascadeClose("confirm")
      await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledTimes(1))
      expect(setWorkItemStatus).toHaveBeenCalledWith("wi_private_blocked", "done", undefined, { cascade: true })
    })
  })

  describe("the close gate where the view holds no tree for the Todo", () => {
    const node = (id: string, status: WorkItemStatusWire, children: unknown[] = []) => ({ ...item(id, status), children })
    const treeOf = (root: ReturnType<typeof node>) => ({ tree: { root, totals: {}, spendUsd: 0 } })
    const withOpenChild = treeOf(node("TSK-61", "blocked", [node("TSK-62", "executing")]))

    function openMenu(card?: HTMLElement) {
      const trigger = card ? within(card).getByTestId("needs-unblock") : screen.getByTestId("needs-unblock")
      fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" })
      fireEvent.click(trigger)
    }
    const row = (status: WorkItemStatusWire) => screen.getByTestId(`needs-unblock-${status}`)
    const isHeld = (status: WorkItemStatusWire) => row(status).getAttribute("aria-disabled") === "true"

    it("reads an item past the first 60 when its menu opens, and offers the close that takes its sub-Todo", async () => {
      getWorkItemTree.mockResolvedValue(withOpenChild)
      setWorkItemStatus.mockResolvedValue({ workItem: {}, escalated: false })
      const older = Array.from({ length: 60 }, (_, i) => item(`TSK-${i + 1}`, "blocked", { updatedAt: "2026-07-01T09:00:00.000Z" }))
      renderView([...older, item("TSK-61", "blocked", { title: "Past the cap" })])
      await waitFor(() => expect(getWorkItemTrees).toHaveBeenCalled())
      expect(getWorkItemTrees.mock.calls[0]![0]).not.toContain("TSK-61")
      expect(getWorkItemTree).not.toHaveBeenCalled()

      openMenu(screen.getByText("Past the cap").closest('[data-testid="needs-item"]') as HTMLElement)
      await waitFor(() => expect(row("done").textContent).toContain("also closes 1 open sub-Todo"))
      expect(isHeld("cancelled")).toBe(true)
      fireEvent.click(row("done"))
      await answerCascadeClose("confirm")
      await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-61", "done", undefined, { cascade: true }))
    })

    it("holds Done and Cancelled, and nothing else, until the sub-Todos are read", async () => {
      let answer!: (value: unknown) => void
      getWorkItemTree.mockReturnValue(new Promise((resolve) => { answer = resolve }))
      renderView([item("TSK-61", "blocked")])
      openMenu()

      expect(isHeld("done")).toBe(true)
      expect(isHeld("cancelled")).toBe(true)
      expect(row("done").textContent).toContain("Checking sub-Todos…")
      expect(isHeld("backlog")).toBe(false)
      fireEvent.click(row("done"))
      expect(setWorkItemStatus).not.toHaveBeenCalled()

      answer(treeOf(node("TSK-61", "blocked")))
      await waitFor(() => expect(isHeld("done")).toBe(false))
      expect(isHeld("cancelled")).toBe(false)
    })

    it("keeps Done and Cancelled held, and says why, when the read fails", async () => {
      renderView([item("TSK-61", "blocked")])
      openMenu()

      await waitFor(() => expect(row("done").textContent).toContain("Sub-Todos could not be read"))
      expect(isHeld("done")).toBe(true)
      expect(isHeld("cancelled")).toBe(true)
    })

    it("offers a plain Done when only a grandchild is open, as the Todo page does", async () => {
      const root = node("TSK-61", "blocked", [node("TSK-62", "done", [node("TSK-63", "executing")])])
      getWorkItemTrees.mockResolvedValue({ trees: { "TSK-61": { root, totals: { blocked: 1, done: 1, executing: 1 }, spendUsd: 0 } } })
      setWorkItemStatus.mockResolvedValue({ workItem: {}, escalated: false })
      renderView([item("TSK-61", "blocked")])
      // The batch tree has to be in the view before the menu is read, or a plain Done here would say nothing about it.
      await waitFor(() => expect(getWorkItemTrees).toHaveBeenCalled())
      await act(() => new Promise((resolve) => setTimeout(resolve, 20)))
      openMenu()

      expect(isHeld("done")).toBe(false)
      expect(row("done").textContent).not.toContain("also closes")
      expect(getWorkItemTree).not.toHaveBeenCalled()
      fireEvent.click(row("done"))
      await waitFor(() => expect(setWorkItemStatus).toHaveBeenCalledWith("TSK-61", "done", undefined))
    })
  })

  it("a blocked item whose stop was an escalation event reads as escalated, without a round count", () => {
    const detail = {
      workItem: { id: "wi_private_blocked", rounds: 2 },
      events: [{ id: "e1", workItemId: "wi_private_blocked", kind: "escalated", fromStatus: "in_review", toStatus: "blocked", createdAt: "2026-07-05T11:00:00.000Z", detail: { reason: "max-rounds-exhausted" } }],
    } as unknown as WorkItemOpenDetailWire
    const line = attentionIdLine(item("wi_private_blocked", "blocked"), "blocked", detail)
    expect(line).toContain("escalated")
    expect(line).not.toContain("round")
  })

  it("reads a migrated escalation through the migration move, from when it escalated", () => {
    const detail = {
      workItem: { id: "wi_private_blocked", rounds: 1 },
      events: [
        { id: "e1", workItemId: "wi_private_blocked", kind: "status_change", fromStatus: "executing", toStatus: "escalated", createdAt: "2026-07-05T11:00:00.000Z", detail: { note: "which vendor?" } },
        { id: "e2", workItemId: "wi_private_blocked", kind: "status_change", fromStatus: "escalated", toStatus: "blocked", actor: "migration", createdAt: new Date().toISOString(), detail: { reason: "retired-status", declared: true } },
      ],
    } as unknown as WorkItemOpenDetailWire
    const line = attentionIdLine(item("wi_private_blocked", "blocked"), "blocked", detail)
    expect(line).toMatch(/^escalated \d+ jul|^escalated jul \d+/i)
    expect(line).not.toContain("round")
  })

  it("the voice quotes the blocked reason note from detail enrichment", async () => {
    getWorkItems.mockImplementation((ids: string[]) =>
      Promise.resolve({
        workItems: ids.map((id) => ({
          workItem: { id, version: 3, rounds: 0, source: "cron" },
          events: [
            {
              id: "e1", workItemId: id, kind: "status_change", fromStatus: "executing",
              toStatus: "blocked", actor: "mason", detail: { note: "Waiting on vendor sandbox keys" },
              createdAt: "2026-07-04T09:00:00.000Z",
            },
          ],
        })),
      }),
    )
    renderView([item("wi_private_blocked", "blocked")])
    await waitFor(() => expect(screen.getByText("Waiting on vendor sandbox keys")).toBeTruthy())
  })

  it("the voice quotes a blocker posted as a comment, from the detail's blockReason", async () => {
    getWorkItems.mockImplementation((ids: string[]) =>
      Promise.resolve({
        workItems: ids.map((id) => ({
          workItem: { id, version: 3, rounds: 0, source: "cron" },
          events: [{
            id: "e1", workItemId: id, kind: "status_change", fromStatus: "executing",
            toStatus: "blocked", actor: "mason", detail: { blockerCommentId: "wic_aaaaaaaaaaaa" },
            createdAt: "2026-07-04T09:00:00.000Z",
          }],
          blockReason: { text: "Need the sandbox keys from you", source: "comment", commentId: "wic_aaaaaaaaaaaa", actor: "mason", at: "2026-07-04T08:59:00.000Z" },
        })),
      }),
    )
    renderView([item("wi_private_blocked", "blocked")])
    await waitFor(() => expect(screen.getByText("Need the sandbox keys from you")).toBeTruthy())
  })

  // QA regression 2026-07-10: the gateway's sessionRef is { sessionId, ref? } —
  // an unassigned session-sourced item must render (it used to crash the
  // whole lens reading `.id` off the real shape).
  it("renders an unassigned session-sourced item from the real sessionRef shape", () => {
    renderView([
      item("sess", "blocked", {
        source: "session",
        sourceRef: "session:sess_1234567890abcdef:launch-note",
        sessionRef: { sessionId: "sess_1234567890abcdef", ref: "launch-note" },
      }),
      item("bare", "blocked", {
        source: "session",
        sourceRef: "session:sess_zz999",
        sessionRef: { sessionId: "sess_zz999" },
      }),
    ])
    expect(screen.getAllByTestId("needs-item")).toHaveLength(2)
    expect(screen.getByText("Session · launch-note")).toBeTruthy()
    // No ref suffix → the shortened session id, never a crash.
    expect(screen.getByText("Session · sess_zz999")).toBeTruthy()
  })

  it("never renders an opaque work-item id from identity or reference fields (the ID line renders public ids only)", () => {
    const { container } = renderView([
      item("wi_private_card", "blocked", {
        sourceRef: "workflow:wi_private_source:run",
      }),
    ])
    expect(container.innerHTML).not.toMatch(/wi_[a-z0-9_-]+/i)
  })

  it("the ID line renders the public id + status phrase (TSK-26 · In review)", () => {
    renderView([item("TSK-26", "in_review", { attentionLane: "manager" })])
    expect(screen.getByText("TSK-26 · In review")).toBeTruthy()
  })
})
