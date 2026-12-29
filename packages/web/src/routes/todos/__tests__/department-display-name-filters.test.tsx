import "@/test/preload-dialogs"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import type { DepartmentRowWire } from "@/lib/department-api"
import { FilterBar } from "../filter-bar"
import { TodoFilterSheet } from "../todo-filter-sheet"

/* The department filter names a department the way the rest of the app does: its display name, else its slug as words. */

vi.mock("../person-filter", () => ({
  usePersonFilterChoices: () => ({ me: "@operator", people: [], offerOperator: false, meLabel: "Me" }),
  personFilterLabel: () => undefined,
}))

const rows: DepartmentRowWire[] = [
  { slug: "side-project", prefix: "SID", createdAt: "2026-07-01", todoCount: 1, displayName: "Side project" },
  { slug: "growth-team", prefix: "GRO", createdAt: "2026-07-01", todoCount: 1 },
]
const slugs = rows.map((row) => row.slug)

function withClient(ui: React.ReactElement) {
  return <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>
}

function bar(department: string, over: Partial<React.ComponentProps<typeof FilterBar>> = {}) {
  return withClient(
    <FilterBar
      filters={{ status: "open", fields: { department: { values: [department] } } }}
      onChange={vi.fn()}
      employees={[]}
      departments={slugs}
      departmentRows={rows}
      byName={new Map()}
      {...over}
    />,
  )
}

describe("the filter bar's department", () => {
  it("shows the display name on the chip, and the slug as words when there is none", () => {
    const { unmount } = render(bar("side-project"))
    expect(screen.getByTestId("filter-chip-department").textContent).toBe("Department: Side project")
    unmount()
    render(bar("growth-team"))
    expect(screen.getByTestId("filter-chip-department").textContent).toBe("Department: Growth Team")
  })

  it("lists each department under its display name in the Department panel", async () => {
    render(bar("side-project"))
    fireEvent.click(screen.getByTestId("filter-chip-department"))
    expect(await screen.findByRole("checkbox", { name: "Side project" })).toBeTruthy()
    expect(screen.getByRole("checkbox", { name: "Growth Team" })).toBeTruthy()
    expect(screen.queryByRole("checkbox", { name: "Side-project" })).toBeNull()
  })
})

describe("the phone filter sheet's department", () => {
  function sheet(department: string | undefined) {
    return withClient(
      <TodoFilterSheet
        filters={{ status: "open", ...(department ? { fields: { department: { values: [department] } } } : {}) }}
        onChange={vi.fn()}
        employees={[]}
        departments={slugs}
        departmentRows={rows}
        byName={new Map()}
        onClose={vi.fn()}
      />,
    )
  }

  it("shows the display name on the Department row, and the slug as words when there is none", async () => {
    const { unmount } = render(sheet("side-project"))
    expect((await screen.findByRole("button", { name: /^Department/ })).textContent).toContain("Side project")
    unmount()
    render(sheet("growth-team"))
    expect((await screen.findByRole("button", { name: /^Department/ })).textContent).toContain("Growth Team")
  })

  it("lists each department under its display name in the Department panel", async () => {
    render(sheet(undefined))
    fireEvent.click(await screen.findByRole("button", { name: /^Department/ }))
    expect(await screen.findByRole("checkbox", { name: "Side project" })).toBeTruthy()
    expect(screen.getByRole("checkbox", { name: "Growth Team" })).toBeTruthy()
  })
})
