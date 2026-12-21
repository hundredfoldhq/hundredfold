import "@/test/preload-dialogs"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { useState, type ReactNode } from "react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { appRow } from "./fixtures"

// Apps join the rail, the phone's bottom bar, More and the Settings navigation editor under `app:<id>`, with their icon.

const state = vi.hoisted(() => ({ rows: [] as unknown[], navigation: undefined as unknown }))
vi.mock("../api", () => ({ appsApi: { list: async () => state.rows }, AppsApiError: class extends Error {} }))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, getConfig: async () => ({ config: { navigation: state.navigation }, revision: "1" }) } }
})
vi.mock("@/hooks/use-features", () => ({ useFeatures: () => ({ data: { notesEnabled: false, calendarEnabled: false }, isPending: false }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark", setTheme: vi.fn() }) }))
vi.mock("@/hooks/use-workspaces", () => ({
  useWorkspaces: () => ({ data: [] }),
  useStartWorkspace: () => ({ isPending: false, variables: undefined, mutateAsync: vi.fn() }),
}))
vi.mock("@/components/workspaces/create-workspace-dialog", () => ({ CreateWorkspaceDialog: () => null }))

import { NavRibbon } from "@/components/pill-nav"
import { MobileTabBar } from "@/components/chat/mobile-tab-bar"
import MorePage from "@/routes/more/page"
import { NavigationSection } from "@/routes/settings/navigation-section"
import { clearAppDirectory } from "../directory"

const MEAL = appRow("meal-prep", { name: "Meal prep", hasPanel: true })
const JOURNAL = appRow("journal", { name: "Journal" })

function renderWith(ui: ReactNode, path = "/org") {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
    </QueryClientProvider>,
  )
}

const names = (container: HTMLElement) => within(container).getAllByRole("link").map((link) => link.getAttribute("aria-label") ?? link.textContent)

beforeEach(() => {
  state.rows = [MEAL, JOURNAL]
  state.navigation = undefined
  clearAppDirectory()
})

describe("apps in the navigation", () => {
  it("are on the desktop rail in the operator's place, with the app's icon", async () => {
    state.navigation = { sidebar: ["chat", "app:meal-prep", "todos"] }
    renderWith(<NavRibbon />)
    const rail = screen.getByTestId("rail-items")
    await waitFor(() => expect(names(rail).slice(0, 4)).toEqual(["Chat", "Meal prep", "Todos", "Consoles"]))
    expect(rail.querySelector('[aria-label="Meal prep"] svg')).not.toBeNull()
    expect(names(rail)).toContain("Journal")
  })

  it("are on the phone's bottom bar when pinned, and the fifth place goes to More", async () => {
    state.navigation = { bottomBar: ["chat", "app:meal-prep", "todos", "org", "app:journal"] }
    renderWith(<MobileTabBar />)
    const bar = screen.getByRole("navigation", { name: "Primary" })
    await waitFor(() => expect(names(bar)).toEqual(["Chat", "Meal prep", "Todos", "Organization", "More"]))
    const link = within(bar).getByRole("link", { name: "Meal prep" })
    expect(link.getAttribute("href")).toBe("/apps/meal-prep")
    expect(link.querySelector("svg")).not.toBeNull()
  })

  it("lights the bar's app item while its address is open", async () => {
    state.navigation = { bottomBar: ["chat", "app:meal-prep"] }
    renderWith(<MobileTabBar />, "/apps/meal-prep/session/today")
    const link = await screen.findByRole("link", { name: "Meal prep" })
    expect(link.getAttribute("aria-current")).toBe("page")
    expect(screen.getByRole("link", { name: "More" }).getAttribute("aria-current")).toBeNull()
  })

  it("do not light an app whose id is the start of another's", async () => {
    state.rows = [appRow("meal", { name: "Meal" }), MEAL]
    state.navigation = { bottomBar: ["app:meal", "app:meal-prep"] }
    renderWith(<MobileTabBar />, "/apps/meal-prep")
    const current = await screen.findByRole("link", { name: "Meal prep" })
    expect(current.getAttribute("aria-current")).toBe("page")
    expect(screen.getByRole("link", { name: "Meal" }).getAttribute("aria-current")).toBeNull()
  })

  it("are on More, before Settings, and a pinned one is not", async () => {
    state.navigation = { bottomBar: ["chat", "app:meal-prep"] }
    renderWith(<MorePage />, "/more")
    const sheet = await screen.findByRole("dialog", { name: "More" })
    await waitFor(() => expect(within(sheet).queryByRole("link", { name: "Journal" })).not.toBeNull())
    expect(within(sheet).queryByRole("link", { name: "Meal prep" })).toBeNull()
    const link = within(sheet).getByRole("link", { name: "Journal" })
    expect(link.getAttribute("href")).toBe("/apps/journal")
    expect(link.querySelector("svg")).not.toBeNull()
  })
})

describe("the Settings navigation editor", () => {
  const written = vi.fn()
  function Editor({ initial = {} }: { initial?: Record<string, unknown> }) {
    const [navigation, setNavigation] = useState<Record<string, unknown>>({ ...initial })
    return <NavigationSection navigation={navigation} onChange={(path, value) => { written(path, value); setNavigation((now) => ({ ...now, [path[1]!]: value })) }} />
  }
  const rows = (name: string) => within(screen.getByRole("list", { name })).getAllByRole("listitem").map((row) => row.getAttribute("data-nav-row"))

  beforeEach(() => written.mockReset())

  it("lists each app under app:<id> in the sidebar and More, and offers it for the bottom bar", async () => {
    renderWith(<Editor />)
    await waitFor(() => expect(rows("sidebar")).toContain("app:meal-prep"))
    expect(rows("sidebar")).toContain("app:journal")
    expect(rows("More screen")).toContain("app:meal-prep")
    expect(within(screen.getByRole("list", { name: "sidebar" })).getAllByRole("listitem").find((row) => row.getAttribute("data-nav-row") === "app:meal-prep")!.querySelector("svg")).not.toBeNull()
    fireEvent.change(screen.getByRole("combobox", { name: "Add to the bottom bar" }), { target: { value: "app:meal-prep" } })
    expect(written).toHaveBeenLastCalledWith(["navigation", "bottomBar"], expect.arrayContaining(["app:meal-prep"]))
  })

  it("writes an app's new place as app:<id> in navigation.sidebar", async () => {
    renderWith(<Editor initial={{ sidebar: ["chat", "todos", "app:meal-prep"] }} />)
    await waitFor(() => expect(rows("sidebar")).toContain("app:meal-prep"))
    fireEvent.click(screen.getByRole("button", { name: "Move Meal prep up in the sidebar" }))
    expect(written).toHaveBeenLastCalledWith(["navigation", "sidebar"], expect.arrayContaining(["chat", "app:meal-prep", "todos"]))
    const list = written.mock.calls.at(-1)![1] as string[]
    expect(list.indexOf("app:meal-prep")).toBeLessThan(list.indexOf("todos"))
  })

  it("keeps a listed app that is off for now where it was through a reorder", async () => {
    state.rows = [JOURNAL]
    renderWith(<Editor initial={{ sidebar: ["chat", "app:meal-prep", "todos"] }} />)
    await waitFor(() => expect(rows("sidebar")).toContain("app:journal"))
    expect(rows("sidebar")).not.toContain("app:meal-prep")
    fireEvent.click(screen.getByRole("button", { name: "Move Todos up in the sidebar" }))
    const list = written.mock.calls.at(-1)![1] as string[]
    expect(list).toContain("app:meal-prep")
  })
})
