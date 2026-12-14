import "@/test/preload-dialogs"
import { render, screen } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it } from "vitest"
import type { WorkItemDetailWire } from "@/lib/api"
import type { DepartmentRowWire } from "@/lib/department-api"
import { PropsRail } from "../task-page/props-rail"

/* The rail's Department row: the name it shows, and the prefix beside it. */

function detailIn(department: string | null): WorkItemDetailWire {
  return {
    workItem: {
      id: "ABC-1", version: 1, title: "Item", body: null, status: "executing", department, assignee: null, priority: 2,
      rank: null, source: "human", sourceRef: null, rounds: 0, budgetUsd: null, createdBy: "operator", parentId: null,
      rootId: "ABC-1", depth: 0, dueAt: null, createdAt: "2026-07-20T08:00:00.000Z", updatedAt: "2026-07-20T08:00:00.000Z", closedAt: null,
    },
    spendUsd: 0,
    events: [],
  } as unknown as WorkItemDetailWire
}

function dept(slug: string, prefix: string, displayName?: string | null): DepartmentRowWire {
  return { slug, prefix, createdAt: "2026-07-01T00:00:00.000Z", todoCount: 1, ...(displayName === undefined ? {} : { displayName }) }
}

function renderRail(department: string | null, departments: DepartmentRowWire[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <PropsRail detail={detailIn(department)} byName={new Map()} departments={departments} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return screen.getByTestId("rail-department")
}

describe("the rail's Department row", () => {
  it("shows the department's display name, not its slug", () => {
    const row = renderRail("platform", [dept("platform", "PLT", "Engineering")])
    expect(row.textContent).toContain("Engineering")
    expect(row.textContent).not.toContain("Platform")
    expect(screen.getByTestId("rail-department-prefix").textContent).toBe("PLT")
  })

  it("falls back to the capitalised slug when there is no display name", () => {
    expect(renderRail("platform", [dept("platform", "PLT")]).textContent).toContain("Platform")
  })

  it("falls back to the slug when the display name is null or blank", () => {
    expect(renderRail("platform", [dept("platform", "PLT", null)]).textContent).toContain("Platform")
    document.body.innerHTML = ""
    expect(renderRail("platform", [dept("platform", "PLT", "   ")]).textContent).toContain("Platform")
  })

  it("falls back to the slug while the departments are still loading", () => {
    const row = renderRail("platform", [])
    expect(row.textContent).toContain("Platform")
    expect(screen.getByTestId("rail-department-prefix").textContent).toBe("—")
  })

  it("keeps the prefix in a box that grows with its text, so no fixed width can crowd the name", () => {
    renderRail("platform", [dept("platform", "PLAT")])
    const prefix = screen.getByTestId("rail-department-prefix")
    expect(prefix.className).toContain("min-w-4")
    expect(prefix.className).not.toMatch(/(^|\s)w-4(\s|$)/)
    expect(prefix.className).toContain("flex-none")
  })

  it("reads No department for a Todo without one", () => {
    expect(renderRail(null, []).textContent).toContain("No department")
  })
})
