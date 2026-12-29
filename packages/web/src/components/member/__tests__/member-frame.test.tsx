import { render, screen, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({ calendarEnabled: true, memoryEnabled: false, boards: ["ops"] }))
vi.mock("@/hooks/use-features", () => ({ useFeatures: () => ({ data: { calendarEnabled: state.calendarEnabled, memoryEnabled: state.memoryEnabled } }) }))
vi.mock("@/hooks/use-principal", () => ({ useMember: () => ({ user: { displayName: "Mia", email: "mia@example.test" }, boards: [] }) }))
vi.mock("@/hooks/use-member-boards", () => ({
  useMemberBoards: () => ({ data: state.boards.map((department) => ({ department, role: "viewer", displayName: department })) }),
  memberBoardTitle: (board: { displayName: string }) => board.displayName,
}))
vi.mock("../account-menu", () => ({ AccountMenu: () => null }))

import { MemberFrame } from "../member-frame"

const open = (at = "/todos/b/ops") => render(<MemoryRouter initialEntries={[at]}><MemberFrame>page</MemberFrame></MemoryRouter>)
const boards = () => within(screen.getByRole("navigation", { name: "Boards" })).queryAllByRole("link").map((link) => link.textContent)

beforeEach(() => Object.assign(state, { calendarEnabled: true, memoryEnabled: false, boards: ["ops"] }))

describe("the member's header", () => {
  it("links to their calendar, with their board beside it to come back to", () => {
    open("/calendar")
    const link = screen.getByRole("link", { name: "Calendar" })
    expect(link.getAttribute("href")).toBe("/calendar")
    expect(link.getAttribute("aria-current")).toBe("page")
    expect(boards()).toEqual(["ops"])
  })

  it("is as it was where the calendar is off: no link, and no switcher for a single board", () => {
    state.calendarEnabled = false
    open()
    expect(screen.queryByRole("link", { name: "Calendar" })).toBeNull()
    expect(boards()).toEqual([])
    state.boards = ["ops", "design"]
    open()
    expect(within(screen.getAllByRole("navigation", { name: "Boards" })[1]!).getAllByRole("link")).toHaveLength(2)
  })

  it("links to their memory beside the calendar while memory is on, and not otherwise", () => {
    open()
    expect(screen.queryByRole("link", { name: "Memory" })).toBeNull()
    Object.assign(state, { calendarEnabled: false, memoryEnabled: true })
    open("/memory")
    const link = screen.getByRole("link", { name: "Memory" })
    expect([link.getAttribute("href"), link.getAttribute("aria-current")]).toEqual(["/memory", "page"])
  })
})
