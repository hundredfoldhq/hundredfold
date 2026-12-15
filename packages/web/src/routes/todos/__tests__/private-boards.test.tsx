import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { afterEach, describe, expect, it, vi } from "vitest"
import type { DepartmentRowWire } from "@/lib/department-api"
import { BoardMoveCancelled, confirmingPrivateMove } from "@/lib/private-board-move-confirm"
import { BoardSwitcher } from "../board/board-switcher"
import { BoardPrivacySwitch } from "../board/board-privacy"
import { PrivateBoardMoveHost } from "../private-board-move-host"

/* Private boards in the Todos surfaces (FR-073, FR-075, FR-076): the personal board listed apart, the badge, "New
 * board", the header's switch and the two confirmations. */

const api = vi.hoisted(() => ({
  personal: vi.fn(async () => ({ department: "personal" })),
  create: vi.fn(async (name: string) => ({ department: "side", name })),
  setPrivate: vi.fn(async (slug: string, isPrivate: boolean) => ({ department: slug, private: isPrivate })),
}))
vi.mock("@/lib/board-api", () => ({ boardApi: api }))
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { listWorkItems: vi.fn(async () => ({ workItems: [], totals: {} })) } }
})

afterEach(() => vi.clearAllMocks())

const row = (slug: string, more: Partial<DepartmentRowWire> = {}): DepartmentRowWire =>
  ({ slug, prefix: slug.slice(0, 3).toUpperCase(), createdAt: "", todoCount: 0, ...more }) as DepartmentRowWire

function wrap(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={["/todos/b/everything"]}>{node}</MemoryRouter>
    </QueryClientProvider>,
  )
}

async function openSwitcher(departments: DepartmentRowWire[]) {
  wrap(<BoardSwitcher board={{ kind: "everything" }} title="Everything" departments={departments} attentionCount={0} />)
  const trigger = await screen.findByTestId("board-switcher")
  fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" })
  fireEvent.click(trigger)
  await screen.findByTestId("board-personal")
}

const rows = () =>
  Array.from(document.querySelectorAll("[data-testid^='board-menu-'], [data-testid='board-personal'], [data-testid='board-new'], [data-slot='dropdown-menu-label']"))
    .map((el) => el.getAttribute("data-testid") ?? el.textContent?.trim())

describe("the board switcher", () => {
  it("lists the personal board apart, groups the reader's private boards, and marks the private ones", async () => {
    await openSwitcher([
      row("mine", { personal: true, private: true, owned: true }),
      row("platform"),
      row("kitchen", { private: true, owned: true }),
      row("sealed", { private: true }),
    ])

    expect(rows()).toEqual([
      "Your personal board", "board-personal",
      "Boards", "board-menu-attention", "board-menu-everything", "board-menu-platform", "board-menu-sealed",
      "Yours", "board-menu-kitchen", "board-new",
    ])
    const badged = (testId: string) => screen.getByTestId(testId).querySelector("[data-testid='private-badge']") !== null
    expect([badged("board-personal"), badged("board-menu-kitchen"), badged("board-menu-sealed"), badged("board-menu-platform")])
      .toEqual([true, true, true, false])
  })

  it("makes the personal board the first time it is picked", async () => {
    await openSwitcher([row("platform")])
    fireEvent.click(screen.getByTestId("board-personal"))
    await waitFor(() => expect(api.personal).toHaveBeenCalledTimes(1))
  })

  it("makes a board of one's own from a name", async () => {
    await openSwitcher([row("platform")])
    fireEvent.click(screen.getByTestId("board-new"))
    fireEvent.change(await screen.findByTestId("new-board-name"), { target: { value: "  Side project " } })
    fireEvent.click(screen.getByTestId("new-board-submit"))
    await waitFor(() => expect(api.create).toHaveBeenCalledWith("Side project"))
  })
})

describe("the private switch", () => {
  const toggle = () => screen.queryByRole("switch", { name: "Private board" })

  it("makes a board private at once, and asks before making it not private", async () => {
    wrap(<BoardPrivacySwitch department={row("platform")} />)
    fireEvent.click(toggle()!)
    await waitFor(() => expect(api.setPrivate).toHaveBeenCalledWith("platform", true, false))
  })

  it("turns a private board public only once confirmed", async () => {
    wrap(<BoardPrivacySwitch department={row("kitchen", { private: true, owned: true, todoCount: 6 })} />)
    fireEvent.click(toggle()!)
    const dialog = await screen.findByTestId("board-public-dialog")
    expect(dialog.textContent).toContain("Make Kitchen visible to everyone?")
    expect(dialog.textContent).toContain("Its 6 Todos and their comments")
    expect(api.setPrivate).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTestId("board-public-confirm"))
    await waitFor(() => expect(api.setPrivate).toHaveBeenCalledWith("kitchen", false, true))
  })

  it.each([[1, "Its 1 Todo and its comments will show"], [0, "Its Todos and their comments will show"]])("says what will show of a board with %i Todos", async (todoCount, words) => {
    wrap(<BoardPrivacySwitch department={row("kitchen", { private: true, owned: true, todoCount })} />)
    fireEvent.click(toggle()!)
    expect((await screen.findByTestId("board-public-dialog")).textContent).toContain(words)
  })

  it("is not offered on a personal board, or on a private board that is someone else's", () => {
    wrap(
      <>
        <BoardPrivacySwitch department={row("mine", { personal: true, private: true, owned: true })} />
        <BoardPrivacySwitch department={row("sealed", { private: true })} />
      </>,
    )
    expect(toggle()).toBeNull()
  })
})

describe("a move off a private board", () => {
  const refusal = Object.assign(new Error("refused"), { code: "private_board_move" })
  const write = () => vi.fn(async (confirm: boolean) => { if (!confirm) throw refusal; return "moved" })

  it("asks once, and sends it again with the confirmation", async () => {
    wrap(<PrivateBoardMoveHost />)
    const run = write()
    const result = confirmingPrivateMove(run)
    fireEvent.click(await screen.findByTestId("private-move-confirm"))
    await expect(result).resolves.toBe("moved")
    expect(run.mock.calls).toEqual([[false], [true]])
  })

  it("moves nothing when declined", async () => {
    wrap(<PrivateBoardMoveHost />)
    const run = write()
    const result = confirmingPrivateMove(run).catch((error) => error)
    fireEvent.click(await screen.findByTestId("private-move-cancel"))
    expect(await result).toBeInstanceOf(BoardMoveCancelled)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it("leaves every other failure alone", async () => {
    const run = vi.fn(async () => { throw new Error("sprint refused") })
    await expect(confirmingPrivateMove(run)).rejects.toThrow("sprint refused")
    expect(run).toHaveBeenCalledTimes(1)
  })
})
