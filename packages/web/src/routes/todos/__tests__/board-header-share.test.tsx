import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { describe, expect, it, vi } from "vitest"
import type { DepartmentSummaryWire } from "@/lib/api"
import type { DepartmentRowWire } from "@/lib/department-api"
import type { BoardId } from "../board/board-route"

let role: "owner" | "viewer" = "owner"
let auth: { authState: { accountsEnabled?: boolean }; principal: { kind: string } | null } | null = null
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => auth }))
vi.mock("@/components/people/share-board-button", () => ({
  ShareBoardButton: ({ department, mode, onLeft, people, employees, personal }: { department: string; mode: string; onLeft?: () => void; people: boolean; employees: boolean; personal: boolean }) =>
    <button data-testid="board-share" onClick={onLeft} data-shows={[people && "people", employees && "employees", personal && "personal"].filter(Boolean).join(" ")}>{department}:{mode}</button>,
}))
vi.mock("@/hooks/use-principal", async (importActual) => {
  const actual = await importActual<typeof import("@/hooks/use-principal")>()
  return {
    ...actual,
    useMember: () => (auth?.principal?.kind === "member" ? { user: { id: "usr_me", email: "me@example.test", displayName: "Me" }, boards: [{ department: "design", role: "owner" }] } : null),
    useBoardAbilities: () => (auth?.principal?.kind === "member" ? actual.abilitiesFor(role) : null),
  }
})

import { BoardHeader } from "../board/board-header"

const departments: DepartmentSummaryWire[] = [{ slug: "design", prefix: "DES", createdAt: "2026-01-01", todoCount: 2 }]

function renderHeader(board: BoardId, rows: DepartmentSummaryWire[] = departments) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <BoardHeader
          board={board}
          title="Board"
          departments={rows}
          deptPrefix="DES"
          isAttention={board.kind === "attention"}
          attentionCount={0}
          openCount={1}
          blockedTotal={0}
          filters={{ status: "open" }}
        />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe("Share on the board header", () => {
  it("shows Share on a department board when accounts are enabled", () => {
    auth = { authState: { accountsEnabled: true }, principal: { kind: "operator" } }
    renderHeader({ kind: "department", slug: "design" })
    expect(screen.getByTestId("board-share").textContent).toBe("design:operator")
  })

  it("leaves it off when accounts are not enabled, or the gateway does not say", () => {
    for (const authState of [{ accountsEnabled: false }, {}]) {
      auth = { authState, principal: null }
      const { unmount } = renderHeader({ kind: "department", slug: "design" })
      expect(screen.queryByTestId("board-share")).toBeNull()
      unmount()
    }
  })

  it("leaves it off outside a provider", () => {
    auth = null
    renderHeader({ kind: "department", slug: "design" })
    expect(screen.queryByTestId("board-share")).toBeNull()
  })

  it("leaves it off boards that are not a department", () => {
    auth = { authState: { accountsEnabled: true }, principal: { kind: "operator" } }
    for (const board of [{ kind: "everything" }, { kind: "attention" }] as BoardId[]) {
      const { unmount } = renderHeader(board)
      expect(screen.queryByTestId("board-share")).toBeNull()
      unmount()
    }
  })
})

describe("Share for a board owner in the member shell", () => {
  it("leaves the board's page for the member's home when they take themselves off it", () => {
    auth = { authState: { accountsEnabled: true }, principal: { kind: "member" } }
    const header = (
      <BoardHeader
        board={{ kind: "department", slug: "design" }}
        title="Board"
        departments={departments}
        deptPrefix="DES"
        isAttention={false}
        attentionCount={0}
        openCount={1}
        blockedTotal={0}
        filters={{ status: "open" }}
      />
    )
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MemoryRouter initialEntries={["/todos/design"]}>
          <Routes>
            <Route path="/" element={<p data-testid="member-home">home</p>} />
            <Route path="/todos/:board" element={header} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    expect(screen.getByTestId("board-share").textContent).toBe("design:member")
    fireEvent.click(screen.getByTestId("board-share"))
    expect(screen.getByTestId("member-home")).toBeTruthy()
  })
})

describe("a private board on the header", () => {
  const design = (more: Partial<DepartmentRowWire>): DepartmentRowWire[] => [{ ...departments[0]!, ...more }]
  const open = (kind: "operator" | "member", more: Partial<DepartmentRowWire>) => {
    auth = { authState: { accountsEnabled: true }, principal: { kind } }
    return renderHeader({ kind: "department", slug: "design" }, design(more))
  }

  it("offers the operator no Share on a private board that is someone else's", () => {
    const theirs = open("operator", { private: true })
    expect(screen.queryByTestId("board-share")).toBeNull()
    theirs.unmount()
    open("operator", { private: true, owned: true })
    expect(screen.getByTestId("board-share")).toBeTruthy()
  })

  it("offers archiving to the operator on a private board only where it is theirs", () => {
    // The menu says what it holds: the department's actions, or the board's link alone.
    const menu = (more: Partial<DepartmentRowWire>) => {
      const { unmount } = open("operator", more)
      const label = screen.getByTestId("department-board-menu").getAttribute("aria-label")
      unmount()
      return label
    }
    expect([menu({}), menu({ private: true, owned: true }), menu({ private: true })]).toEqual(["Department actions", "Department actions", "Board actions"])
  })

  it("shows whoever owns it its agents, and a personal board those alone", () => {
    const shows = (kind: "operator" | "member", more: Partial<DepartmentRowWire>) => {
      const { unmount } = open(kind, more)
      const said = screen.queryByTestId("board-share")?.dataset.shows
      unmount()
      return said
    }
    for (const kind of ["operator", "member"] as const) {
      expect(shows(kind, { private: true, owned: true })).toBe("people employees")
      expect(shows(kind, { private: true, owned: true, personal: true })).toBe("employees personal")
      // Not private: employees are granted on no such board.
      expect(shows(kind, {})).toBe("people")
    }
    expect(shows("operator", { private: true })).toBeUndefined()
  })

  it("drops the agents with the role, before the board list says the board is no longer theirs", () => {
    role = "viewer"
    try {
      open("member", { private: true, owned: true })
      expect(screen.queryByTestId("board-share")).toBeNull()
    } finally {
      role = "owner"
    }
  })

  it("shows the operator its agents where there are no accounts to invite", () => {
    auth = { authState: {}, principal: null }
    renderHeader({ kind: "department", slug: "design" }, design({ private: true, owned: true }))
    expect(screen.getByTestId("board-share").dataset.shows).toBe("employees")
  })

  it("offers a board's owner the Private switch only on a board they created", () => {
    const shared = open("member", {})
    expect(screen.queryByRole("switch", { name: "Private board" })).toBeNull()
    shared.unmount()
    open("member", { created: true })
    expect(screen.getByRole("switch", { name: "Private board" })).toBeTruthy()
  })
})
