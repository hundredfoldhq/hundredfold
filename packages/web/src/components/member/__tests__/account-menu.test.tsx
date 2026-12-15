import "@/test/preload-menus"
import { fireEvent, render, screen } from "@testing-library/react"
import { MemoryRouter, useLocation } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"

const calendarEnabled = vi.hoisted(() => ({ current: true }))
vi.mock("@/hooks/use-features", () => ({ useFeatures: () => ({ data: { calendarEnabled: calendarEnabled.current } }) }))
vi.mock("@/hooks/use-principal", () => ({ useMember: () => ({ user: { displayName: "Mia", email: "mia@example.test" }, boards: [] }) }))
vi.mock("@/routes/auth-provider", () => ({ useAuth: () => ({ logout: vi.fn() }) }))

import { AccountMenu } from "../account-menu"

const Where = () => <span data-testid="where">{useLocation().pathname}</span>
const open = () => {
  render(<MemoryRouter initialEntries={["/"]}><AccountMenu /><Where /></MemoryRouter>)
  fireEvent.pointerDown(screen.getByTestId("account-menu"), { button: 0, ctrlKey: false, pointerType: "mouse" })
}

beforeEach(() => { calendarEnabled.current = true })

describe("the member's account menu", () => {
  it("takes a member to their calendar settings where the calendar is on", async () => {
    open()
    fireEvent.click(await screen.findByTestId("account-calendar"))
    expect(screen.getByTestId("where").textContent).toBe("/calendar/settings")
  })

  it("has no calendar entry where the calendar is off", async () => {
    calendarEnabled.current = false
    open()
    await screen.findByTestId("account-sessions")
    expect(screen.queryByTestId("account-calendar")).toBeNull()
  })
})
