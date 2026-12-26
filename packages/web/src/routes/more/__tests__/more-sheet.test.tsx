import "@/test/preload-dialogs"
import type { ReactNode } from "react"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { describe, expect, it, vi } from "vitest"
import MorePage from "../page"

vi.mock("@/components/page-layout", () => ({
  PageLayout: ({ children }: { children: ReactNode }) => <>{children}</>,
}))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark", setTheme: vi.fn() }) }))
vi.mock("@/hooks/use-features", () => ({ useFeatures: () => ({ data: { notesEnabled: true }, isPending: false }) }))
vi.mock("@/hooks/use-workspaces", () => ({
  useWorkspaces: () => ({ data: [] }),
  useStartWorkspace: () => ({ isPending: false, variables: undefined, mutateAsync: vi.fn() }),
}))
vi.mock("@/components/workspaces/create-workspace-dialog", () => ({ CreateWorkspaceDialog: () => null }))

function Where() {
  const location = useLocation()
  return <output data-testid="where">{location.pathname}</output>
}

function renderMore(entries: string[] = ["/settings", "/more"]) {
  return render(
    <MemoryRouter initialEntries={entries} initialIndex={entries.length - 1}>
      <Where />
      <Routes>
        <Route path="/more" element={<MorePage />} />
        <Route path="*" element={null} />
      </Routes>
    </MemoryRouter>,
  )
}

function WhereWithState() {
  const location = useLocation()
  return <output data-testid="where-state">{`${location.pathname} ${JSON.stringify(location.state)}`}</output>
}

describe("the More sheet: Consoles", () => {
  it("lists Consoles, which goes to the workspace asking for its consoles list, in the sheet's place", async () => {
    render(
      <MemoryRouter initialEntries={["/", "/more"]} initialIndex={1}>
        <WhereWithState />
        <Routes>
          <Route path="/more" element={<MorePage />} />
          <Route path="*" element={null} />
        </Routes>
      </MemoryRouter>,
    )
    const sheet = await screen.findByRole("dialog", { name: "More" })
    fireEvent.click(within(sheet).getByRole("link", { name: "Consoles" }))
    await waitFor(() => expect(screen.getByTestId("where-state").textContent).toBe('/ {"section":"consoles"}'))
    expect(screen.queryByRole("dialog", { name: "More" })).toBeNull()
  })
})

describe("the More sheet (g)", () => {
  it("is named by a level-1 heading, being a page of its own", async () => {
    renderMore()
    const sheet = await screen.findByRole("dialog", { name: "More" })
    expect(within(sheet).getAllByRole("heading", { level: 1 }).map((heading) => heading.textContent)).toEqual(["More"])
  })

  it("is a sheet-bottom dialog whose body scrolls inside it, under the 85dvh cap", async () => {
    renderMore()
    const sheet = await screen.findByRole("dialog", { name: "More" })
    // Plan D19: the box clips and the body scrolls, so the handle stays put.
    expect(sheet.className).toContain("overflow-hidden")
    expect(sheet.className).toContain("max-h-[85dvh]")
    expect(sheet.className).toContain("bottom-0")
    expect(sheet.querySelector('[data-slot="dialog-grabber"]')).not.toBeNull()
    const body = sheet.querySelector<HTMLElement>("[data-more-sheet-body]")!
    expect(body.className).toContain("min-h-0")
    expect(body.className).toContain("overflow-y-auto")
    expect(within(body).getByRole("link", { name: "Cron" })).toBeTruthy()
  })

  it("reserves header height so the close button's touch area clears the first row", async () => {
    renderMore()
    const sheet = await screen.findByRole("dialog", { name: "More" })
    const header = sheet.querySelector<HTMLElement>("[data-more-sheet-swipe]")!
    const body = sheet.querySelector<HTMLElement>("[data-more-sheet-body]")!
    expect(header.className).toContain("min-h-12")
    expect(header.nextElementSibling).toBe(body)
  })

  // The rows fill an overflow-hidden well, which clips an outset focus ring on its sides.
  it("draws each row's focus ring inside the row", async () => {
    renderMore()
    const sheet = await screen.findByRole("dialog", { name: "More" })
    for (const name of ["Organization", "Cron", "Skills"]) {
      expect(within(sheet).getByRole("link", { name }).className).toContain("focus-visible:outline-offset-[-2px]")
    }
  })

  it("lists the overflow destinations, Settings among them once", async () => {
    renderMore()
    const sheet = await screen.findByRole("dialog", { name: "More" })
    for (const name of ["Organization", "Cron", "Engines", "Auto-Dispatch", "Hooks", "Activity", "Skills"]) {
      expect(within(sheet).getByRole("link", { name })).toBeTruthy()
    }
    expect(within(sheet).getAllByRole("link", { name: "Settings" })).toHaveLength(1)
    // The bottom bar's own destinations are not repeated here.
    expect(within(sheet).queryByRole("link", { name: "Notes" })).toBeNull()
  })

  it("takes the place of its own entry when a destination is tapped, so Back does not reopen it", async () => {
    renderMore()
    const sheet = await screen.findByRole("dialog", { name: "More" })
    fireEvent.click(within(sheet).getByRole("link", { name: "Cron" }))
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/cron"))
  })

  it("closing it goes back to the address it was opened over", async () => {
    renderMore()
    const sheet = await screen.findByRole("dialog", { name: "More" })
    fireEvent.keyDown(sheet, { key: "Escape" })
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/settings"))
  })

  it("closes to the workspace when it was opened straight from a link", async () => {
    renderMore(["/more"])
    const sheet = await screen.findByRole("dialog", { name: "More" })
    fireEvent.keyDown(sheet, { key: "Escape" })
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/"))
  })

  it("closes on a downward swipe from its top", async () => {
    renderMore()
    const sheet = await screen.findByRole("dialog", { name: "More" })
    const handle = sheet.querySelector<HTMLElement>("[data-more-sheet-swipe]")!
    fireEvent.touchStart(handle, { touches: [{ clientX: 100, clientY: 100 }] })
    fireEvent.touchEnd(handle, { changedTouches: [{ clientX: 100, clientY: 220 }] })
    await waitFor(() => expect(screen.getByTestId("where").textContent).toBe("/settings"))
  })
})
