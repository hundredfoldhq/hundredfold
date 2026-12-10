import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { NeedsYouView } from "../needs-you-view"
import type { WorkItemCompactWire } from "@/lib/api"

/* A blocker comment tags the person it waits on. On Needs-you its text is the rail quote, which reads those tags as
 * names the way the thread's chips do, so nobody's desk shows a raw user id. */

const auth = vi.hoisted(() => ({ value: null as unknown }))
const accounts = vi.hoisted(() => ({ listPeople: vi.fn(), getMemberPeople: vi.fn() }))
const getWorkItems = vi.hoisted(() => vi.fn())
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => auth.value }))
vi.mock("@/lib/accounts-api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/accounts-api")>()), accountsApi: accounts }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      ...actual.api,
      getWorkItems: (...a: unknown[]) => getWorkItems(...a),
      getWorkItemTrees: () => Promise.resolve({ trees: {} }),
      getWorkItem: () => Promise.reject(Object.assign(new Error("nf"), { status: 404 })),
      getWorkItemTree: () => Promise.reject(Object.assign(new Error("nf"), { status: 404 })),
    },
  }
})

const MEMBER_ID = "usr_0123456789ab"
const owner = { id: "own1", displayName: "Olive Owner", initials: "OO", email: "o@example.test", status: "active", instanceRole: "owner", boards: [] }
const ada = { id: MEMBER_ID, displayName: "Ada Lovelace", initials: "AL", email: "a@example.test", status: "active", instanceRole: "member", boards: [{ department: "platform", role: "collaborator" }] }

const blocked: WorkItemCompactWire = {
  id: "wi_blocked", title: "Ship the exporter", status: "blocked", department: "platform", assignee: null,
  source: "cron", sourceRef: "cron:job:2026", updatedAt: "2026-07-05T11:00:00.000Z",
}

function reasonIs(text: string) {
  getWorkItems.mockImplementation((ids: string[]) => Promise.resolve({
    workItems: ids.map((id) => ({
      workItem: { id, version: 3, rounds: 0, source: "cron" },
      events: [{ id: "e1", workItemId: id, kind: "status_change", fromStatus: "executing", toStatus: "blocked", actor: "mason", detail: { blockerCommentId: "wic_aaaaaaaaaaaa" }, createdAt: "2026-07-04T09:00:00.000Z" }],
      blockReason: { text, source: "comment", commentId: "wic_aaaaaaaaaaaa", actor: "mason", at: "2026-07-04T08:59:00.000Z" },
    })),
  }))
}

function renderView() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <NeedsYouView items={[blocked]} byName={new Map()} onOpen={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  accounts.listPeople.mockResolvedValue([owner, ada])
  accounts.getMemberPeople.mockResolvedValue({ people: [{ id: MEMBER_ID, displayName: "Ada Lovelace", initials: "AL" }], employees: [] })
})

describe("Needs-you rail quote reads person tags as names", () => {
  it("names the member and reads @operator as You to the owner", async () => {
    auth.value = { principal: { kind: "operator", user: { id: "own1", displayName: "Olive Owner" } }, authState: { accountsEnabled: true, hasAccounts: true } }
    reasonIs(`Need sign-off on the schema, @${MEMBER_ID}; @operator FYI.`)
    renderView()
    await waitFor(() => expect(screen.getByText("Need sign-off on the schema, @Ada Lovelace; @You FYI.")).toBeTruthy())
    expect(document.body.textContent).not.toContain(MEMBER_ID)
  })

  it("names the member from the member's own people list, and reads @operator as Operator", async () => {
    auth.value = { principal: { kind: "member", user: { id: "x", email: "x@example.test", displayName: "X" }, boards: [{ department: "platform", role: "collaborator" }] }, authState: { accountsEnabled: true, hasAccounts: true } }
    reasonIs(`Waiting on @${MEMBER_ID.toUpperCase()} and @operator.`)
    renderView()
    await waitFor(() => expect(screen.getByText("Waiting on @Ada Lovelace and @Operator.")).toBeTruthy())
    expect(accounts.listPeople).not.toHaveBeenCalled()
  })

  it("asks the directory nothing for a reason with no person tag", async () => {
    auth.value = { principal: { kind: "operator", user: { id: "own1", displayName: "Olive Owner" } }, authState: { accountsEnabled: true, hasAccounts: true } }
    reasonIs("Need the sandbox keys from ops")
    renderView()
    await waitFor(() => expect(screen.getByText("Need the sandbox keys from ops")).toBeTruthy())
    expect(accounts.listPeople).not.toHaveBeenCalled()
  })
})
