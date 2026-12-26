import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { DepartmentRowWire } from "@/lib/department-api"
import type { WorkItemCompactWire } from "@/lib/api"
import { BoardSwitcher } from "../board/board-switcher"
import { BoardHeader } from "../board/board-header"
import { KeptCaption, keptCaptionOf } from "../board/keep-control"
import { DepartmentArchiveMenu } from "../board/department-archive-menu"
import { departmentNameIn } from "@/lib/department-name"

/* The department-naming surfaces of the board, driven with a department that has a display name and one that has not. */

const getDepartments = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: { ...actual.api, listWorkItems: vi.fn(async () => ({ workItems: [], totals: {} })), getDepartments: (...args: unknown[]) => getDepartments(...args) },
  }
})
vi.mock("@/lib/auth", () => ({ authFetch: vi.fn() }))

afterEach(() => getDepartments.mockReset())

const rows: DepartmentRowWire[] = [
  { slug: "side-project", prefix: "SID", createdAt: "2026-07-01", todoCount: 1, displayName: "Side project" },
  { slug: "growth-team", prefix: "GRO", createdAt: "2026-07-01", todoCount: 1 },
]

function wrap(node: React.ReactNode) {
  return (
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{node}</MemoryRouter>
    </QueryClientProvider>
  )
}

function kept(department: string): WorkItemCompactWire {
  return {
    id: "TSK-1", title: "Item", status: "backlog", assignee: null, department, source: "human", sourceRef: null, createdBy: "operator",
    parentId: null, rootId: "TSK-1", depth: 0, dueAt: null, labels: [], blocked: false, updatedAt: "2026-08-21T08:00:00.000Z", rank: null, kept: true,
  } as WorkItemCompactWire
}

describe("the board switcher", () => {
  it("lists a department by its display name, and one without by its slug as words", async () => {
    render(wrap(<BoardSwitcher board={{ kind: "everything" }} title="Everything" departments={rows} attentionCount={0} />))
    const trigger = await screen.findByTestId("board-switcher")
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" })
    fireEvent.click(trigger)
    await waitFor(() => expect(screen.getByTestId("board-menu-side-project")).toBeTruthy())
    expect(screen.getByTestId("board-menu-side-project").textContent).toContain("Side project")
    expect(screen.getByTestId("board-menu-side-project").textContent).not.toContain("Side Project")
    expect(screen.getByTestId("board-menu-growth-team").textContent).toContain("Growth Team")
  })
})

describe("the archive dialog", () => {
  function open(department: DepartmentRowWire) {
    render(wrap(
      <BoardHeader
        board={{ kind: "department", slug: department.slug }}
        title={departmentNameIn([department], department.slug)}
        departments={[department]}
        deptPrefix={department.prefix}
        isAttention={false}
        attentionCount={0}
        openCount={0}
        blockedTotal={0}
        filters={{ status: "open" }}
        announce={() => {}}
      />,
    ))
  }

  async function dialogTitle(department: DepartmentRowWire) {
    open(department)
    const trigger = screen.getByTestId("department-board-menu")
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" })
    fireEvent.click(trigger)
    fireEvent.click(await screen.findByTestId("department-archive"))
    return (await screen.findByRole("dialog")).textContent ?? ""
  }

  it("names the department by its display name", async () => {
    expect(await dialogTitle(rows[0]!)).toContain("Archive Side project?")
  })

  it("falls back to the slug as words", async () => {
    expect(await dialogTitle(rows[1]!)).toContain("Archive Growth Team?")
  })

  it("takes the name from the menu that opens it", async () => {
    render(wrap(<DepartmentArchiveMenu slug="side-project" title="Side project" prefix="SID" archived />))
    const trigger = screen.getByTestId("department-board-menu")
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" })
    fireEvent.click(trigger)
    fireEvent.click(await screen.findByTestId("department-unarchive"))
    expect((await screen.findByRole("dialog")).textContent).toContain("Un-archive Side project?")
  })
})

describe("the Kept · caption", () => {
  it("names the department by its display name, and falls back to the slug as words", () => {
    expect(keptCaptionOf(kept("side-project"), rows)).toBe("Kept · Side project")
    expect(keptCaptionOf(kept("growth-team"), rows)).toBe("Kept · Growth Team")
    expect(keptCaptionOf(kept("growth-team"))).toBe("Kept · Growth Team")
  })

  it("renders the display name once the department rows have loaded", async () => {
    getDepartments.mockResolvedValue({ departments: rows })
    render(wrap(<KeptCaption item={kept("side-project")} />))
    await waitFor(() => expect(screen.getByTestId("kept-caption-TSK-1").textContent).toContain("Kept · Side project"))
  })
})
