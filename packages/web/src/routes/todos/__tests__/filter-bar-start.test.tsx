import "@/test/preload-menus"
import "@/test/preload-dialogs"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, within } from "@testing-library/react"
import { useState } from "react"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { TodoFilters } from "@/lib/todos"
import { FilterBar } from "../filter-bar"

/* The Start filter hides Todos scheduled for later: a chip on the desktop board row, a panel on the phone sheet.
 * Off by default; the gateway does the filtering, so this only sets the flag. */

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, listLabels: vi.fn().mockResolvedValue({ labels: [] }) } }
})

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
afterEach(() => Object.defineProperty(window, "matchMedia", { configurable: true, value: originalMatchMedia }))

let latest: TodoFilters = { status: "open" }

function Harness({ initial }: { initial: TodoFilters }) {
  const [filters, setFilters] = useState(initial)
  latest = filters
  return <FilterBar filters={filters} onChange={(next) => { latest = next; setFilters(next) }} employees={[]} departments={[]} byName={new Map()} hideStatus board />
}

function mount(initial: TodoFilters = { status: "open" }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><Harness initial={initial} /></QueryClientProvider>)
}

describe("the Start chip (desktop)", () => {
  it("is unset by default, hides scheduled Todos when chosen, and Any start date turns it off", async () => {
    setMobile(false)
    mount()
    const chip = screen.getByTestId("filter-chip-start")
    expect(chip.textContent).toBe("Start")
    fireEvent.pointerDown(chip, { button: 0, pointerType: "mouse" })
    fireEvent.click(chip)
    fireEvent.click(await screen.findByText("Hide scheduled for later"))
    expect(latest.startable).toBe(true)
    expect(screen.getByTestId("filter-chip-start").textContent).toBe("Started")

    fireEvent.pointerDown(screen.getByTestId("filter-chip-start"), { button: 0, pointerType: "mouse" })
    fireEvent.click(screen.getByTestId("filter-chip-start"))
    fireEvent.click(await screen.findByText("Any start date"))
    expect(latest.startable).toBeUndefined()
  })
})

describe("the Start panel (phone sheet)", () => {
  it("lists the row beside the others, sets the flag, and returns to the list", async () => {
    setMobile(true)
    mount()
    fireEvent.click(screen.getByRole("button", { name: "Filter todos" }))
    const sheet = await screen.findByRole("dialog", { name: "Filter todos" })
    const row = within(sheet).getByRole("button", { name: "Start" })
    expect(row.textContent).toContain("Any start date")
    fireEvent.click(row)
    fireEvent.click(await within(sheet).findByRole("button", { name: /Hide scheduled for later/ }))
    expect(latest.startable).toBe(true)
    expect(within(sheet).getByRole("button", { name: "Start" }).textContent).toContain("Hide scheduled for later")
    expect(within(sheet).getByRole("button", { name: "Clear all filters" })).toBeTruthy()
  })
})
