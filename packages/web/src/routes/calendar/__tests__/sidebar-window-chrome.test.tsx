import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { fakeWindow, installBridge, removeBridge } from "@/components/shell/window-chrome/__tests__/bridge"
import { resetCalendarUi } from "../calendar-store"
import SidebarDay from "../sidebar-day"
import { calendarFixture } from "./fixtures"

const calls = vi.hoisted(() => ({ getCalendar: vi.fn(), getSeries: vi.fn() }))

vi.mock("@/lib/calendar-api", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/calendar-api")>()), ...calls }))
vi.mock("@/hooks/use-time-zone", () => ({ useTimeZone: () => "UTC" }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => null }))

/**
 * The calendar sidebar's day heading is the section's top row, on the same panel as the chat and console lists:
 * on the desktop shell it clears the macOS window buttons and its empty space moves the window.
 */
async function heading() {
  calls.getCalendar.mockResolvedValue(calendarFixture({}))
  calls.getSeries.mockResolvedValue({ owner: "@operator", series: [] })
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><SidebarDay /></MemoryRouter>
    </QueryClientProvider>,
  )
  return (await screen.findByRole("heading", { name: "Today" })).closest("header")!
}

beforeEach(() => {
  vi.clearAllMocks()
  resetCalendarUi()
})
afterEach(removeBridge)

describe("the calendar sidebar's top row", () => {
  it("is a window top row that steps over the macOS buttons' notch, as the console list's does", async () => {
    installBridge("macos", fakeWindow().controls)
    const row = await heading()
    expect(row.hasAttribute("data-window-top-row")).toBe(true)
    // Half a rem here and half a rem on the scroller make the 1rem gutter the other sidebars use, plus the notch.
    expect(row.className).toContain("pl-[calc(0.5rem+var(--window-controls-notch))]")
  })

  it("moves the window from its empty space only, never from the day buttons", async () => {
    installBridge("macos", fakeWindow().controls)
    const row = await heading()
    expect(row.getAttribute("data-tauri-drag-region")).toBe("")
    expect(row.querySelector("h2")!.getAttribute("data-tauri-drag-region")).toBe("")
    for (const button of Array.from(row.querySelectorAll("button"))) {
      expect(button.hasAttribute("data-tauri-drag-region")).toBe(false)
    }
    expect(row.querySelectorAll("button")).toHaveLength(2)
  })

  it("carries the drag region on Windows and Linux too, where the page draws the title bar", async () => {
    installBridge("linux", fakeWindow().controls)
    expect((await heading()).getAttribute("data-tauri-drag-region")).toBe("")
  })

  it("is unchanged in a browser: no drag region anywhere in it", async () => {
    removeBridge()
    const row = await heading()
    expect(row.querySelectorAll("[data-tauri-drag-region]")).toHaveLength(0)
    expect(row.hasAttribute("data-window-top-row")).toBe(true)
  })
})
