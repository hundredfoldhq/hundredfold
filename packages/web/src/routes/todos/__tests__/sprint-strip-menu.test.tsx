import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { Suspense } from "react"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import type { SprintWire } from "@/lib/sprint-api"

/* The sprint strip keeps its actions behind one menu: Start for a planned sprint (held while another
 * runs), Complete for the running one, and the way into the planner. */

const sprintApi = vi.hoisted(() => ({ listSprints: vi.fn(), startSprint: vi.fn() }))

vi.mock("@/lib/sprint-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sprint-api")>()
  return { ...actual, sprintApi: { ...actual.sprintApi, ...sprintApi } }
})

const { preloadMenuPopup } = await import("@/components/ui/menu-root")
const { SprintStrip } = await import("../sprints/sprint-strip")

function sprint(over: Partial<SprintWire> & { id: string; name: string }): SprintWire {
  return {
    status: "planned", goal: null, startsAt: null, endsAt: null, createdAt: "2026-10-01T09:00:00.000Z",
    startedAt: null, closedAt: null, open: 0, total: 0, ...over,
  }
}

const ACTIVE = sprint({ id: "spr_aaaaaaaaaaaa", name: "Sprint 1", status: "active", open: 3, total: 5 })
const NEXT = sprint({ id: "spr_bbbbbbbbbbbb", name: "Sprint 2" })
const CLOSED = sprint({ id: "spr_dddddddddddd", name: "Sprint 0", status: "closed", closedAt: "2026-09-30T09:00:00.000Z" })

function mount(filter: string, sprints: SprintWire[]) {
  sprintApi.listSprints.mockResolvedValue({ sprints })
  const onManage = vi.fn()
  const onComplete = vi.fn()
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <Suspense fallback={null}>
        <SprintStrip filter={filter} onManage={onManage} onComplete={onComplete} />
      </Suspense>
    </QueryClientProvider>,
  )
  return { onManage, onComplete }
}

async function openMenu() {
  const trigger = await screen.findByTestId("sprint-strip-actions")
  fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" })
  fireEvent.click(trigger)
  return trigger
}

// The popup loads on a menu's first open; load it up front so no test races the chunk.
beforeAll(() => preloadMenuPopup())

beforeEach(() => {
  vi.clearAllMocks()
  sprintApi.startSprint.mockResolvedValue({ sprint: NEXT })
})

describe("the sprint strip's actions menu", () => {
  it("shows no action buttons on the row itself", async () => {
    mount(ACTIVE.id, [ACTIVE, NEXT])
    await screen.findByTestId("sprint-strip-actions")
    expect(screen.queryByTestId("sprint-strip-complete")).toBeNull()
    expect(screen.queryByTestId("sprint-strip-manage")).toBeNull()
    expect(screen.queryByRole("menu")).toBeNull()
  })

  it("offers Complete sprint and Manage sprints for the running sprint, and Complete opens its complete step", async () => {
    const { onComplete, onManage } = mount(ACTIVE.id, [ACTIVE, NEXT])
    await openMenu()
    fireEvent.click(await screen.findByTestId("sprint-strip-complete"))
    expect(screen.queryByTestId("sprint-strip-start")).toBeNull()
    expect(onComplete).toHaveBeenCalledWith(ACTIVE.id)
    expect(onManage).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull())

    await openMenu()
    fireEvent.click(await screen.findByTestId("sprint-strip-manage"))
    expect(onManage).toHaveBeenCalledTimes(1)
  })

  it("opens from the keyboard and chooses with Enter", async () => {
    const { onComplete } = mount(ACTIVE.id, [ACTIVE])
    const trigger = await screen.findByTestId("sprint-strip-actions")
    trigger.focus()
    fireEvent.keyDown(trigger, { key: "ArrowDown" })
    const item = await screen.findByTestId("sprint-strip-complete")
    expect(screen.getAllByRole("menuitem").map((el) => el.textContent)).toEqual(["Complete sprint…", "Manage sprints…"])
    fireEvent.keyDown(item, { key: "Enter" })
    fireEvent.keyUp(item, { key: "Enter" })
    await waitFor(() => expect(onComplete).toHaveBeenCalledWith(ACTIVE.id))
  })

  it("starts a planned sprint from the menu when none is running", async () => {
    mount(NEXT.id, [NEXT])
    await openMenu()
    fireEvent.click(await screen.findByTestId("sprint-strip-start"))
    await waitFor(() => expect(sprintApi.startSprint).toHaveBeenCalledWith(NEXT.id))
  })

  it("holds Start sprint, and says why, while another sprint runs", async () => {
    mount(NEXT.id, [ACTIVE, NEXT])
    await openMenu()
    const start = await screen.findByTestId("sprint-strip-start")
    expect(start.getAttribute("aria-disabled")).toBe("true")
    expect(start.textContent).toContain("Complete “Sprint 1” first")
    fireEvent.click(start)
    expect(sprintApi.startSprint).not.toHaveBeenCalled()
  })

  it("keeps the planner reachable when no sprint is running", async () => {
    const { onManage } = mount("active", [NEXT])
    expect(await screen.findByText("No sprint is running.")).toBeTruthy()
    await openMenu()
    expect(screen.queryByTestId("sprint-strip-start")).toBeNull()
    expect(screen.queryByTestId("sprint-strip-complete")).toBeNull()
    fireEvent.click(await screen.findByTestId("sprint-strip-manage"))
    expect(onManage).toHaveBeenCalledTimes(1)
  })

  it.each([
    ["a completed sprint", CLOSED.id, [CLOSED, ACTIVE]],
    ["a sprint that no longer exists", "spr_cccccccccccc", [ACTIVE]],
  ])("offers only Manage sprints for %s", async (_label, filter, sprints) => {
    const { onManage } = mount(filter, sprints)
    await openMenu()
    await screen.findByTestId("sprint-strip-manage")
    expect(screen.getAllByRole("menuitem").map((el) => el.textContent)).toEqual(["Manage sprints…"])
    expect(screen.queryByTestId("sprint-strip-start")).toBeNull()
    expect(screen.queryByTestId("sprint-strip-complete")).toBeNull()
    fireEvent.click(screen.getByTestId("sprint-strip-manage"))
    expect(onManage).toHaveBeenCalledTimes(1)
  })

  it("shows a refused start under the row", async () => {
    sprintApi.startSprint.mockRejectedValue(new ApiError(409, "Another sprint is running"))
    mount(NEXT.id, [NEXT])
    await openMenu()
    fireEvent.click(await screen.findByTestId("sprint-strip-start"))
    expect((await screen.findByRole("alert")).textContent).toContain("Another sprint is running")
  })
})
