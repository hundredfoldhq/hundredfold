import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { DateField } from "../date-field"
import { PickerPopover } from "../picker-shell"
import { TimeField } from "../time-field"

/** A picker with the app's fields in it: their list and their month are drawn over the page, and are still the picker's. */

const close = vi.fn()
const pickTime = vi.fn()
const pickDay = vi.fn()
beforeEach(() => vi.clearAllMocks())

const picker = (
  <PickerPopover label="Due" role="dialog" onClose={close}>
    <TimeField aria-label="Time" value="09:00" onChange={pickTime} />
    <DateField aria-label="Day" today="2026-03-06" value="2026-03-06" onChange={pickDay} />
  </PickerPopover>
)

const FIELDS = [
  { what: "a time field's list", open: () => userEvent.click(screen.getByRole("combobox", { name: "Time" })), shown: () => screen.queryByRole("listbox"), choose: () => screen.getByRole("option", { name: "09:30" }), picked: () => expect(pickTime).toHaveBeenCalledWith("09:30") },
  { what: "a date field's month", open: () => userEvent.click(screen.getByRole("button", { name: /^Day: / })), shown: () => screen.queryByRole("dialog", { name: "Choose a day: Day" }), choose: () => screen.getByRole("button", { name: /\b12\b/ }), picked: () => expect(pickDay).toHaveBeenCalledWith("2026-03-12") },
]

describe.each(FIELDS)("$what in a picker", ({ open, shown, choose, picked }) => {
  it("is closed by the first Escape, and the picker by the next", async () => {
    render(picker)
    await open()
    expect(shown()).toBeTruthy()
    await userEvent.keyboard("{Escape}")
    await waitFor(() => expect(shown()).toBeNull())
    expect(close).not.toHaveBeenCalled()
    await userEvent.keyboard("{Escape}")
    expect(close).toHaveBeenCalledOnce()
  })

  it("is chosen from with the picker staying open", async () => {
    render(picker)
    await open()
    await userEvent.click(choose())
    picked()
    expect(close).not.toHaveBeenCalled()
  })
})

describe("something open elsewhere on the page", () => {
  it("is not the picker's: Escape and a press there close the picker", async () => {
    render(<>{picker}<div data-slot="popover-content" role="dialog" aria-label="Another form">Open</div></>)
    fireEvent.keyDown(document.body, { key: "Escape" })
    expect(close).toHaveBeenCalledOnce()
    fireEvent.pointerDown(screen.getByRole("dialog", { name: "Another form" }))
    expect(close).toHaveBeenCalledTimes(2)
  })
})
