import "@/test/preload-menus"
import "@/test/preload-dialogs"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { useState } from "react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import type { SprintWire } from "@/lib/sprint-api"
import type { TodoFilters } from "@/lib/todos"
import { FilterBar } from "../filter-bar"

/* The Sprint filter takes several entries at once: ticking a row combines it with the
 * rest and keeps the menu open, "All sprints" clears, and the chip summarises the choice. */

const sprintApi = vi.hoisted(() => ({ listSprints: vi.fn() }))
vi.mock("@/lib/sprint-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/sprint-api")>()
  return { ...actual, sprintApi: { ...actual.sprintApi, ...sprintApi } }
})
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, listLabels: vi.fn().mockResolvedValue({ labels: [] }) } }
})

function sprint(over: Partial<SprintWire> & { id: string; name: string }): SprintWire {
  return { status: "planned", goal: null, startsAt: null, endsAt: null, createdAt: "2026-10-01T09:00:00.000Z", startedAt: null, closedAt: null, open: 0, total: 0, ...over }
}
const ACTIVE = sprint({ id: "spr_aaaaaaaaaaaa", name: "Sprint 1", status: "active" })
const NEXT = sprint({ id: "spr_bbbbbbbbbbbb", name: "Sprint 2" })

const originalMatchMedia = window.matchMedia
function setMobile(matches: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === "(max-width: 767px)" ? matches : false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

let latest: TodoFilters = { status: "open" }

function Harness({ initial }: { initial: TodoFilters }) {
  const [filters, setFilters] = useState(initial)
  latest = filters
  return (
    <FilterBar
      filters={filters}
      onChange={(next) => { latest = next; setFilters(next) }}
      employees={[]}
      departments={[]}
      byName={new Map()}
      hideStatus
      board
    />
  )
}

function mount(initial: TodoFilters = { status: "open" }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><Harness initial={initial} /></QueryClientProvider>)
}

beforeEach(() => {
  latest = { status: "open" }
  sprintApi.listSprints.mockReset()
  sprintApi.listSprints.mockResolvedValue({ sprints: [ACTIVE, NEXT] })
})

afterEach(() => {
  Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia })
})

function openChip() {
  const chip = screen.getByTestId("filter-chip-sprint")
  fireEvent.pointerDown(chip, { button: 0, pointerType: "mouse" })
  fireEvent.click(chip)
}

describe("the Sprint chip (desktop)", () => {
  it("combines ticked rows, keeps the menu open, and untick takes one back out", async () => {
    setMobile(false)
    mount()
    openChip()
    fireEvent.click(await screen.findByTestId("filter-sprint-none"))
    expect(latest.sprints).toEqual(["none"])
    // The menu is still there for the next tick.
    fireEvent.click(screen.getByTestId("filter-sprint-active"))
    expect(latest.sprints).toEqual(["none", "active"])
    expect(screen.getByTestId("filter-sprint-active")).toBeTruthy()
    await waitFor(() => expect(screen.getByTestId("filter-chip-sprint").textContent).toContain("Backlog, Sprint 1 (active)"))

    fireEvent.click(screen.getByTestId("filter-sprint-none"))
    expect(latest.sprints).toEqual(["active"])
    fireEvent.click(screen.getByTestId("filter-sprint-active"))
    // Nothing ticked is no filter at all, as an unset chip.
    expect(latest.sprints).toBeUndefined()
    await waitFor(() => expect(screen.getByTestId("filter-chip-sprint").textContent).not.toContain("Sprint 1"))
  })

  it("combines two named sprints, and All sprints clears the lot", async () => {
    setMobile(false)
    mount({ status: "open", sprints: [NEXT.id] })
    openChip()
    fireEvent.click(await screen.findByTestId(`filter-sprint-${ACTIVE.id}`))
    expect(latest.sprints).toEqual([NEXT.id, ACTIVE.id])
    fireEvent.click(screen.getByTestId("filter-sprint-any"))
    expect(latest.sprints).toBeUndefined()
  })
})

describe("an entry the menu does not list", () => {
  it("gets its own ticked row on the chip, so it can be unticked beside a real sprint", async () => {
    setMobile(false)
    mount({ status: "open", sprints: ["spr_gone", NEXT.id] })
    openChip()
    fireEvent.click(await screen.findByTestId("filter-sprint-spr_gone"))
    expect(latest.sprints).toEqual([NEXT.id])
  })

  it("gets one on the phone sheet too", async () => {
    setMobile(true)
    mount({ status: "open", sprints: ["spr_gone", NEXT.id] })
    fireEvent.click(screen.getByRole("button", { name: "Filter todos" }))
    const sheet = await screen.findByRole("dialog", { name: "Filter todos" })
    fireEvent.click(within(sheet).getByRole("button", { name: /^Sprint/ }))
    fireEvent.click(await within(sheet).findByRole("button", { name: /^Sprint$/ }))
    expect(latest.sprints).toEqual([NEXT.id])
  })
})

describe("the Sprint panel (phone sheet)", () => {
  it("ticks rows in place, then All sprints clears and returns to the list", async () => {
    setMobile(true)
    mount({ status: "open", sprints: ["none"] })
    fireEvent.click(screen.getByRole("button", { name: "Filter todos" }))
    const sheet = await screen.findByRole("dialog", { name: "Filter todos" })
    fireEvent.click(within(sheet).getByRole("button", { name: /^Sprint/ }))
    fireEvent.click(await within(sheet).findByRole("button", { name: /Active sprint/ }))
    expect(latest.sprints).toEqual(["none", "active"])
    // Still on the Sprint panel.
    expect(within(sheet).getByRole("button", { name: /Backlog \(no sprint\)/ })).toBeTruthy()
    fireEvent.click(within(sheet).getByRole("button", { name: /Backlog \(no sprint\)/ }))
    expect(latest.sprints).toEqual(["active"])
    fireEvent.click(within(sheet).getByRole("button", { name: /All sprints/ }))
    expect(latest.sprints).toBeUndefined()
    expect(within(sheet).queryByRole("button", { name: /All sprints/ })).toBeNull()
  })
})
