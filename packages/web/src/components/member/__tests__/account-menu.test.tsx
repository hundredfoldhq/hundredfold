import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, useLocation } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"

const calendarEnabled = vi.hoisted(() => ({ current: true }))
vi.mock("@/hooks/use-features", () => ({ useFeatures: () => ({ data: { calendarEnabled: calendarEnabled.current } }) }))
vi.mock("@/hooks/use-principal", () => ({ useMember: () => ({ user: { displayName: "Mia", email: "mia@example.test" }, boards: [] }) }))
vi.mock("@/routes/auth-provider", () => ({ useAuth: () => ({ logout: vi.fn() }) }))

const patchCalendarSettings = vi.hoisted(() => vi.fn().mockResolvedValue({}))
vi.mock("@/lib/calendar-api", async (original) => ({ ...await original<object>(), patchCalendarSettings }))

import { preloadDialogPopup } from "@/components/ui/dialog"
import { AccountMenu } from "../account-menu"

const Where = () => <span data-testid="where">{useLocation().pathname}</span>
const open = () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={["/"]}><AccountMenu /><Where /></MemoryRouter>
    </QueryClientProvider>,
  )
  fireEvent.pointerDown(screen.getByTestId("account-menu"), { button: 0, ctrlKey: false, pointerType: "mouse" })
}

beforeEach(() => { calendarEnabled.current = true })

describe("the member's account menu", () => {
  it("takes a member to their calendar settings where the calendar is on", async () => {
    open()
    fireEvent.click(await screen.findByTestId("account-calendar"))
    expect(screen.getByTestId("where").textContent).toBe("/calendar/settings")
  })

  it("takes a member to their employees, with the calendar on or off", async () => {
    calendarEnabled.current = false
    open()
    fireEvent.click(await screen.findByTestId("account-employees"))
    expect(screen.getByTestId("where").textContent).toBe("/employees")
  })

  it("has no calendar entry where the calendar is off", async () => {
    calendarEnabled.current = false
    open()
    await screen.findByTestId("account-sessions")
    expect(screen.queryByTestId("account-calendar")).toBeNull()
    expect(screen.queryByTestId("account-time-zone")).toBeNull()
  })

  it("sets the member's time zone, and closes once it is saved", async () => {
    await preloadDialogPopup()
    open()
    fireEvent.click(await screen.findByTestId("account-time-zone"))
    fireEvent.change(await screen.findByRole("combobox", { name: "Time zone" }), { target: { value: "Asia/Tokyo" } })
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    await waitFor(() => expect(patchCalendarSettings).toHaveBeenCalledWith({ timeZone: "Asia/Tokyo" }))
    await waitFor(() => expect(screen.queryByRole("combobox", { name: "Time zone" })).toBeNull())
  })
})
