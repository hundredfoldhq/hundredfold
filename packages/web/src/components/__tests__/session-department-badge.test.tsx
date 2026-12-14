import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import { SessionDepartmentBadge } from "../session-department-badge"

function withDepartments(rows: Array<{ slug: string; displayName: string | null }>) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  client.setQueryData(["departments"], rows)
  return ({ children }: { children: React.ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>
}

describe("SessionDepartmentBadge", () => {
  it("shows the department a session is bound to by its display name", () => {
    render(<SessionDepartmentBadge department="side-project" />, { wrapper: withDepartments([{ slug: "side-project", displayName: "Side Quests" }]) })
    const badge = screen.getByTestId("session-department-badge")
    expect(badge.textContent).toBe("Side Quests")
    expect(badge.getAttribute("title")).toBe("Bound to department Side Quests: this session works only inside it")
  })

  it("falls back to the slug in words when the department has no display name", () => {
    render(<SessionDepartmentBadge department="side-project" />, { wrapper: withDepartments([{ slug: "side-project", displayName: null }]) })
    expect(screen.getByTestId("session-department-badge").textContent).toBe("Side Project")
  })

  it("falls back to the slug in words when drawn without the department rows", () => {
    render(<SessionDepartmentBadge department="side-project" />)
    const badge = screen.getByTestId("session-department-badge")
    expect(badge.textContent).toBe("Side Project")
    expect(badge.getAttribute("title")).toBe("Bound to department Side Project: this session works only inside it")
  })

  it.each([null, undefined, ""])("renders nothing for %j", (department) => {
    const { container } = render(<SessionDepartmentBadge department={department} />)
    expect(container.innerHTML).toBe("")
  })
})
