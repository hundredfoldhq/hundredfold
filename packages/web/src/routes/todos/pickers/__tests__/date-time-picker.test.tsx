import { fireEvent, render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import { DateTimePicker, type DateTimePickerProps } from "../date-time-picker"
import { PickerPopover } from "../picker-shell"

const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min)
const NOW = local(2026, 12, 9, 10, 20) // a Wednesday morning

function open(props: Partial<DateTimePickerProps> = {}) {
  const onCommit = vi.fn()
  const onDone = vi.fn()
  render(<DateTimePicker value={null} onCommit={onCommit} onDone={onDone} testPrefix="when" now={() => NOW} {...props} />)
  return { onCommit, onDone }
}

describe("DateTimePicker, date only", () => {
  it("shows no time row and no presets, and commits a tapped day at its fixed UTC hour", () => {
    const { onCommit, onDone } = open({ dayHour: 12 })
    expect(screen.queryByTestId("when-time")).toBeNull()
    expect(screen.queryByTestId("when-confirm")).toBeNull()
    expect(screen.queryByTestId("when-preset-hour")).toBeNull()
    expect(screen.queryByTestId("when-preset-1am")).toBeNull()
    expect(screen.queryByTestId("when-preset-midnight")).toBeNull()
    fireEvent.click(screen.getByTestId("when-day-15"))
    const month = new Date().getUTCMonth()
    expect(onCommit).toHaveBeenCalledWith(new Date(Date.UTC(new Date().getUTCFullYear(), month, 15, 12)).toISOString())
    expect(onDone).toHaveBeenCalled()
  })

  it("commits a start day at the start of the UTC day", () => {
    const { onCommit } = open({ dayHour: 0 })
    fireEvent.click(screen.getByTestId("when-day-3"))
    expect(onCommit.mock.calls[0][0]).toMatch(/T00:00:00\.000Z$/)
  })

  it("keeps past days tappable (a due date can be backdated)", () => {
    open()
    expect((screen.getByTestId("when-day-1") as HTMLButtonElement).disabled).toBe(false)
  })

  it("offers the clear row only for a set value, with its own words", () => {
    const { onCommit } = open({ value: "2026-12-20T12:00:00.000Z", clearLabel: "Clear due date" })
    fireEvent.click(screen.getByTestId("when-clear"))
    expect(onCommit).toHaveBeenCalledWith(null)
  })
})

