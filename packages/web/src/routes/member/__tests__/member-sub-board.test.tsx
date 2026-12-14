import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen } from "@testing-library/react"
import { MemoryRouter, useLocation } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/routes/auth-provider", () => ({
  useAuthOptional: () => ({ principal: { kind: "member", user: { id: "me", email: "me@example.test", displayName: "Mia" }, boards: [] }, authState: { accountsEnabled: true } }),
  useAuth: () => ({ principal: { kind: "member", user: { id: "me", email: "me@example.test", displayName: "Mia" }, boards: [] }, logout: vi.fn() }),
}))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
vi.mock("@/routes/todos/board/sub-board-tab-view", () => ({ default: ({ todoId, page }: { todoId: string; page?: boolean }) => <div data-testid="sub-board-probe" data-page={String(page === true)}>{todoId}</div> }))
vi.mock("@/routes/todos/board/board-page", () => ({ default: () => <div /> }))
vi.mock("@/routes/todos/task-page/task-page", () => ({ default: () => <div data-testid="todo-probe" /> }))
vi.mock("@/lib/accounts-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/accounts-api")>()
  return { ...actual, accountsApi: { ...actual.accountsApi, listMemberBoards: vi.fn().mockResolvedValue([]) } }
})

import "@/test/preload-dialogs"
import { MemberRoutes } from "../member-routes"

function Where() {
  const { pathname } = useLocation()
  return <span data-testid="where">{pathname}</span>
}

function renderAt(path: string) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}><MemberRoutes /><Where /></MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => vi.clearAllMocks())

describe("a Todo's sub-board in the member app", () => {
  it("is a full page that draws the sub-board tab view for that Todo", async () => {
    renderAt("/todos/PLT-7/board")
    expect((await screen.findByTestId("sub-board-probe")).textContent).toBe("PLT-7")
  })

  it("draws the view as a page of its own, not a layout tab", async () => {
    renderAt("/todos/PLA-7/board")
    expect((await screen.findByTestId("sub-board-probe")).getAttribute("data-page")).toBe("true")
  })

  it("has a back link to the Todo", async () => {
    renderAt("/todos/PLT-7/board")
    const back = await screen.findByTestId("member-sub-board-back")
    expect(back.getAttribute("href")).toBe("/todos/PLT-7")
  })

  it("sends an address that is not a Todo id back to the member's boards", async () => {
    renderAt("/todos/nope/board")
    await screen.findByTestId("where")
    expect(screen.queryByTestId("sub-board-probe")).toBeNull()
  })
})
