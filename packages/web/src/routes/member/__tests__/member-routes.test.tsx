import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { BoardRole } from "@/lib/accounts-api"

type Principal = { kind: "member"; user: { id: string; email: string; displayName: string }; boards: { department: string; role: BoardRole }[] }
let principal: Principal
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => ({ principal, authState: { accountsEnabled: true, principal } }), useAuth: () => ({ principal, logout: vi.fn() }) }))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
// The board page is a probe; a test can put something on it (the Share dialog, wired as the board header wires it).
const boardSlot = vi.hoisted(() => ({ content: null as null | (() => React.ReactNode) }))
vi.mock("@/routes/todos/board/board-page", () => ({ default: () => <div data-testid="board-probe">{boardSlot.content?.()}</div> }))
vi.mock("@/routes/todos/task-page/task-page", () => ({ default: () => <div data-testid="todo-probe" /> }))
vi.mock("@/routes/memory/page", () => ({ default: () => <div data-testid="memory-probe" /> }))
vi.mock("@/routes/calendar/member-calendar-settings", () => ({ default: () => <div data-testid="calendar-settings-probe" /> }))
vi.mock("../employees/member-employees", () => ({ default: () => <div data-testid="employees-probe" /> }))
vi.mock("../employees/member-chat-page", () => ({ default: () => <div data-testid="employee-chat-probe" /> }))

const listMemberBoards = vi.fn()
const getMemberBoardRoster = vi.fn()
const memberRemoveBoardMember = vi.fn()
vi.mock("@/lib/accounts-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/accounts-api")>()
  return {
    ...actual,
    accountsApi: {
      ...actual.accountsApi,
      listMemberBoards: (...a: unknown[]) => listMemberBoards(...a),
      getMemberBoardRoster: (...a: unknown[]) => getMemberBoardRoster(...a),
      memberRemoveBoardMember: (...a: unknown[]) => memberRemoveBoardMember(...a),
    },
  }
})

// What the member's app is told about the instance. In production its own source answers this from a stub, with the
// calendar off, so a member does not reach the calendar yet (tasks.md T040a): "on" here only holds the route ready.
const calendarEnabled = vi.hoisted(() => ({ current: false }))
const memoryEnabled = vi.hoisted(() => ({ current: false }))
vi.mock("@/hooks/use-features", () => ({
  useFeatures: () => ({ data: { notesEnabled: false, calendarEnabled: calendarEnabled.current, memoryEnabled: memoryEnabled.current }, isPending: false }),
}))

const getDepartments = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, getDepartments: () => getDepartments(), listProjects: async () => ({ projects: [] }) } }
})

vi.mock("@/lib/calendar-api", async (importOriginal) => (await import("@/routes/calendar/__tests__/fixtures")).calendarApiStub(importOriginal))

import "@/test/preload-dialogs"
import { MemberRoutes } from "../member-routes"
import { BoardShareDialog } from "@/components/people/board-share-dialog"

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>
}

function renderAt(path: string) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}><MemberRoutes /><Where /></MemoryRouter>
    </QueryClientProvider>,
  )
}

const grant = (department: string, role: BoardRole = "viewer") => ({ department, role })

beforeEach(() => {
  getDepartments.mockReset()
  getDepartments.mockResolvedValue({ departments: [] })
  boardSlot.content = null
  calendarEnabled.current = false
  memoryEnabled.current = false
  principal = { kind: "member", user: { id: "me", email: "me@example.test", displayName: "Mia" }, boards: [grant("platform")] }
  listMemberBoards.mockResolvedValue([{ ...grant("platform"), prefix: "PLT" }, { ...grant("design"), prefix: "DES" }])
})