describe("DateTimePicker, with a time", () => {
  const timed = { time: true, presets: true, confirmLabel: "Schedule" } as const

  it("lists the presets for the hour and commits the instant of the one tapped", () => {
    const { onCommit, onDone } = open(timed)
    for (const id of ["hour", "evening", "tomorrow", "monday"]) expect(screen.getByTestId(`when-preset-${id}`)).toBeTruthy()
    fireEvent.click(screen.getByTestId("when-preset-tomorrow"))
    expect(onCommit).toHaveBeenCalledWith(local(2026, 12, 10, 9, 0).toISOString())
    expect(onDone).toHaveBeenCalled()
    fireEvent.click(screen.getByTestId("when-preset-hour"))
    expect(onCommit).toHaveBeenLastCalledWith(local(2026, 12, 9, 11, 20).toISOString())
  })

  it("offers 1am and Midnight, saying which night, and commits the next 01:00", () => {
    const { onCommit, onDone } = open(timed)
    const row = screen.getByTestId("when-preset-1am")
    expect(row.textContent).toBe("1amThu 10 Dec, 01:00")
    expect(screen.getByTestId("when-preset-midnight").textContent).toBe("MidnightThu 10 Dec, 00:00")
    fireEvent.click(row)
    expect(onCommit).toHaveBeenCalledWith(local(2026, 12, 10, 1, 0).toISOString())
    expect(onDone).toHaveBeenCalled()
  })

  it("points 1am at today's 01:00 in the small hours, and at tomorrow's once it has come", () => {
    const { unmount } = render(<DateTimePicker value={null} onCommit={vi.fn()} onDone={vi.fn()} testPrefix="when" time presets now={() => local(2026, 12, 10, 0, 40)} />)
    expect(screen.getByTestId("when-preset-1am").textContent).toBe("1amThu 10 Dec, 01:00")
    unmount()
    render(<DateTimePicker value={null} onCommit={vi.fn()} onDone={vi.fn()} testPrefix="when" time presets now={() => local(2026, 12, 10, 1, 0)} />)
    expect(screen.getByTestId("when-preset-1am").textContent).toBe("1amFri 11 Dec, 01:00")
  })

  it("leaves 1am out when the due date falls before it", () => {
    open({ ...timed, max: local(2026, 12, 10, 0, 30).toISOString() })
    expect(screen.queryByTestId("when-preset-1am")).toBeNull()
    expect(screen.getByTestId("when-preset-midnight")).toBeTruthy()
  })

  it("hides This evening from 17:00", () => {
    open({ ...timed, now: () => local(2026, 12, 9, 17, 5) })
    expect(screen.queryByTestId("when-preset-evening")).toBeNull()
    expect(screen.getByTestId("when-preset-tomorrow")).toBeTruthy()
  })

  it("omits the presets unless asked for", () => {
    open({ time: true })
    expect(screen.queryByTestId("when-preset-hour")).toBeNull()
    expect(screen.getByTestId("when-time")).toBeTruthy()
  })

  it("opens on the next quarter hour an hour out, today", () => {
    open(timed)
    expect((screen.getByTestId("when-time") as HTMLInputElement).value).toBe("11:30")
    expect(screen.getByTestId("when-day-9").getAttribute("aria-pressed")).toBe("true")
  })

  it("commits the picked local day and typed time only on confirm", () => {
    const { onCommit, onDone } = open(timed)
    fireEvent.click(screen.getByTestId("when-day-16"))
    expect(onCommit).not.toHaveBeenCalled()
    fireEvent.change(screen.getByTestId("when-time"), { target: { value: "7:45" } })
    fireEvent.click(screen.getByTestId("when-confirm"))
    expect(onCommit).toHaveBeenCalledWith(local(2026, 12, 16, 7, 45).toISOString())
    expect(onDone).toHaveBeenCalled()
  })

  it("only ever commits an instant that names its zone, never a bare local date-time", () => {
    const zoned = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/
    const { onCommit } = open(timed)
    fireEvent.click(screen.getByTestId("when-preset-evening"))
    fireEvent.click(screen.getByTestId("when-day-16"))
    fireEvent.change(screen.getByTestId("when-time"), { target: { value: "7:45" } })
    fireEvent.click(screen.getByTestId("when-confirm"))
    expect(onCommit.mock.calls.length).toBe(2)
    for (const [at] of onCommit.mock.calls) expect(at).toMatch(zoned)
  })

  it("steps the time by 15 minutes and normalises a typed one on blur", () => {
    open(timed)
    const input = screen.getByTestId("when-time") as HTMLInputElement
    fireEvent.click(screen.getByTestId("when-time-up"))
    expect(input.value).toBe("11:45")
    fireEvent.click(screen.getByTestId("when-time-down"))
    fireEvent.click(screen.getByTestId("when-time-down"))
    expect(input.value).toBe("11:15")
    fireEvent.change(input, { target: { value: "930" } })
    fireEvent.blur(input)
    expect(input.value).toBe("09:30")
  })

  it("flags a time it cannot read and will not commit it", () => {
    const { onCommit } = open(timed)
    const input = screen.getByTestId("when-time") as HTMLInputElement
    fireEvent.change(input, { target: { value: "25:99" } })
    fireEvent.blur(input)
    expect(screen.getByRole("alert").textContent).toMatch(/like 09:30/)
    expect((screen.getByTestId("when-confirm") as HTMLButtonElement).disabled).toBe(true)
    fireEvent.keyDown(input, { key: "Enter" })
    expect(onCommit).not.toHaveBeenCalled()
  })

  it("refuses a time that has passed today, and disables the days before today", () => {
    const { onCommit } = open(timed)
    expect((screen.getByTestId("when-day-8") as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByTestId("when-day-9") as HTMLButtonElement).disabled).toBe(false)
    fireEvent.change(screen.getByTestId("when-time"), { target: { value: "09:00" } })
    expect(screen.getByRole("alert").textContent).toBe("That time has passed.")
    fireEvent.click(screen.getByTestId("when-confirm"))
    expect(onCommit).not.toHaveBeenCalled()
  })

  it("commits on Enter in the time field", () => {
    const { onCommit } = open(timed)
    const input = screen.getByTestId("when-time")
    fireEvent.change(input, { target: { value: "18:00" } })
    fireEvent.keyDown(input, { key: "Enter" })
    expect(onCommit).toHaveBeenCalledWith(local(2026, 12, 9, 18, 0).toISOString())
  })

  it("refuses a time after the latest allowed one and drops the presets past it", () => {
    open({ ...timed, max: local(2026, 12, 9, 12, 0).toISOString() })
    expect(screen.queryByTestId("when-preset-tomorrow")).toBeNull()
    expect(screen.getByTestId("when-preset-hour")).toBeTruthy()
    fireEvent.change(screen.getByTestId("when-time"), { target: { value: "13:00" } })
    expect(screen.getByRole("alert").textContent).toBe("That is after the due date.")
  })

  it("opens on the chosen instant when there is one", () => {
    open({ ...timed, value: local(2026, 12, 18, 14, 0).toISOString() })
    expect((screen.getByTestId("when-time") as HTMLInputElement).value).toBe("14:00")
    expect(screen.getByTestId("when-day-18").getAttribute("aria-pressed")).toBe("true")
  })

  it("judges a time that has passed against the clock at confirm, not at render", () => {
    let clock = local(2026, 12, 9, 10, 58)
    const { onCommit, onDone } = open({ time: true, confirmLabel: "Schedule", now: () => clock })
    fireEvent.change(screen.getByTestId("when-time"), { target: { value: "11:00" } })
    expect((screen.getByTestId("when-confirm") as HTMLButtonElement).disabled).toBe(false)
    clock = new Date(local(2026, 12, 9, 11, 0).getTime() + 30_000) // the picker sat open past the minute it named
    fireEvent.click(screen.getByTestId("when-confirm"))
    expect(onCommit).not.toHaveBeenCalled()
    expect(onDone).not.toHaveBeenCalled()
    expect(screen.getByRole("alert").textContent).toBe("That time has passed.")
    expect((screen.getByTestId("when-confirm") as HTMLButtonElement).disabled).toBe(true)
    // A different time starts clean.
    fireEvent.change(screen.getByTestId("when-time"), { target: { value: "11:30" } })
    expect(screen.queryByRole("alert")).toBeNull()
    fireEvent.click(screen.getByTestId("when-confirm"))
    expect(onCommit).toHaveBeenCalledWith(local(2026, 12, 9, 11, 30).toISOString())
  })

  it("judges Enter in the time field against the clock at that moment too", () => {
    let clock = local(2026, 12, 9, 10, 58)
    const { onCommit } = open({ time: true, now: () => clock })
    const input = screen.getByTestId("when-time")
    fireEvent.change(input, { target: { value: "11:00" } })
    clock = new Date(local(2026, 12, 9, 11, 0).getTime() + 30_000)
    fireEvent.keyDown(input, { key: "Enter" })
    expect(onCommit).not.toHaveBeenCalled()
  })

  it("gives a day 44px on a phone sheet", () => {
    open({ sheet: true, time: true })
    expect(screen.getByTestId("when-day-15").className).toMatch(/\bh-11\b/)
  })

  it("slides a popover left so it stays 8px inside the window's right edge", () => {
    const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
      return this.getAttribute("role") === "dialog"
        ? ({ top: 100, bottom: 500, left: 1134, right: 1448, width: 314, height: 400, x: 1134, y: 100, toJSON() {} } as DOMRect)
        : ({ top: 0, bottom: 900, left: 0, right: 1440, width: 1440, height: 900, x: 0, y: 0, toJSON() {} } as DOMRect)
    })
    const width = window.innerWidth
    Object.defineProperty(window, "innerWidth", { configurable: true, value: 1440 })
    try {
      render(<PickerPopover label="When" role="dialog" onClose={() => {}}><div /></PickerPopover>)
      // 1448 − (1440 − 8) = 16px over, so −6 − 16.
      expect(screen.getByRole("dialog").style.left).toBe("-22px")
    } finally {
      rect.mockRestore()
      Object.defineProperty(window, "innerWidth", { configurable: true, value: width })
    }
  })

  it("steps the time with ArrowUp and ArrowDown without the shell moving focus off the field", () => {
    render(
      <PickerPopover label="When" onClose={() => {}}>
        <DateTimePicker value={null} onCommit={() => {}} onDone={() => {}} testPrefix="when" now={() => NOW} time presets confirmLabel="Schedule" />
      </PickerPopover>,
    )
    const input = screen.getByTestId("when-time") as HTMLInputElement
    input.focus()
    expect(input.value).toBe("11:30")
    fireEvent.keyDown(input, { key: "ArrowUp" })
    fireEvent.keyDown(input, { key: "ArrowUp" })
    expect(input.value).toBe("12:00")
    expect(document.activeElement).toBe(input)
    fireEvent.keyDown(input, { key: "ArrowDown" })
    expect(input.value).toBe("11:45")
    expect(document.activeElement).toBe(input)
  })

  it("does not commit a quick choice that has gone by since the list was drawn", () => {
    let clock = local(2026, 12, 9, 16, 59)
    const { onCommit, onDone } = open({ ...timed, now: () => clock })
    expect(screen.getByTestId("when-preset-evening")).toBeTruthy()
    clock = new Date(local(2026, 12, 9, 18, 0).getTime() + 30_000) // it is evening now: This evening 18:00 is behind us
    fireEvent.click(screen.getByTestId("when-preset-evening"))
    expect(onCommit).not.toHaveBeenCalled()
    expect(onDone).not.toHaveBeenCalled()
    expect(screen.queryByTestId("when-preset-evening")).toBeNull()
  })
})

describe("DateTimePicker in a person's own time zone", () => {
  it("reads and writes the day and the time there", () => {
    const onCommit = vi.fn()
    render(<DateTimePicker value="2026-12-20T20:00:00.000Z" onCommit={onCommit} onDone={() => {}} testPrefix="when" now={() => new Date("2026-12-09T12:00:00Z")} time zone="Pacific/Auckland" />)
    expect((screen.getByTestId("when-time") as HTMLInputElement).value).toBe("09:00")
    expect(screen.getByTestId("when-day-21").getAttribute("aria-pressed")).toBe("true")
    expect((screen.getByTestId("when-day-9") as HTMLButtonElement).disabled).toBe(true) // it is the 10th there
    expect((screen.getByTestId("when-day-10") as HTMLButtonElement).disabled).toBe(false)
    fireEvent.click(screen.getByTestId("when-day-22"))
    fireEvent.click(screen.getByTestId("when-confirm"))
    expect(onCommit).toHaveBeenCalledWith("2026-12-21T20:00:00.000Z")
  })
})
