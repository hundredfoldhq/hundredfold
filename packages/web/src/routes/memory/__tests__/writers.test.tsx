import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"

const api = vi.hoisted(() => ({ list: vi.fn(), stores: vi.fn(), status: vi.fn() }))
vi.mock("@/lib/memory-api", () => ({ memoryApi: api }))
const accounts = vi.hoisted(() => ({ listPeople: vi.fn() }))
vi.mock("@/lib/accounts-api", async (original) => ({ ...(await original<object>()), accountsApi: accounts }))
const operatorAccount = vi.hoisted(() => vi.fn())
vi.mock("@/lib/calendar-api", async (original) => ({ ...(await original<object>()), getOperatorAccount: operatorAccount }))
const signedIn = { kind: "operator", user: { id: "olive", displayName: "Olive Owner" } }
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => ({ principal: signedIn, authState: { hasAccounts: true } }) }))
vi.mock("@/hooks/use-employees", () => ({ useOrg: () => ({ data: { employees: [] } }) }))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
vi.mock("@/hooks/use-projects", () => ({ useProjectList: () => [] }))
vi.mock("@/routes/todos/board/phone-board", async (original) => ({ ...(await original<object>()), useIsBoardMobile: () => false }))

import MemoryPage from "../page"

const person = (id: string, displayName: string, instanceRole = "member") => ({ id, displayName, initials: "", instanceRole, status: "active", boards: [] })
const owners = [{ id: "olive", displayName: "Olive Owner" }, { id: "oscar", displayName: "Oscar Owner" }]
const account = (extra: object) => ({ accountId: null, confirmed: false, choices: owners, ...extra })

beforeEach(() => {
  vi.clearAllMocks()
  api.list.mockResolvedValue({ entries: [], nextCursor: null, total: 0, degraded: false })
  api.stores.mockResolvedValue([])
  api.status.mockResolvedValue({ enabled: true, backend: { type: "mem0", state: "ok", error: null }, pendingJobs: 0, oldestPendingAt: null })
  accounts.listPeople.mockResolvedValue([person("olive", "Olive Owner", "owner"), person("oscar", "Oscar Owner", "owner"), person("mia", "Mia Member")])
})

/** The Writer filter's choices, once the people are in. */
async function writers() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/memory"]}><MemoryPage /></MemoryRouter>
    </QueryClientProvider>,
  )
  fireEvent.click(await screen.findByRole("button", { name: /^Writer/ }))
  const list = await screen.findByRole("radiogroup", { name: "Writer" })
  await waitFor(() => expect(within(list).getByRole("radio", { name: "Mia Member" })).toBeTruthy())
  return within(list).getAllByRole("radio").map((radio) => radio.closest("label")!.textContent)
}

async function picked(name: string) {
  fireEvent.click(screen.getByRole("radio", { name }))
  await waitFor(() => expect(api.list.mock.calls.length).toBeGreaterThan(1))
  return (api.list.mock.calls.at(-1)![0] as URLSearchParams).get("writer")
}

describe("the writers offered to the operator", () => {
  it("offers the operator's account once, under the id its entries are stored with", async () => {
    operatorAccount.mockResolvedValue(account({ accountId: "olive", confirmed: true }))
    expect(await writers()).toEqual(["Anyone", "Mia Member", "Operator (Olive Owner)", "Oscar Owner"])
    expect(await picked("Operator (Olive Owner)")).toBe("@operator")
    expect(screen.getByRole("button", { name: /^Writer/ }).textContent).toBe("WriterOperator")
  })

  it("offers every owner as the one operator until an account is confirmed", async () => {
    operatorAccount.mockResolvedValue(account({}))
    expect(await writers()).toEqual(["Anyone", "Mia Member", "Operator"])
    expect(await picked("Operator")).toBe("@operator")
  })

  // With the calendar off there is no such read; it may also fail, or not have answered yet.
  const unanswered: [string, () => Promise<unknown>][] = [
    ["is not there, with the calendar off", () => Promise.reject(new ApiError(404, "The calendar is not enabled", "calendar_disabled"))],
    ["fails", () => Promise.reject(new TypeError("Failed to fetch"))],
    ["has not answered yet", () => new Promise(() => {})],
  ]
  describe.each(unanswered)("when the read of who is the operator %s", (_name, answer) => {
    it.each([1, 2])("offers Operator and no owner under their own id (%i owners)", async (count) => {
      operatorAccount.mockImplementation(answer)
      accounts.listPeople.mockResolvedValue([...owners.slice(0, count).map((each) => person(each.id, each.displayName, "owner")), person("mia", "Mia Member")])
      expect(await writers()).toEqual(["Anyone", "Mia Member", "Operator"])
      expect(await picked("Operator")).toBe("@operator")
    })
  })

  it("still offers an owner whose own entry is loaded, calendar or none", async () => {
    operatorAccount.mockRejectedValue(new ApiError(404, "The calendar is not enabled", "calendar_disabled"))
    const written = {
      id: "one", store: "company", storeName: "Company", private: false, text: "fact one", kind: "fact",
      writer: { kind: "person", id: "user:oscar", name: "Oscar Owner" }, sessionId: null, sessionTitle: null, todoId: null, project: null,
      deposited: false, createdAt: "2026-01-05T10:00:00.000Z", updatedAt: "2026-01-05T10:00:00.000Z", version: 1, strength: 0.9,
      recallCount: 0, lastUsedAt: null, pinned: false, archivedAt: null, archivedReason: null, movedFrom: null, indexed: true,
    }
    api.list.mockResolvedValue({ entries: [written], nextCursor: null, total: 1, degraded: false })
    expect(await writers()).toEqual(["Anyone", "Mia Member", "Operator", "Oscar Owner"])
  })

  it("offers another owner under their own id", async () => {
    operatorAccount.mockResolvedValue(account({ accountId: "olive", confirmed: true }))
    await writers()
    expect(await picked("Oscar Owner")).toBe("user:oscar")
  })
})
