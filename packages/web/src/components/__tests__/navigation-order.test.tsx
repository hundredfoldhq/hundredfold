import "@/test/preload-dialogs"
import type { ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, useLocation } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { NavRibbon } from "../pill-nav"
import { MobileTabBar } from "../chat/mobile-tab-bar"
import MorePage from "@/routes/more/page"
import { contributions } from "@/contrib/registry"
import { AREAS } from "@/contrib/types"

const getConfig = vi.fn()
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, getConfig: () => getConfig() } }
})
vi.mock("@/hooks/use-features", () => ({ useFeatures: () => ({ data: { notesEnabled: false, calendarEnabled: false }, isPending: false }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark", setTheme: vi.fn() }) }))
vi.mock("@/hooks/use-workspaces", () => ({
  useWorkspaces: () => ({ data: [] }),
  useStartWorkspace: () => ({ isPending: false, variables: undefined, mutateAsync: vi.fn() }),
}))
vi.mock("@/components/workspaces/create-workspace-dialog", () => ({ CreateWorkspaceDialog: () => null }))

function Where() {
  const location = useLocation()
  return <output data-testid="where">{`${location.pathname} ${JSON.stringify(location.state)}`}</output>
}

function renderWithConfig(navigation: unknown, ui: ReactNode, path = "/org") {
  getConfig.mockResolvedValue({ config: { navigation }, revision: "1" })
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={[path]}>
        {ui}
        <Where />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const labels = (container: HTMLElement) => within(container).getAllByRole("link").map((link) => link.getAttribute("aria-label") ?? link.textContent)

beforeEach(() => {
  getConfig.mockReset()
})

describe("the navigation follows config's lists", () => {
  it("orders the desktop rail, the Consoles section among the pages", async () => {
    renderWithConfig({ sidebar: ["org", "consoles", "todos"] }, <NavRibbon />)
    const rail = screen.getByTestId("rail-items")
    await waitFor(() => expect(labels(rail).slice(0, 4)).toEqual(["Organization", "Consoles", "Todos", "Chat"]))
  })

  it("puts the pinned items on the phone's bar, and lights the one in view", async () => {
    renderWithConfig({ bottomBar: ["org", "cron", "chat", "consoles", "todos"] }, <MobileTabBar />)
    const bar = screen.getByRole("navigation", { name: "Primary" })
    await waitFor(() => expect(labels(bar)).toEqual(["Organization", "Cron", "Chat", "Consoles", "More"]))
    expect(within(bar).getByRole("link", { name: "Organization" }).getAttribute("aria-current")).toBe("page")
    expect(within(bar).getByRole("link", { name: "More" }).getAttribute("aria-current")).toBeNull()
  })

  it("asks for the consoles list from a pinned Consoles tab, which is then the lit one", async () => {
    renderWithConfig({ bottomBar: ["chat", "consoles"] }, <MobileTabBar />)
    fireEvent.click(await screen.findByRole("link", { name: "Consoles" }))
    expect(screen.getByTestId("where").textContent).toBe('/ {"section":"consoles"}')
  })

  it("lights Consoles, not More or Chat, while the chat route shows the consoles list", async () => {
    renderWithConfig({ bottomBar: ["chat", "consoles"] }, <MobileTabBar showing="consoles" />, "/")
    const consoles = await screen.findByRole("link", { name: "Consoles" })
    expect(consoles.getAttribute("aria-current")).toBe("page")
    expect(screen.getByRole("link", { name: "More" }).getAttribute("aria-current")).toBeNull()
    expect(screen.getByRole("link", { name: "Chat" }).getAttribute("aria-current")).toBeNull()
  })

  it("asks for the chat list from More's Chat, which a bare address behind a page tab would not reach", async () => {
    renderWithConfig({ bottomBar: ["org"] }, <MorePage />, "/more")
    fireEvent.click(await screen.findByRole("link", { name: "Chat" }))
    expect(screen.getByTestId("where").textContent).toBe('/ {"section":"/"}')
  })

  it("keeps Settings in the App group when a plugin's row trails the list", async () => {
    const remove = contributions.register({ id: "inbox-demo", area: AREAS.sidebarNav, data: { href: "/inbox-demo", label: "Inbox demo" } })
    try {
      renderWithConfig({ more: ["logs", "skills"] }, <MorePage />, "/more")
      const sheet = await screen.findByRole("dialog", { name: "More" })
      await waitFor(() => expect(within(sheet).getAllByRole("link")[0].textContent).toBe("Activity"))
      const settings = within(sheet).getByRole("link", { name: "Settings" })
      const plugin = within(sheet).getByRole("link", { name: "Inbox demo" })
      expect(settings.parentElement).not.toBe(plugin.parentElement)
      expect(within(settings.parentElement!).getByRole("group", { name: "Appearance" })).toBeTruthy()
    } finally {
      remove()
    }
  })

  it("orders the More screen, with a fifth pinned item on it and Settings where it was listed", async () => {
    renderWithConfig({ bottomBar: ["chat", "todos", "org", "cron", "logs"], more: ["settings", "logs", "skills"] }, <MorePage />, "/more")
    const sheet = await screen.findByRole("dialog", { name: "More" })
    const names = () => within(sheet).getAllByRole("link").map((link) => link.textContent)
    await waitFor(() => expect(names().slice(0, 4)).toEqual(["Settings", "Activity", "Skills", "Consoles"]))
    expect(names()).not.toContain("Organization")
  })
})
