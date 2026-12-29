import { beforeEach, describe, expect, it, vi } from "vitest"
import { act, render, screen, fireEvent } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import type { EnginesResponse } from "@/lib/api"
import { cooNode } from "./coo-node"
import OrgPage from "@/routes/org/page"

/* The map's top node runs on `engines.default` and that engine's default model, not a hard-coded Claude/opus. */

const apiMocks = vi.hoisted(() => ({ getOrg: vi.fn(), getEmployee: vi.fn(), getSessionsForGroup: vi.fn(), getEngineLimits: vi.fn() }))
const registryMock = vi.hoisted(() => ({ data: undefined as EnginesResponse | undefined, isPending: false }))
vi.mock("@/lib/api", () => ({ api: apiMocks }))
vi.mock("@/lib/api-fallback-chains", () => ({ fetchFallbackChains: async () => ({ profiles: [], subjects: [] }) }))
vi.mock("@/components/org/org-map", () => ({
  // Renders each node as a button so the test can pick the top one, as the map would.
  OrgMap: ({ employees, onNodeClick }: { employees: Array<{ name: string; displayName: string; engine: string; model: string }>; onNodeClick: (e: never) => void }) => (
    <>{employees.map((e) => <button key={e.name} type="button" onClick={() => onNodeClick(e as never)}>{`${e.displayName} ${e.engine} ${e.model}`}</button>)}</>
  ),
}))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/components/chat/model-selector-row", () => ({ ModelSelectorRow: () => null }))
vi.mock("@/hooks/use-departments", () => ({ useDepartments: () => ({ data: [] }) }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} }, setEmployeeOverride: () => {} }) }))
vi.mock("@/hooks/use-model-registry", async (importActual) => ({
  ...(await importActual<typeof import("@/hooks/use-model-registry")>()),
  useModelRegistry: () => registryMock,
}))

const opencodeRegistry: EnginesResponse = {
  default: "opencode",
  engines: {
    opencode: { name: "opencode", available: true, defaultModel: "opencode-go/deepseek-v4.1-flash", effortMechanism: "none", models: [] } as never,
    claude: { name: "claude", available: false, defaultModel: "opus", effortMechanism: "none", models: [] } as never,
  },
}
const claudeRegistry: EnginesResponse = {
  default: "claude",
  engines: {
    claude: { name: "claude", available: true, defaultModel: "opus", effortMechanism: "none", models: [] } as never,
    opencode: { name: "opencode", available: true, defaultModel: "opencode-go/deepseek-v4.1-flash", effortMechanism: "none", models: [] } as never,
  },
}

describe("cooNode", () => {
  it("runs on opencode and its default model when engines.default is opencode", () => {
    const node = cooNode(undefined, opencodeRegistry)
    expect(node.engine).toBe("opencode")
    expect(node.model).toBe("opencode-go/deepseek-v4.1-flash")
  })

  it("runs on Claude and its default model when engines.default is claude", () => {
    const node = cooNode(undefined, claudeRegistry)
    expect(node.engine).toBe("claude")
    expect(node.model).toBe("opus")
  })

  it("names no engine until the registry has answered", () => {
    const node = cooNode(undefined, undefined)
    expect(node.engine).toBe("")
    expect(node.model).toBe("")
  })
})

function renderOrg() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><MemoryRouter initialEntries={["/org"]}><OrgPage /></MemoryRouter></QueryClientProvider>)
}

beforeEach(() => {
  apiMocks.getOrg.mockReset().mockResolvedValue({ employees: [], departments: [], departmentScopes: {} })
  apiMocks.getEmployee.mockReset()
  apiMocks.getSessionsForGroup.mockReset().mockResolvedValue([])
  apiMocks.getEngineLimits.mockReset().mockResolvedValue({})
  registryMock.isPending = false
})

describe("the organisation map's top node", () => {
  it("says opencode, box and panel, when the home's default engine is opencode", async () => {
    registryMock.data = opencodeRegistry
    renderOrg()
    const top = await screen.findByRole("button", { name: /opencode/ })
    expect(top.textContent).not.toMatch(/claude|opus/i)
    fireEvent.click(top)
    const panelEngine = (await screen.findByText("Engine")).parentElement!.textContent!
    expect(panelEngine).toContain("opencode / opencode-go/deepseek-v4.1-flash")
    expect(panelEngine).not.toMatch(/claude|opus/i)
  })

  it("says Claude, box and panel, when the home's default engine is claude", async () => {
    registryMock.data = claudeRegistry
    renderOrg()
    const top = await screen.findByRole("button", { name: /claude/ })
    expect(top.textContent).toContain("opus")
    fireEvent.click(top)
    const panelEngine = (await screen.findByText("Engine")).parentElement!.textContent!
    expect(panelEngine).toContain("claude / opus")
  })

  it("holds the map until the registry has answered", async () => {
    registryMock.data = undefined
    registryMock.isPending = true
    renderOrg()
    // Let the org fetch and the lazy map settle, so only the registry is still outstanding.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
    expect(screen.getByText("Loading...")).toBeTruthy()
    expect(screen.queryByRole("button")).toBeNull()
  })
})
