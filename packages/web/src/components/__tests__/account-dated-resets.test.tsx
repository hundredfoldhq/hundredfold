/** One-off resets on a Claude account's card: quiet when empty, adding, marking, deleting and the automatic switch. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import type { DatedReset, DatedResetsView } from "@/lib/api-engine-limits"

const api = vi.hoisted(() => ({ addDatedReset: vi.fn(), setDatedResetState: vi.fn(), deleteDatedReset: vi.fn(), setDatedResetAutoUse: vi.fn() }))
vi.mock("@/lib/api-dated-resets", () => api)

import { DatedResetsControl, shownResets } from "../account-dated-resets"

const HOUR = 3_600_000
const inHours = (hours: number) => new Date(Date.now() + hours * HOUR).toISOString()
const empty: DatedResetsView = { autoUse: false, offered: "unknown", resets: [] }
const reset = (over: Partial<DatedReset> = {}): DatedReset => ({ id: "one", kind: "fable", useBy: inHours(50), source: "entered", state: "held", ...over })
const holding = (...resets: DatedReset[]): DatedResetsView => ({ ...empty, resets })
const answer = (view: DatedResetsView) => ({ account: "claude", datedResets: view })

beforeEach(() => { for (const call of Object.values(api)) call.mockReset() })
afterEach(cleanup)

const show = (reading: DatedResetsView) => render(<DatedResetsControl account="claude" label="claude" reading={reading} />)
const button = (name: string | RegExp) => screen.getByRole("button", { name })

describe("with nothing held", () => {
  it("is one button, with no switch and no text", () => {
    show(empty)
    expect(screen.queryByRole("switch")).toBeNull()
    expect(screen.queryByText("One-off resets")).toBeNull()
    expect(button("Add a reset on claude")).toBeTruthy()
  })

  it("adds a reset, sending the local date and time as an instant", async () => {
    api.addDatedReset.mockResolvedValue(answer(holding(reset())))
    show(empty)
    fireEvent.click(button("Add a reset on claude"))
    const at = new Date(Date.now() + 50 * HOUR)
    at.setSeconds(0, 0)
    const local = new Date(at.getTime() - at.getTimezoneOffset() * 60_000).toISOString().slice(0, 16)
    fireEvent.change(screen.getByLabelText("Use by"), { target: { value: local } })
    fireEvent.click(button("Save reset"))
    await waitFor(() => expect(screen.getByText("Fable reset")).toBeTruthy())
    expect(api.addDatedReset).toHaveBeenCalledWith("claude", "fable", at.toISOString())
  })

  it("refuses a time that has passed", () => {
    show(empty)
    fireEvent.click(button("Add a reset on claude"))
    fireEvent.change(screen.getByLabelText("Use by"), { target: { value: "2020-01-01T10:00" } })
    expect(screen.getByRole("alert").textContent).toBe("That time has passed.")
    expect((button("Save reset") as HTMLButtonElement).disabled).toBe(true)
  })
})

describe("with resets held", () => {
  it("shows each with its use-by date, and marks and deletes it", async () => {
    api.setDatedResetState.mockResolvedValue(answer(holding(reset({ state: "used" }))))
    api.deleteDatedReset.mockResolvedValue(answer(empty))
    show(holding(reset()))
    expect(screen.getByText(/^Use by .+ \(in 2d\)$/)).toBeTruthy()
    fireEvent.click(button("Mark the Fable reset on claude as used"))
    await waitFor(() => expect(screen.getByText("Used.")).toBeTruthy())
    expect(api.setDatedResetState).toHaveBeenCalledWith("one", "used")
    fireEvent.click(button("Delete the Fable reset on claude"))
    await waitFor(() => expect(screen.queryByText("Fable reset")).toBeNull())
    expect(api.deleteDatedReset).toHaveBeenCalledWith("one")
  })

  it("says one already tried is only reminded of", () => {
    show(holding(reset({ remindOnly: true })))
    expect(screen.getByText(/not used automatically\. You are only reminded of it\./)).toBeTruthy()
  })

  it("leaves out what has expired", () => {
    const view = holding(reset({ id: "gone", state: "expired" }), reset({ id: "past", state: "used", useBy: inHours(-1) }), reset({ state: "uncertain" }))
    expect(shownResets(view, Date.now()).map((each) => each.id)).toEqual(["one"])
  })

  it.each<[DatedResetsView["offered"], RegExp]>([
    ["yes", /offers one-off resets on this login/],
    ["no", /does not offer one-off resets on this login/],
    ["unknown", /Not known yet whether/],
  ])("has the automatic switch, saying it cannot be undone and that offered is %s", async (offered, line) => {
    api.setDatedResetAutoUse.mockResolvedValue(answer({ ...holding(reset()), autoUse: true, offered }))
    show({ ...holding(reset()), offered })
    expect(screen.getByText(/It cannot be undone/)).toBeTruthy()
    expect(screen.getByText(line)).toBeTruthy()
    const control = screen.getByRole("switch", { name: "Use one-off resets automatically on claude" }) as HTMLInputElement
    expect(control.checked).toBe(false)
    fireEvent.click(control)
    await waitFor(() => expect(control.checked).toBe(true))
    expect(api.setDatedResetAutoUse).toHaveBeenCalledWith("claude", true)
  })

  it("says why a change was refused", async () => {
    api.deleteDatedReset.mockRejectedValue(new Error("operator only"))
    show(holding(reset()))
    fireEvent.click(button("Delete the Fable reset on claude"))
    expect((await screen.findByRole("alert")).textContent).toBe("operator only")
  })
})
