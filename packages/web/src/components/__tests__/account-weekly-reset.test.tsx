/** The weekly limit reset on a Claude account's card: the switch, what it says, and that it never claims a reset is there. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { WeeklyResetView } from "@/lib/api-engine-limits"

const api = vi.hoisted(() => ({ setWeeklyReset: vi.fn() }))
vi.mock("@/lib/api-weekly-reset", () => api)

import { WeeklyResetControl, weeklyResetLine } from "../account-weekly-reset"

const now = Date.parse("2026-10-06T12:00:00.000Z")
const off: WeeklyResetView = { enabled: false, state: "unknown" }
const on: WeeklyResetView = { enabled: true, state: "unknown" }

beforeEach(() => { api.setWeeklyReset.mockReset() })
afterEach(cleanup)

describe("weeklyResetLine", () => {
  it.each<[WeeklyResetView, string | RegExp]>([
    [off, "Off."],
    [on, "On. Nothing used yet."],
    [{ enabled: true, state: "used", lastUsedAt: "2026-10-05T12:00:00.000Z", nextAvailableAt: "2026-10-12T12:00:00.000Z" }, /^Last used 1d ago\. Next available in 6d/],
    [{ enabled: true, state: "not-offered" }, /does not offer \/limit-reset/],
    [{ enabled: true, state: "needs-person" }, /question from Claude Code/],
    [{ enabled: true, state: "uncertain" }, /could not be confirmed/],
  ])("says of %o: %s", (view, line) => {
    expect(weeklyResetLine(view, now)).toMatch(line)
    expect(weeklyResetLine(view, now)).not.toMatch(/reset is available|ready to use/i)
  })
})

describe("WeeklyResetControl", () => {
  const show = (reading: WeeklyResetView) => render(<WeeklyResetControl account="claude" label="claude" reading={reading} />)

  it("is off by default, says it cannot be undone and still counts weekly, and switches on", async () => {
    api.setWeeklyReset.mockResolvedValue({ account: "claude", weeklyReset: on })
    show(off)
    const control = screen.getByRole("switch", { name: "Use the weekly limit reset on claude" }) as HTMLInputElement
    expect(control.checked).toBe(false)
    expect(screen.getByText(/cannot be undone, and the usage still counts towards the weekly limit/)).toBeTruthy()
    fireEvent.click(control)
    await waitFor(() => expect(control.checked).toBe(true))
    expect(api.setWeeklyReset).toHaveBeenCalledWith("claude", true)
  })

  it("stays as it was, and says why, when the gateway refuses", async () => {
    api.setWeeklyReset.mockRejectedValue(new Error("operator only"))
    show(off)
    const control = screen.getByRole("switch") as HTMLInputElement
    fireEvent.click(control)
    expect((await screen.findByRole("alert")).textContent).toBe("operator only")
    expect(control.checked).toBe(false)
  })
})
