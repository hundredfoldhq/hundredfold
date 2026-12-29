import { render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { describe, expect, it, vi } from "vitest"
import OrgPage from "./page"

const getOrg = vi.hoisted(() => vi.fn())
vi.mock("@/lib/api", () => ({ api: { getOrg } }))
vi.mock("@/components/org/org-map", () => ({ OrgMap: () => null }))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/hooks/use-departments", () => ({ useDepartments: () => ({ data: [] }) }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: {} }) }))
vi.mock("./coo-node", () => ({ useCooNode: () => ({ coo: { name: "coo" }, mapLoading: false }) }))

function renderOrg() {
  render(<QueryClientProvider client={new QueryClient()}><MemoryRouter><OrgPage /></MemoryRouter></QueryClientProvider>)
}

const levelOne = () => screen.getAllByRole("heading", { level: 1 }).map((heading) => heading.textContent)

describe("the organization page", () => {
  it("names itself in one level-1 heading that is not drawn", () => {
    getOrg.mockReturnValue(new Promise(() => {}))
    renderOrg()

    expect(levelOne()).toEqual(["Organization"])
    expect(screen.getByRole("heading", { level: 1 }).className).toBe("sr-only")
  })

  it("still does when the organization cannot be loaded", async () => {
    getOrg.mockRejectedValue(new Error("offline"))
    renderOrg()

    expect(await screen.findByText(/Failed to load organization/)).toBeTruthy()
    expect(levelOne()).toEqual(["Organization"])
  })
})
