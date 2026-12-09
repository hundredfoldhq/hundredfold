import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, renderHook, screen, waitFor } from "@testing-library/react"
import type { ReactNode } from "react"
import { useHumanMentions } from "@/hooks/use-human-mentions"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { Employee } from "@/lib/api"
import { CommentBody } from "../task-page/comment-body"

/* `@operator` and `@usr_<id>` in a comment body read as people, to the operator and to a board member alike. */

const auth = vi.hoisted(() => ({ value: null as unknown }))
const accounts = vi.hoisted(() => ({ listPeople: vi.fn(), getMemberPeople: vi.fn() }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => auth.value }))
vi.mock("@/lib/accounts-api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/accounts-api")>()), accountsApi: accounts }))

const MEMBER_ID = "usr_0123456789ab"
const build: Employee = { name: "build-lead", displayName: "Build Lead", department: "d", rank: "senior", engine: "claude", model: "m", persona: "" }
const owner = { id: "own1", displayName: "Olive Owner", initials: "OO", email: "o@example.test", status: "active", instanceRole: "owner", boards: [] }
const ada = { id: MEMBER_ID, displayName: "Ada Lovelace", initials: "AL", email: "a@example.test", status: "active", instanceRole: "member", boards: [{ department: "platform", role: "collaborator" }] }

function renderBody(body: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>
        <CommentBody body={body} byName={new Map([[build.name, build]])} isDark={false} expanded onToggle={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const BODY = `Blocked: @operator and @${MEMBER_ID} please decide, @build-lead FYI. Not \`@operator\`.`

beforeEach(() => {
  vi.clearAllMocks()
  accounts.listPeople.mockResolvedValue([owner, ada])
  accounts.getMemberPeople.mockResolvedValue({ people: [{ id: MEMBER_ID, displayName: "Ada Lovelace", initials: "AL" }], employees: [] })
})

describe("person chips by viewer", () => {
  it("reads @operator as You to the owner, and names a member from the People list", async () => {
    auth.value = { principal: { kind: "operator", user: { id: "own1", displayName: "Olive Owner" } }, authState: { accountsEnabled: true, hasAccounts: true } }
    renderBody(BODY)
    await waitFor(() => expect(screen.getAllByTestId("person-mention").map((c) => c.textContent)).toEqual(["You", "Ada Lovelace"]))
    expect(screen.getByTestId("employee-mention").textContent).toBe("Build Lead")
  })

  it("reads @operator as the shared desk to an operator view that is none of several owners", async () => {
    auth.value = { principal: { kind: "operator" }, authState: { accountsEnabled: true, hasAccounts: true } }
    accounts.listPeople.mockResolvedValue([owner, { ...owner, id: "own2", displayName: "Omar Owner" }, ada])
    renderBody("Waiting on @operator")
    await waitFor(() => expect(screen.getByTestId("person-mention").textContent).toBe("Operator (shared)"))
  })

  it("reads @operator as You with no accounts, asking for nothing", () => {
    auth.value = { principal: { kind: "operator" }, authState: { accountsEnabled: false, hasAccounts: false } }
    renderBody(`@operator and @${MEMBER_ID}`)
    expect(screen.getAllByTestId("person-mention").map((c) => c.textContent)).toEqual(["You"])
    expect(accounts.listPeople).not.toHaveBeenCalled()
  })

  it("reads @operator as Operator to a member, and names a member from the member's people", async () => {
    auth.value = { principal: { kind: "member", user: { id: "x", email: "x@example.test", displayName: "X" }, boards: [{ department: "platform", role: "collaborator" }] }, authState: { accountsEnabled: true, hasAccounts: true } }
    renderBody(BODY)
    await waitFor(() => expect(screen.getAllByTestId("person-mention").map((c) => c.textContent)).toEqual(["Operator", "Ada Lovelace"]))
    expect(accounts.listPeople).not.toHaveBeenCalled()
  })

  it("leaves an unknown id as text", async () => {
    auth.value = { principal: { kind: "operator", user: { id: "own1", displayName: "Olive Owner" } }, authState: { accountsEnabled: true, hasAccounts: true } }
    renderBody("@usr_ffffffffffff")
    await waitFor(() => expect(accounts.listPeople).toHaveBeenCalled())
    expect(screen.queryByTestId("person-mention")).toBeNull()
  })

  it("asks the directory nothing for a comment with no person tag", async () => {
    auth.value = { principal: { kind: "operator", user: { id: "own1", displayName: "Olive Owner" } }, authState: { accountsEnabled: true, hasAccounts: true } }
    renderBody("@build-lead nothing to decide here")
    expect(screen.getByTestId("employee-mention").textContent).toBe("Build Lead")
    expect(accounts.listPeople).not.toHaveBeenCalled()
  })
  it("hands the markdown the same mentions across re-renders when no directory is asked", () => {
    auth.value = { principal: { kind: "operator" }, authState: { accountsEnabled: false, hasAccounts: false } }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
    const { result, rerender } = renderHook(() => useHumanMentions(), { wrapper })
    const first = result.current
    rerender()
    expect(result.current).toBe(first)
  })
})
