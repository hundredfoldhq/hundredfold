import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query"
import { act, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { requestTodoPreview } from "@/lib/todo-preview"
import MemberRoot from "../member-root"

/* A member who loses a board keeps their pages open. The gateway tells their socket only that what they hold changed,
 * and every later read of that board is refused, so whatever the page already holds has to be dropped. */

const gateway = vi.hoisted(() => ({
  listeners: new Set<(frame: unknown) => void>(),
  connectionSeq: 1,
  subscribe: (fn: (frame: unknown) => void) => {
    gateway.listeners.add(fn)
    return () => { gateway.listeners.delete(fn) }
  },
}))
vi.mock("@/hooks/use-gateway", () => ({
  GatewayProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useGateway: () => ({ subscribe: gateway.subscribe, connectionSeq: gateway.connectionSeq }),
}))
vi.mock("@/routes/settings-provider", () => ({
  SettingsProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DocumentTitle: () => null,
}))
vi.mock("@/routes/client-providers", () => ({
  QueryInvalidationBridge: () => null,
  PhoneNoticesBridge: () => null,
  TodoMentionPrefixes: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))
vi.mock("@/components/ui/notices", () => ({ Notices: () => null }))
const principal = { kind: "member", user: { id: "me", email: "me@example.test", displayName: "Mia" }, boards: [{ department: "platform", role: "viewer" }] }
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => ({ principal }) }))

const listMemberBoards = vi.fn()
vi.mock("@/lib/accounts-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/accounts-api")>()
  return { ...actual, accountsApi: { ...actual.accountsApi, listMemberBoards: () => listMemberBoards() } }
})
const getWorkItems = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, getWorkItems: (...a: unknown[]) => getWorkItems(...a) } }
})

// What a page holds of the board: an ordinary read, which the gateway refuses once the grant is gone.
const readBoard = vi.fn()
vi.mock("../member-routes", () => ({
  MemberRoutes: function Probe() {
    const { data } = useQuery({ queryKey: ["work-items", "platform"], queryFn: () => readBoard() })
    return <div data-testid="board">{(data as string | undefined) ?? ""}</div>
  },
}))

const board = (role = "viewer") => ({ department: "platform", role, prefix: "PLT" })
const send = (payload: unknown) => act(() => { for (const fn of gateway.listeners) fn({ event: "company:changed", payload }) })
const shown = () => screen.getByTestId("board").textContent

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const tree = () => <QueryClientProvider client={client}><MemoryRouter><MemberRoot /></MemoryRouter></QueryClientProvider>
  const view = render(tree())
  return { client, reconnect: () => { gateway.connectionSeq += 1; view.rerender(tree()) } }
}

beforeEach(() => {
  gateway.connectionSeq = 1
  listMemberBoards.mockReset().mockResolvedValue([board()])
  readBoard.mockReset().mockResolvedValue("Secret plan")
  getWorkItems.mockReset().mockResolvedValue({ workItems: [{ workItem: { id: "PLT-1", title: "Secret plan" } }] })
})

describe("a member's open pages when their access changes", () => {
  it("drops what was read of a board they were taken off", async () => {
    const { client } = mount()
    await waitFor(() => expect(shown()).toBe("Secret plan"))
    client.setQueryData(["work-item", "PLT-1"], "Secret plan")
    await requestTodoPreview("PLT-1")
    listMemberBoards.mockResolvedValue([])
    readBoard.mockRejectedValue(new Error("404"))

    send({ entity: "access" })

    await waitFor(() => expect(shown()).toBe(""))
    // A page not open just now holds nothing either, and a mention preview asks again.
    expect(client.getQueryData(["work-item", "PLT-1"])).toBeUndefined()
    getWorkItems.mockResolvedValue({ workItems: [] })
    await expect(requestTodoPreview("PLT-1")).resolves.toBeNull()
  })

  it("reads again, keeping what is shown, when only a role changed", async () => {
    mount()
    await waitFor(() => expect(shown()).toBe("Secret plan"))
    listMemberBoards.mockResolvedValue([board("collaborator")])
    readBoard.mockResolvedValue("Secret plan, edited")

    send({ entity: "access" })

    await waitFor(() => expect(shown()).toBe("Secret plan, edited"))
  })

  it("leaves other company changes to the cache bridge", async () => {
    mount()
    await waitFor(() => expect(shown()).toBe("Secret plan"))
    send({ entity: "calendar", owner: "user:me", kind: "block" })
    expect(readBoard).toHaveBeenCalledTimes(1)
  })

  it("finds a board lost while the socket was down", async () => {
    const { reconnect } = mount()
    await waitFor(() => expect(shown()).toBe("Secret plan"))
    listMemberBoards.mockResolvedValue([])
    readBoard.mockRejectedValue(new Error("404"))

    act(() => reconnect())

    await waitFor(() => expect(shown()).toBe(""))
  })
})
