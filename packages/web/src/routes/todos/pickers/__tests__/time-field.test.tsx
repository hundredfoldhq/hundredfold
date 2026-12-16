import { fireEvent, render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { useState } from "react"
import { describe, expect, it, vi } from "vitest"
import { DateField } from "../date-field"
import { TimeField, type TimeFieldProps } from "../time-field"
import { nearestChoice, readTime, timeChoices } from "../time-text"

const took = vi.fn()

function Held({ start = "", ...props }: Partial<TimeFieldProps> & { start?: string }) {
  const [value, setValue] = useState(start)
  return <TimeField aria-label="Start" {...props} value={value} onChange={(next) => { took(next); setValue(next) }} />
}
const field = () => screen.getByRole("combobox", { name: "Start" }) as HTMLInputElement

describe("what is typed", () => {
  it.each([["9", "09:00"], ["930", "09:30"], ["9.30", "09:30"], ["1:05 pm", "13:05"], ["13:07", "13:05"], ["23:58", "23:55"], ["24:00", null], ["25:00", null], ["soon", null]])("reads %s as %s", (text, time) => {
    expect(readTime(text, false)).toBe(time)
  })

  it("takes 24:00 only as an end", () => {
    expect([readTime("24:00", true), readTime("24", true), readTime("2400", true), readTime("23:58", true), readTime("24:05", true)]).toEqual(["24:00", "24:00", "24:00", "24:00", null])
  })

  it("is the form's as it is typed, and reads as a time once the field is left", async () => {
    render(<Held />)
    await userEvent.type(field(), "17:10")
    expect(took).toHaveBeenLastCalledWith("17:10")
    await userEvent.clear(field())
    await userEvent.type(field(), "815")
    expect(field().value).toBe("815")
    await userEvent.tab()
    expect(field().value).toBe("08:15")
    expect(took).toHaveBeenLastCalledWith("08:15")
  })

  it("is handed on and marked when it is no time, so that a form does not keep the one before it", async () => {
    render(<Held start="09:00" />)
    await userEvent.clear(field())
    await userEvent.type(field(), "soon")
    expect(took).toHaveBeenLastCalledWith("soon")
    expect(field().getAttribute("aria-invalid")).toBe("true")
  })
})

describe("the list of quarter hours", () => {
  it("begins after a start and says how long each choice makes it, up to 24:00 for an end", () => {
    const choices = timeChoices("16:30", true)
    expect(choices.slice(0, 4)).toEqual([{ value: "16:45", length: "15m" }, { value: "17:00", length: "30m" }, { value: "17:15", length: "45m" }, { value: "17:30", length: "1h" }])
    expect(choices.at(-1)).toEqual({ value: "24:00", length: "7h 30m" })
    expect(timeChoices(undefined, false)).toHaveLength(96)
    expect(timeChoices("23:55", true)).toEqual([{ value: "24:00", length: "5m" }])
    expect(nearestChoice(timeChoices(undefined, false), "16:10")).toBe(64)
  })

  it("opens on the time there is, is moved through by the arrows, and chooses with Enter, the focus staying in the field", async () => {
    render(<Held start="16:10" />)
    field().focus()
    await userEvent.keyboard("{ArrowDown}")
    const list = screen.getByRole("listbox", { name: "Times" })
    const active = () => document.getElementById(field().getAttribute("aria-activedescendant")!)!.textContent
    expect([field().getAttribute("aria-expanded"), active()]).toEqual(["true", "16:00"])
    await userEvent.keyboard("{ArrowDown}{ArrowDown}")
    expect(active()).toBe("16:30")
    await userEvent.keyboard("{Enter}")
    expect(took).toHaveBeenLastCalledWith("16:30")
    expect(list.isConnected).toBe(false)
    expect(document.activeElement).toBe(field())
  })

  it("closes on Escape alone, without closing what it is in", async () => {
    const outer = vi.fn()
    render(<div onKeyDown={(event) => { if (event.key === "Escape") outer() }}><Held start="09:00" /></div>)
    await userEvent.click(field())
    expect(screen.getByRole("listbox")).toBeTruthy()
    await userEvent.keyboard("{Escape}")
    expect(screen.queryByRole("listbox")).toBeNull()
    expect(outer).not.toHaveBeenCalled()
    await userEvent.keyboard("{Escape}")
    expect(outer).toHaveBeenCalledTimes(1)
  })

  it("takes a press on a choice", async () => {
    render(<Held start="09:00" />)
    await userEvent.click(field())
    await userEvent.click(within(screen.getByRole("listbox")).getByRole("option", { name: "09:45" }))
    expect(field().value).toBe("09:45")
  })
})

describe("the date field", () => {
  function Day({ min }: { min?: string }) {
    const [day, setDay] = useState("2026-10-08")
    return <DateField aria-label="Day" value={day} today="2026-10-06" min={min} clearable onChange={setDay} />
  }

  it("opens the app's own month on its day, and is walked by the arrows into the next month", async () => {
    render(<Day />)
    await userEvent.click(screen.getByRole("button", { name: "Day: Thu 8 Oct 2026" }))
    const month = await screen.findByRole("dialog", { name: "Choose a day: Day" })
    const eighth = within(month).getByRole("button", { name: /8 October 2026$/, pressed: true })
    eighth.focus()
    fireEvent.keyDown(eighth, { key: "ArrowDown" })
    expect(document.activeElement!.getAttribute("aria-label")).toBe("Thursday 15 October 2026")
    fireEvent.keyDown(document.activeElement!, { key: "PageDown" })
    expect(document.activeElement!.getAttribute("aria-label")).toBe("Sunday 15 November 2026")
    fireEvent.click(document.activeElement!)
    expect(screen.getByRole("button", { name: "Day: Sun 15 Nov 2026" })).toBeTruthy()
  })

  it("has one tab stop in its month, keeps to the first day allowed, and can be cleared where that is allowed", async () => {
    render(<Day min="2026-10-07" />)
    await userEvent.click(screen.getByRole("button", { name: /^Day: / }))
    const month = await screen.findByRole("dialog")
    expect(month.querySelectorAll('[data-day][tabindex="0"]')).toHaveLength(1)
    expect((within(month).getByRole("button", { name: /6 October 2026, today/ }) as HTMLButtonElement).disabled).toBe(true)
    await userEvent.click(within(month).getByRole("button", { name: "No date" }))
    expect(screen.getByRole("button", { name: "Day: Choose a day" })).toBeTruthy()
  })
})
