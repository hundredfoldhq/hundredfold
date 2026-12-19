import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor } from "@testing-library/react"
import axe from "axe-core"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemDetailWire, WorkItemFullWire } from "@/lib/api"
import { comment, event } from "./fixtures/task-wire"

/* What a board member's employee writes or does is shown as "Pat (for Mia, a board member)", not as the member: the gateway sends
 * the words (`authorLabel`, `actorLabel`, `createdByLabel`) and every place on the Todo page that names who wrote or did something
 * shows them, whoever reads: the owner, the member and another member. A member's own comment, with no label, is drawn as ever. */

const { settings, auth, directory } = vi.hoisted(() => ({
  settings: { operatorEmoji: null as string | null, employeeOverrides: {} },
  auth: { value: null as unknown },
  directory: { listPeople: vi.fn(), getMemberPeople: vi.fn() },
}))

vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => auth.value }))
vi.mock("@/lib/accounts-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/accounts-api")>()
  return { ...actual, accountsApi: { ...actual.accountsApi, listPeople: directory.listPeople, getMemberPeople: directory.getMemberPeople } }
})
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItemComments: vi.fn().mockResolvedValue({ comments: [], total: 0 }),
      listWorkItemAttachments: vi.fn().mockResolvedValue({ attachments: [] }),
      addWorkItemComment: vi.fn(),
      editWorkItemComment: vi.fn(),
      deleteWorkItemComment: vi.fn(),
      uploadWorkItemAttachment: vi.fn(),
      workItemAttachmentUrl: (id: string, aid: string) => `/api/work-items/${id}/attachments/${aid}`,
    },
  }
})

import { CommentsAndHistory } from "./fixtures/task-feed"
import { PropsRail } from "../task-page/props-rail"
import { MEMBER_EMPLOYEE_EMOJI } from "../attribution"
import { VisibleToCreatorHint } from "../visibility-hint"

const MIA = { id: "mia1", displayName: "Mia Member", initials: "MM" }
const BOB = { id: "bob1", displayName: "Bob Other", initials: "BO" }
const LABEL = "Pat (for Mia Member, a board member)"
/** What a member's own text could be made of: it is drawn as text and nothing else. */
const MARKUP = "<b>Pat</b> (for Mia Member, a board member)"
const SESSION = "6a1f4c9e-0b3d-4e57-8a21-7c5d9e3b1f40"

const AS: Record<string, unknown> = {
  owner: { principal: null, authState: { accountsEnabled: true, hasAccounts: true } },
  mia: { principal: { kind: "member", user: { id: "mia1", email: "mia@example.test", displayName: "Mia Member" }, boards: [{ department: "platform", role: "collaborator" }] }, authState: { accountsEnabled: true, hasAccounts: true } },
  "another member": { principal: { kind: "member", user: { id: "bob1", email: "bob@example.test", displayName: "Bob Other" }, boards: [{ department: "platform", role: "collaborator" }] }, authState: { accountsEnabled: true, hasAccounts: true } },
}

function fullItem(over: Partial<WorkItemFullWire> = {}): WorkItemFullWire {
  return {
    id: "TSK-12", version: 1, title: "Item", body: null, status: "backlog", department: "platform",
    assignee: null, priority: 2, rank: null, source: "connector", sourceRef: null, rounds: 0, budgetUsd: null,
    createdBy: "user:mia1", parentId: null, rootId: "TSK-12", depth: 0, dueAt: null,
    createdAt: "2026-07-20T08:00:00.000Z", updatedAt: "2026-07-20T08:00:00.000Z", closedAt: null, ...over,
  } as WorkItemFullWire
}

function detailOf(over: Partial<WorkItemDetailWire> & { item?: Partial<WorkItemFullWire> } = {}): WorkItemDetailWire {
  const { item, ...rest } = over
  return { workItem: fullItem(item), spendUsd: 0, events: [], comments: { comments: [], total: 0 }, ...rest } as unknown as WorkItemDetailWire
}

function wrap(node: React.ReactNode) {
  return render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter>{node}</MemoryRouter></QueryClientProvider>)
}

