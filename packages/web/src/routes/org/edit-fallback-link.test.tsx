import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { LEGACY_PORTAL_NAME } from "@/lib/brand"
import OrgPage from "@/routes/org/page"

/* `/org?employee=<name>&edit=fallback`: the chat inspector's "Edit chain" opens the employee's editor at its chain. */

const EMP = { name: "reviewer", displayName: "Reviewer", department: "eng", rank: "senior", engine: "claude", model: "sonnet", persona: "Reviews.", fallback: [{ engine: "codex" }] }
const apiMocks = vi.hoisted(() => ({ getOrg: vi.fn(), getEmployee: vi.fn(), getSessionsForGroup: vi.fn(), getEngineLimits: vi.fn() }))
vi.mock("@/lib/api", () => ({ api: apiMocks }))
vi.mock("@/lib/api-fallback-chains", () => ({ fetchFallbackChains: async () => ({ profiles: [], subjects: [] }) }))
vi.mock("@/components/org/org-map", () => ({ OrgMap: () => null }))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/components/chat/model-selector-row", () => ({ ModelSelectorRow: () => null }))
vi.mock("@/hooks/use-departments", () => ({ useDepartments: () => ({ data: [] }) }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} }, setEmployeeOverride: () => {} }) }))
const model = { id: "m", label: "m", supportsEffort: false, effortLevels: [] }
vi.mock("@/hooks/use-model-registry", async (importActual) => ({
  ...(await importActual<typeof import("@/hooks/use-model-registry")>()),
  useModelRegistry: () => ({ data: { default: "claude", engines: { claude: { name: "claude", available: true, defaultModel: "m", models: [model] }, codex: { name: "codex", available: true, defaultModel: "m", models: [model] } } } }),
}))

function renderOrg(address: string) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[address]}><OrgPage /></MemoryRouter></QueryClientProvider>)
}

// jsdom has no layout, so no scrollIntoView.
const scrolled = vi.fn()
beforeEach(() => {
  scrolled.mockReset(); Element.prototype.scrollIntoView = scrolled
  apiMocks.getOrg.mockResolvedValue({ employees: [EMP], departments: ["eng"], departmentScopes: {} })
  apiMocks.getEmployee.mockReset().mockResolvedValue(EMP)
  apiMocks.getSessionsForGroup.mockResolvedValue([])
  apiMocks.getEngineLimits.mockResolvedValue({})
})

describe("a link to an employee's fallback chain", () => {
  it("opens the editor with the chain in focus, once: Cancel goes back to the panel", async () => {
    renderOrg("/org?employee=reviewer&edit=fallback")
    expect(await screen.findByText("Edit employee")).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("group", { name: "Fallback chain" })))
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    expect(await screen.findByRole("button", { name: "Edit employee" })).toBeTruthy()
    expect(screen.queryByText("Reports to")).toBeNull()
  })

  it("opens the editor of an executive too, who has a file like any other employee", async () => {
    const chief = { ...EMP, name: "chief", displayName: "Chief", rank: "executive" }
    apiMocks.getOrg.mockResolvedValue({ employees: [chief], departments: ["eng"], departmentScopes: {} })
    apiMocks.getEmployee.mockResolvedValue(chief)
    renderOrg("/org?employee=chief&edit=fallback")
    expect(await screen.findByText("Edit employee")).toBeTruthy()
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("group", { name: "Fallback chain" })))
  })

  it("leaves the gateway's own node, which has no file, as a panel with nothing to edit", async () => {
    renderOrg(`/org?employee=${LEGACY_PORTAL_NAME.toLowerCase()}&edit=fallback`)
    expect(await screen.findByText("COO and AI gateway daemon")).toBeTruthy()
    expect(screen.queryByText("Edit employee")).toBeNull()
    expect(screen.queryByRole("button", { name: "Edit employee" })).toBeNull()
    expect(apiMocks.getEmployee).not.toHaveBeenCalled()
  })

  it("is not what a plain link to the employee does", async () => {
    renderOrg("/org?employee=reviewer")
    expect(await screen.findByRole("button", { name: "Edit employee" })).toBeTruthy()
    expect(screen.queryByText("Reports to")).toBeNull()
  })
})
