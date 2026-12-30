import { render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it, vi } from "vitest"
import type { OrderEnd } from "@/lib/orders"
import type { PlannedWire, TodoScheduleWire } from "@/lib/todo-schedule-api"
import { PlannedLine } from "../schedule/planned-line"

const ends: OrderEnd[] = [
  { type: "todo", id: "TSK-7", title: "Write", status: "backlog" },
  { type: "todo", id: "TSK-9", title: "Check", status: "done" },
  { type: "series", id: "ser_warm", title: "Warm-up" },
]

function line(planned: PlannedWire) {
  const view = { owner: "@operator", planned, orders: { after: ends.map((earlier, index) => ({ id: `ord_${index}`, kind: "after", state: "counts", earlier })), before: [], held: false } }
  render(<MemoryRouter><PlannedLine view={view as unknown as TodoScheduleWire} schedule={{ undo: null, saving: false, save: vi.fn() } as never} editable={false} /></MemoryRouter>)
}

describe("a Planned line that is waiting", () => {
  it("has the way to what it says it waits for, and to nothing else", () => {
    line({ state: "not_scheduled", why: "waiting_for_order", text: "waiting for TSK-7 Write, Warm-up" })
    expect(screen.getAllByRole("link").map((link) => [link.textContent, link.getAttribute("aria-label")])).toEqual([
      ["Open TSK-7", "Open TSK-7 Write"], ["Open the repeat", "Open the repeat Warm-up"],
    ])
  })

  it("has none for one the reader can't open", () => {
    line({ state: "not_scheduled", why: "waiting_for_order", text: "waiting for a Todo you can't open" })
    expect(screen.queryByRole("link")).toBeNull()
  })

  it("has it for what is left of one that is partly placed", () => {
    line({ state: "planned", timeZone: "UTC", atFixedTime: false, removable: 0, blocks: [{ id: "wb_1", start: "2026-03-06T09:00:00.000Z", end: "2026-03-06T10:00:00.000Z", pinned: true, fixed: false, doneMin: 0 }], rest: { min: 30, why: "waiting_for_order", text: "waiting for TSK-7 Write" } })
    expect(screen.getByRole("link", { name: "Open TSK-7 Write" }).getAttribute("href")).toBe("/todos/TSK-7")
  })
})

describe("a Planned line that names one Todo inside another's name", () => {
  const todo = (id: string, title: string): OrderEnd => ({ type: "todo", id, title, status: "backlog" })
  const links = () => screen.queryAllByRole("link").map((link) => link.textContent)
  const waiting = (text: string, list: Array<[OrderEnd, string]>) => {
    const after = list.map(([earlier, state], index) => ({ id: `ord_${index}`, kind: "after", state, earlier }))
    const view = { owner: "@operator", planned: { state: "not_scheduled", why: "waiting_for_order", text }, orders: { after, before: [], held: false } }
    render(<MemoryRouter><PlannedLine view={view as unknown as TodoScheduleWire} schedule={{ undo: null, saving: false, save: vi.fn() } as never} editable={false} /></MemoryRouter>)
  }

  it("has the way to the longer one only", () => {
    waiting("waiting for TSK-7 Report draft", [[{ type: "series", id: "ser_report", title: "Report" }, "counts"], [todo("TSK-7", "Report draft"), "counts"]])
    expect(links()).toEqual(["Open TSK-7"])
  })

  it("has none to one that nothing waits for any more", () => {
    waiting("waiting for TSK-7 Write", [[todo("TSK-7", "Write"), "counts"], [{ type: "series", id: "ser_w", title: "Write" }, "set_aside"]])
    expect(links()).toEqual(["Open TSK-7"])
  })
})