const renderActivity = (detail: WorkItemDetailWire) =>
  wrap(<CommentsAndHistory detail={detail} byName={new Map()} mobile={false} announce={vi.fn()} />)

const AT = (minute: number) => `2026-07-20T09:${String(minute).padStart(2, "0")}:00.000Z`
/** The employee's comment: stored as its member's, with the words and, to an owner, the session behind it. */
const patsComment = (id: string, minute: number, extra = {}) => comment(id, "Done, over to you", AT(minute), { authorKind: "member", author: "user:mia1", authorLabel: LABEL, sessionId: SESSION, ...extra })
const miasComment = (id: string, minute: number, extra = {}) => comment(id, "My own word", AT(minute), { authorKind: "member", author: "user:mia1", ...extra })

beforeEach(() => {
  directory.listPeople.mockReset().mockResolvedValue([MIA, BOB].map((person) => ({ ...person, email: `${person.id}@example.test`, instanceRole: "member", status: "active", boards: [] })))
  directory.getMemberPeople.mockReset().mockResolvedValue({ people: [MIA, BOB], employees: [] })
})

describe.each(Object.keys(AS))("as %s", (reader) => {
  beforeEach(() => { auth.value = AS[reader] })

  describe("a comment", () => {
    it("is headed by the words for the employee, in full, and its role is Employee, with no session beside it", async () => {
      renderActivity(detailOf({ comments: { comments: [patsComment("wic_p", 1)], total: 1 } }))
      const header = screen.getByTestId("comment-header-wic_p")
      expect(header.textContent).toContain(LABEL)
      // Once the words are taken out, what is left is the role and the time: no "Member", and nothing of a session.
      expect(header.textContent!.replace(LABEL, "")).toMatch(/^Employee\d/)
      // No link or chip of a session, whoever reads (an owner is sent the session id, and it is a member's private chat).
      expect(header.querySelector("a, button")).toBeNull()
      const entry = screen.getByTestId("activity-comment-wic_p")
      expect(entry.querySelector('[data-testid="human-avatar"], [data-testid="human-avatar-pending"]')).toBeNull()
      expect(entry.textContent).toContain(MEMBER_EMPLOYEE_EMOJI)
      await waitFor(() => expect(directory.listPeople.mock.calls.length + directory.getMemberPeople.mock.calls.length).toBeGreaterThanOrEqual(0))
    })

    it("is drawn as the member's own where it has no label: their name, the role Member, and their badge", async () => {
      renderActivity(detailOf({ comments: { comments: [miasComment("wic_m", 1)], total: 1 } }))
      await waitFor(() => expect(screen.getByTestId("comment-header-wic_m").textContent).toContain("Mia Member"))
      expect(screen.getByTestId("comment-header-wic_m").textContent).toContain("Member")
      expect(screen.getByTestId("comment-header-wic_m").textContent).not.toContain("Employee")
      expect(screen.getByTestId("activity-comment-wic_m").querySelector('[data-testid="human-avatar"]')).toBeTruthy()
    })

    it("says who edited it when that was not its writer, and keeps the employee as the author", async () => {
      renderActivity(detailOf({ comments: { comments: [
        patsComment("wic_e1", 1, { editedAt: AT(5), editedBy: "user:mia1" }),
        patsComment("wic_e2", 2, { editedAt: AT(6), editedBy: "operator" }),
        patsComment("wic_e3", 3, { editedAt: AT(7) }),
      ], total: 3 } }))
      expect(screen.getByTestId("comment-header-wic_e1").textContent).toContain(LABEL)
      await waitFor(() => expect(screen.getByTestId("comment-edited-wic_e1").textContent).toBe("(edited by Mia Member)"))
      expect(screen.getByTestId("comment-edited-wic_e2").textContent).toBe(reader === "owner" ? "(edited by You)" : "(edited by Operator)")
      expect(screen.getByTestId("comment-edited-wic_e3").textContent).toBe("(edited)")
    })

    it("shows a member's markup as the text it is, wrapped and never cut off before \"(for\"", () => {
      renderActivity(detailOf({ comments: { comments: [patsComment("wic_p", 1, { authorLabel: MARKUP })], total: 1 } }))
      const words = screen.getByTestId("comment-header-wic_p").querySelector('[data-testid="employee-for-member"]')!
      expect(words.textContent).toBe(MARKUP)
      expect(words.children).toHaveLength(0)
      expect(screen.getByTestId("comment-header-wic_p").querySelector("b")).toBeNull()
      // Neither the words nor what holds them is made to truncate: a long name wraps.
      for (let node: Element | null = words; node && node.tagName !== "HEADER"; node = node.parentElement) expect(node.className).not.toMatch(/\btruncate\b|text-ellipsis|overflow-hidden/)
      expect(words.className).toMatch(/break-words|overflow-wrap/)
    })
  })

  describe("a thread", () => {
    const thread = () => detailOf({
      comments: { comments: [miasComment("wic_root", 1), patsComment("wic_r1", 2, { parentCommentId: "wic_root" }), miasComment("wic_r2", 3, { parentCommentId: "wic_root" })], total: 3 },
    })

    it("counts the member and their employee as two names, in the faces and in who spoke last", async () => {
      renderActivity(thread())
      const summary = screen.getByTestId("comment-replies-summary-wic_root")
      await waitFor(() => expect(summary.textContent).toContain("2 replies · last by Mia Member"))
      const toggle = screen.getByTestId("comment-replies-toggle-wic_root")
      // Two faces: Mia's badge and the employee's emoji, not three, and not one.
      expect(toggle.querySelectorAll('[data-testid="human-avatar"], [data-testid="human-avatar-pending"]')).toHaveLength(1)
      expect(toggle.querySelector("[aria-hidden]")?.children).toHaveLength(2)
    })

    it("says the employee was the last to reply, in its words", () => {
      renderActivity(detailOf({ comments: { comments: [miasComment("wic_root", 1), patsComment("wic_r1", 3, { parentCommentId: "wic_root" })], total: 2 } }))
      expect(screen.getByTestId("comment-replies-summary-wic_root").textContent).toContain(`last by ${LABEL}`)
    })
  })

  describe("the Activity tab", () => {
    it("words a comment line, a move, a field change and the Todo's creation with the employee's words", () => {
      renderActivity(detailOf({
        item: { createdByLabel: LABEL },
        events: [
          event("wie_c", "created", "2026-07-20T08:00:00.000Z", { actor: "connector", actorLabel: LABEL }),
          event("wie_m", "status_change", "2026-07-20T08:30:00.000Z", { actor: "user:mia1", actorLabel: LABEL, fromStatus: "backlog", toStatus: "executing" }),
          event("wie_f", "metadata_edited", "2026-07-20T08:45:00.000Z", { actor: "user:mia1", actorLabel: LABEL, detail: { updatedFields: ["title"] } }),
        ],
        // Between the audit lines, so none of them fold together.
        comments: { comments: [patsComment("wic_p", 5, { createdAt: "2026-07-20T08:15:00.000Z" }), miasComment("wic_q", 5, { createdAt: "2026-07-20T08:40:00.000Z" })], total: 2 },
      }))
      for (const id of ["wie_c", "wie_m", "wie_f"]) expect(screen.getByTestId(`whisper-${id}`).textContent, id).toContain(LABEL)
      expect(screen.getByTestId("whisper-wie_c").textContent).toContain("created this Todo")
      expect(screen.getByTestId("feed-comment-wic_p").textContent).toContain(`${LABEL} commented`)
      // None of them is the member's name alone.
      expect(screen.getByTestId("whisper-wie_m").textContent).not.toMatch(/^Mia Member/)
    })

    it("names the member and their employee as two in a group of comments", async () => {
      renderActivity(detailOf({ comments: { comments: [miasComment("wic_1", 1), patsComment("wic_2", 2), miasComment("wic_3", 3), patsComment("wic_4", 4)], total: 4 } }))
      const group = screen.getAllByTestId(/^feed-group-/).find((one) => /4 comments/.test(one.textContent ?? ""))!
      // Each once, whoever wrote more of them: the member, then their employee, and not "Mia Member, Mia Member".
      await waitFor(() => expect(group.textContent).toContain(`Mia Member, ${LABEL}`))
      expect(group.textContent!.split(LABEL)).toHaveLength(2)
      expect(group.querySelectorAll('[data-testid="employee-for-member"]')).toHaveLength(1)
    })

    it("words the reason an older move into Blocked carries as the employee's, in its words", () => {
      renderActivity(detailOf({ events: [event("wie_b", "status_change", "2026-07-20T08:30:00.000Z", { actor: "user:mia1", actorLabel: LABEL, fromStatus: "executing", toStatus: "blocked", detail: { note: "Waiting on the supplier" } })] }))
      const note = screen.getByTestId("activity-blocked-note-wie_b")
      expect(note.textContent).toContain(LABEL)
      expect(note.querySelector('[data-testid="human-avatar"], [data-testid="human-avatar-pending"]')).toBeNull()
    })

    it("keeps the member's own line as theirs, with no employee beside it", async () => {
      renderActivity(detailOf({ events: [event("wie_o", "metadata_edited", "2026-07-20T08:45:00.000Z", { actor: "user:mia1", detail: { updatedFields: ["title"] } })] }))
      await waitFor(() => expect(screen.getByTestId("whisper-wie_o").textContent).toContain("Mia Member"))
      expect(screen.getByTestId("whisper-wie_o").textContent).not.toContain("Pat")
    })
  })

  describe("the rail", () => {
    const rail = (detail: WorkItemDetailWire) => wrap(<PropsRail detail={detail} byName={new Map()} departments={[]} />)

    it("names the employee as the creator, and as the one who touched it last, in its words", () => {
      rail(detailOf({
        item: { createdByLabel: LABEL },
        events: [event("wie_1", "metadata_edited", "2026-07-20T09:00:00.000Z", { actor: "user:mia1", actorLabel: LABEL })],
      }))
      expect(screen.getByTestId("rail-created-by-creator").textContent).toContain(LABEL)
      expect(screen.getByTestId("last-touched-by").textContent).toBe(`last touched by ${LABEL}`)
      expect(screen.getByTestId("rail-created-by-creator").querySelector('[data-testid="human-avatar"]')).toBeNull()
    })

    it("names the member where it was the member's own hand", async () => {
      rail(detailOf({ events: [event("wie_1", "metadata_edited", "2026-07-20T09:00:00.000Z", { actor: "user:mia1" })] }))
      await waitFor(() => expect(screen.getByTestId("rail-created-by-creator").textContent).toContain("Mia Member"))
      expect(screen.getByTestId("last-touched-by").textContent).toBe("last touched by Mia Member")
    })
  })

  it("has nothing axe finds, labelled and not", async () => {
    const { container } = renderActivity(detailOf({
      item: { createdByLabel: LABEL },
      events: [event("wie_m", "status_change", "2026-07-20T08:30:00.000Z", { actor: "user:mia1", actorLabel: LABEL, fromStatus: "backlog", toStatus: "executing" })],
      comments: { comments: [miasComment("wic_root", 1), patsComment("wic_r1", 2, { parentCommentId: "wic_root" })], total: 2 },
    }))
    const found = await axe.run(container, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } })
    expect(found.violations.map((violation) => `${violation.id}: ${violation.nodes.map((node) => node.html).join(" | ")}`)).toEqual([])
  })
})

describe("the line for the operator on an open Todo a member created", () => {
  beforeEach(() => { auth.value = AS.owner })

  it("says whose employee made it when it did, and who made it when the member did", async () => {
    const view = wrap(<VisibleToCreatorHint reader={{ identity: "user:mia1", byEmployee: true }} testId="hint" />)
    await waitFor(() => expect(screen.getByTestId("hint").textContent).toBe("Visible to Mia Member, whose employee created it"))
    view.unmount()
    wrap(<VisibleToCreatorHint reader={{ identity: "user:mia1", byEmployee: false }} testId="hint" />)
    await waitFor(() => expect(screen.getByTestId("hint").textContent).toBe("Visible to Mia Member, who created it"))
  })
})