describe("the member app's routes", () => {
  // The calendar page is a chunk of its own, and the one page here that is not a probe. Fetched by the test that opens it, its
  // transform takes most of that test's wait on an idle host and all of it on a loaded one.
  beforeAll(async () => { await import("@/routes/calendar/calendar-page") }, 60_000)

  it("says nothing of a board with capitals until it knows how the board is spelled", async () => {
    principal = { kind: "member", user: { id: "me", email: "me@example.test", displayName: "Mia" }, boards: [grant("Eng")] }
    listMemberBoards.mockResolvedValue([grant("Eng")])
    let answer = () => {}
    getDepartments.mockReturnValue(new Promise((resolve) => { answer = () => resolve({ departments: [{ slug: "Eng" }] }) }))
    renderAt("/todos/b/Eng")
    expect(screen.queryByTestId("board-not-shared")).toBeNull()
    expect(screen.queryByTestId("board-probe")).toBeNull()
    await act(async () => answer())
    expect(await screen.findByTestId("board-probe")).toBeTruthy()
  })

  it("opens a board with capitals as the link spells it when the departments cannot be read", async () => {
    principal = { kind: "member", user: { id: "me", email: "me@example.test", displayName: "Mia" }, boards: [grant("Eng")] }
    listMemberBoards.mockResolvedValue([grant("Eng")])
    getDepartments.mockRejectedValue(new Error("unreachable"))
    renderAt("/todos/b/Eng")
    expect(await screen.findByTestId("board-probe")).toBeTruthy()
  })

  it("opens a project's board for a member who holds its department, and no other", async () => {
    const first = renderAt("/todos/b/platform:website")
    expect(await screen.findByTestId("board-probe")).toBeTruthy()
    first.unmount()
    renderAt("/todos/b/growth:launch")
    expect(await screen.findByTestId("board-not-shared")).toBeTruthy()
  })

  it("lands a member of one board straight on it", async () => {
    listMemberBoards.mockResolvedValue([{ ...grant("platform"), prefix: "PLT" }])
    renderAt("/")
    expect(await screen.findByTestId("board-probe")).toBeTruthy()
    expect(screen.getByTestId("where").textContent).toBe("/todos/b/platform")
  })

  it("lists the boards of a member of several", async () => {
    renderAt("/")
    expect(await screen.findByTestId("member-home")).toBeTruthy()
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(expect.arrayContaining(["/todos/b/platform", "/todos/b/design"]))
  })

  it("says so, plainly, to a member of none", async () => {
    listMemberBoards.mockResolvedValue([])
    renderAt("/")
    expect(await screen.findByTestId("member-no-boards")).toBeTruthy()
  })

  it("says at every address of Notes that they are off, where they are, and leaves nobody's address", async () => {
    for (const path of ["/notes", "/notes/people/abcdefghijklmnop"]) {
      const view = renderAt(path)
      expect((await screen.findByRole("status")).textContent).toBe("Notes are turned off.")
      expect(screen.getByTestId("where").textContent).toBe(path)
      view.unmount()
    }
  })

  it("has memory at /memory where it is on, and goes home from it where it is off", async () => {
    const off = renderAt("/memory")
    expect(await screen.findByTestId("member-home")).toBeTruthy()
    expect(screen.queryByTestId("memory-probe")).toBeNull()
    expect(screen.getByTestId("where").textContent).toBe("/")
    off.unmount()
    memoryEnabled.current = true
    renderAt("/memory")
    expect(await screen.findByTestId("memory-probe")).toBeTruthy()
    expect(screen.getByTestId("where").textContent).toBe("/memory")
  })

  it("has the calendar at /calendar where it is on", async () => {
    calendarEnabled.current = true
    renderAt("/calendar")
    expect(await screen.findByTestId("time-grid")).toBeTruthy()
    expect(screen.getByTestId("where").textContent).toBe("/calendar")
  })

  it("has their own Google connection at /calendar/settings where the calendar is on", async () => {
    calendarEnabled.current = true
    renderAt("/calendar/settings")
    expect(await screen.findByTestId("calendar-settings-probe")).toBeTruthy()
    expect(screen.getByTestId("where").textContent).toBe("/calendar/settings")
  })

  it("has their agents and a chat of one, with or without the calendar: nothing there is opened by a flag", async () => {
    renderAt("/employees")
    expect(await screen.findByTestId("employees-probe")).toBeTruthy()
    expect(screen.getByTestId("where").textContent).toBe("/employees")
    renderAt("/employees/some-chat")
    expect(await screen.findByTestId("employee-chat-probe")).toBeTruthy()
  })

  it("sends /calendar/settings home where the calendar is off", async () => {
    listMemberBoards.mockResolvedValue([{ ...grant("platform"), prefix: "PLT" }])
    renderAt("/calendar/settings")
    expect(await screen.findByTestId("board-probe")).toBeTruthy()
    expect(screen.queryByTestId("calendar-settings-probe")).toBeNull()
    expect(screen.getByTestId("where").textContent).toBe("/todos/b/platform")
  })

  it("sends /calendar home where the calendar is off, as an address they have no page at", async () => {
    listMemberBoards.mockResolvedValue([{ ...grant("platform"), prefix: "PLT" }])
    renderAt("/calendar")
    expect(await screen.findByTestId("board-probe")).toBeTruthy()
    expect(screen.getByTestId("where").textContent).toBe("/todos/b/platform")
  })

  it("shows a board they hold", async () => {
    renderAt("/todos/b/platform")
    expect(await screen.findByTestId("board-probe")).toBeTruthy()
  })

  it("shows the same not-shared page for a board they lack and the operator's lenses", async () => {
    for (const path of ["/todos/b/secret", "/todos/b/everything", "/todos/b/attention"]) {
      const { unmount } = renderAt(path)
      expect(await screen.findByTestId("board-not-shared"), path).toBeTruthy()
      unmount()
    }
  })

  it("follows a grant made after sign-in: the boards query, not the principal read at load", async () => {
    // The principal still says platform only; the gateway now says design too.
    listMemberBoards.mockResolvedValue([{ ...grant("platform"), prefix: "PLT" }, { ...grant("design"), prefix: "DES" }])
    renderAt("/todos/b/design")
    expect(await screen.findByTestId("board-probe")).toBeTruthy()
  })

  it("follows a revoked grant: a board the principal still lists is not shared once the query drops it", async () => {
    listMemberBoards.mockResolvedValue([{ ...grant("design"), prefix: "DES" }])
    renderAt("/todos/b/platform")
    expect(await screen.findByTestId("board-not-shared")).toBeTruthy()
  })

  it("opens a Todo page", async () => {
    renderAt("/todos/PLT-1")
    expect(await screen.findByTestId("todo-probe")).toBeTruthy()
  })

  it("sends every operator route back to their boards", async () => {
    for (const path of ["/settings", "/org", "/cron", "/chat/abc", "/todos"]) {
      const { unmount } = renderAt(path)
      await screen.findByTestId("where")
      await vi.waitFor(() => expect(screen.getByTestId("where").textContent, path).not.toBe(path))
      // Back home, which (with two boards) is the boards list.
      expect(await screen.findByTestId("member-home")).toBeTruthy()
      expect(screen.getByTestId("where").textContent).toBe("/")
      unmount()
    }
  })

  it("takes a member who leaves their only board home, to say they have none, not back to the board", async () => {
    principal = { kind: "member", user: { id: "me", email: "me@example.test", displayName: "Mia" }, boards: [grant("design", "owner")] }
    let boards = [{ ...grant("design", "owner"), prefix: "DES" }]
    // The boards read made after they leave is held open until the test lets it finish, so the home page is shown while the
    // cache is all it has: the order is fixed by the test, not by how long a timer happens to run.
    let held: Promise<void> | null = null
    let release: () => void = () => {}
    let finishedWhileHeld = 0
    listMemberBoards.mockImplementation(async () => {
      if (held) {
        await held
        finishedWhileHeld += 1
      }
      return boards
    })
    getMemberBoardRoster.mockResolvedValue({
      members: [{ userId: "me", displayName: "Mia", email: "me@example.test", initials: "M", role: "owner" }],
      invites: [],
    })
    // The gateway has taken them off by the time the boards are read again.
    memberRemoveBoardMember.mockImplementation(async () => { boards = [] })
    function ShareOnBoard() {
      const navigate = useNavigate()
      return <BoardShareDialog department="design" mode="member" ownRole="owner" selfUserId="me" open onClose={() => {}} onLeft={() => navigate("/", { replace: true })} />
    }
    boardSlot.content = () => <ShareOnBoard />

    renderAt("/todos/b/design")
    fireEvent.click(await screen.findByRole("button", { name: "Leave Mia" }))
    held = new Promise<void>((resolve) => { release = resolve })
    fireEvent.click(screen.getByRole("button", { name: "Leave" }))

    // Home, with the boards read still outstanding: what the cache says is already that they hold none.
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/"))
    expect(await screen.findByTestId("member-no-boards")).toBeTruthy()
    expect(screen.queryByTestId("board-not-shared")).toBeNull()
    release()
    await waitFor(() => expect(finishedWhileHeld).toBeGreaterThan(0))
    expect(await screen.findByTestId("member-no-boards")).toBeTruthy()
    expect(screen.getByTestId("where").textContent).toBe("/")
    expect(screen.queryByTestId("board-not-shared")).toBeNull()
  })
})
