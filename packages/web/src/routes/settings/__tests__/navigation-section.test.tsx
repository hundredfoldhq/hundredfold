import { act, fireEvent, render, screen, within } from "@testing-library/react"
import { useState } from "react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { NavigationSection } from "../navigation-section"
import type { NavigationOrder } from "@/lib/nav-order"

vi.mock("@/hooks/use-features", () => ({ useFeatures: () => ({ data: { notesEnabled: false, calendarEnabled: true }, isPending: false }) }))

const written = vi.fn()

function Harness({ initial = {} }: { initial?: NavigationOrder }) {
  const [navigation, setNavigation] = useState<Record<string, unknown>>({ ...initial })
  return (
    <NavigationSection
      navigation={navigation}
      onChange={(path, value) => {
        written(path, value)
        setNavigation((now) => ({ ...now, [path[1]]: value }))
      }}
    />
  )
}

const list = (name: string) => screen.getByRole("list", { name })
const rows = (name: string) => within(list(name)).getAllByRole("listitem").map((row) => row.getAttribute("data-nav-row"))

beforeEach(() => {
  written.mockReset()
})

describe("the navigation editor", () => {
  it("shows today's order when config holds no lists, with nothing to reset", () => {
    render(<Harness />)
    expect(rows("sidebar").slice(0, 4)).toEqual(["chat", "consoles", "calendar", "todos"])
    expect(rows("bottom bar")).toEqual(["chat", "todos", "calendar"])
    expect(rows("More screen")[0]).toBe("consoles")
    expect(screen.queryByRole("button", { name: /to the default order/ })).toBeNull()
  })

  it("moves a row with its buttons, writes the list, and keeps focus on the moved row", () => {
    render(<Harness />)
    fireEvent.click(screen.getByRole("button", { name: "Move Todos up in the sidebar" }))
    expect(written).toHaveBeenLastCalledWith(["navigation", "sidebar"], expect.arrayContaining(["chat", "consoles", "todos", "calendar"]))
    expect(rows("sidebar").slice(0, 4)).toEqual(["chat", "consoles", "todos", "calendar"])
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Move Todos up in the sidebar")
  })

  it("keeps an app that is not installed where it was through a reorder", () => {
    render(<Harness initial={{ sidebar: ["chat", "app:meal-prep", "todos"] }} />)
    fireEvent.click(screen.getByRole("button", { name: "Move Todos up in the sidebar" }))
    expect(written.mock.lastCall?.[1].slice(0, 3)).toEqual(["todos", "chat", "app:meal-prep"])
  })

  it("pins a fifth item and says it shows on More, and unpins one", () => {
    render(<Harness />)
    const add = screen.getByRole("combobox", { name: "Add to the bottom bar" })
    fireEvent.change(add, { target: { value: "org" } })
    expect(written).toHaveBeenLastCalledWith(["navigation", "bottomBar"], ["chat", "todos", "calendar", "org"])
    fireEvent.change(add, { target: { value: "cron" } })
    expect(rows("bottom bar")).toEqual(["chat", "todos", "calendar", "org", "cron"])
    const fifth = within(list("bottom bar")).getAllByRole("listitem")[4]
    expect(fifth.textContent).toContain("on More")
    expect(rows("More screen")).toContain("cron")
    expect(rows("More screen")).not.toContain("org")

    fireEvent.click(screen.getByRole("button", { name: "Remove Chat from the bottom bar" }))
    expect(written).toHaveBeenLastCalledWith(["navigation", "bottomBar"], ["todos", "calendar", "org", "cron"])
  })

  it("does not let the last item leave the bar", () => {
    render(<Harness initial={{ bottomBar: ["chat"] }} />)
    expect((screen.getByRole("button", { name: "Remove Chat from the bottom bar" }) as HTMLButtonElement).disabled).toBe(true)
  })

  it("takes a list out of config to go back to the default order", () => {
    render(<Harness initial={{ more: ["skills"] }} />)
    expect(rows("More screen")[0]).toBe("skills")
    fireEvent.click(screen.getByRole("button", { name: "Reset the More screen to the default order" }))
    expect(written).toHaveBeenLastCalledWith(["navigation", "more"], null)
    expect(rows("More screen")[0]).toBe("consoles")
  })

  it("reorders by dragging a row's grip", async () => {
    render(<Harness />)
    const barRows = within(list("bottom bar")).getAllByRole("listitem")
    barRows.forEach((row, index) => {
      vi.spyOn(row, "getBoundingClientRect").mockReturnValue({ top: index * 44, height: 40 } as DOMRect)
    })
    const pointer = (type: string, y: number) => new MouseEvent(type, { bubbles: true, cancelable: true, clientX: 10, clientY: y })
    fireEvent.pointerDown(barRows[0].querySelector("[data-nav-grip]")!, { button: 0, clientX: 10, clientY: 10, pointerType: "touch" })
    await act(async () => { window.dispatchEvent(pointer("pointermove", 70)) })
    await act(async () => { window.dispatchEvent(pointer("pointerup", 70)) })
    expect(written).toHaveBeenLastCalledWith(["navigation", "bottomBar"], ["todos", "chat", "calendar"])
  })
})
