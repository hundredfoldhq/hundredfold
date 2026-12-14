import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import axe from "axe-core"
import { readFileSync } from "node:fs"
import { resolve } from "node:path"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { WorkItemCompactWire, WorkItemListWire, WorkItemStatusWire, WorkItemTreeWire } from "@/lib/api"
import { titleOf } from "@/test/board-card"
import { BoardCard } from "../board/card"
import { clearBoardScrollCache } from "../board/board-route"
import TodoBoardPage from "../board/board-page"

/* A card that is a button holding buttons is announced as one control whose inside cannot be reached: axe calls it
 * `nested-interactive`. The card is a plain container; its title is the one primary control, stretched over the card,
 * and the keep pin, the "Move to…" menu and the roll-up are siblings of it. */

vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { employeeOverrides: {} } }) }))
vi.mock("@/components/ui/employee-avatar", () => ({
  EmployeeAvatar: ({ name }: { name: string }) => <span data-testid={`avatar-${name}`} />,
}))

const listWorkItems = vi.fn()
const getWorkItemTrees = vi.fn()

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      listWorkItems: (...args: unknown[]) => listWorkItems(...args),
      getWorkItemTrees: (...args: unknown[]) => getWorkItemTrees(...args),
      getWorkItemTree: vi.fn().mockRejectedValue(new Error("no tree")),
      getWorkItem: vi.fn().mockRejectedValue(Object.assign(new Error("nf"), { status: 404 })),
      getWorkItems: vi.fn().mockResolvedValue({ workItems: [] }),
      getDepartments: vi.fn().mockResolvedValue({ departments: [] }),
      getOrg: vi.fn().mockResolvedValue({ departments: [], employees: [] }),
      setWorkItemKept: vi.fn(),
      setWorkItemStatus: vi.fn(),
      updateWorkItem: vi.fn(),
      createWorkItem: vi.fn(),
      assignWorkItem: vi.fn(),
    },
  }
})

function compact(id: string, status: WorkItemStatusWire, over: Partial<WorkItemCompactWire> = {}): WorkItemCompactWire {
  return {
    id,
    version: 3,
    title: `Item ${id}`,
    status,
    assignee: "scout",
    department: "platform",
    source: "human",
    sourceRef: null,
    createdBy: "operator",
    parentId: null,
    rootId: id,
    depth: 0,
    dueAt: null,
    labels: [],
    blocked: false,
    updatedAt: "2026-07-23T08:00:00.000Z",
    rank: null,
    ...over,
  }
}

function tree(id: string, status: WorkItemStatusWire): WorkItemTreeWire {
  const child = (childId: string, childStatus: WorkItemStatusWire) => ({
    id: childId, version: 3, title: `Item ${childId}`, status: childStatus, department: "platform", assignee: "scout", priority: 2,
    rank: null, source: "human", sourceRef: null, rounds: 0, budgetUsd: null, createdAt: "2026-07-23T08:00:00.000Z",
    updatedAt: "2026-07-23T08:00:00.000Z", closedAt: null, children: [],
  })
  return {
    root: { ...child(id, status), children: [child(`${id}-a`, "done"), child(`${id}-b`, "executing")] },
    totals: { [status]: 1, done: 1, executing: 1 },
    spendUsd: 1.5,
  } as unknown as WorkItemTreeWire
}

async function nestedInteractive(container: HTMLElement) {
  const results = await axe.run(container, { runOnly: { type: "rule", values: ["nested-interactive"] } })
  return results.violations.flatMap((v) => v.nodes.map((n) => n.target.join(" ")))
}

describe("a board card holds no interactive control inside another", () => {
  it("a card with every control on it: the title, the pin, the move menu, the roll-up, an open tray", async () => {
    const item = compact("TSK-1", "executing", { kept: true, sprint: { id: "spr_1", name: "Live", status: "active" } })
    const { container } = render(
      <BoardCard
        item={item}
        enrichment={{ tree: tree("TSK-1", "executing") }}
        byName={new Map()}
        expanded
        onToggleTree={() => {}}
        onOpen={() => {}}
        onOpenChild={() => {}}
        onAddSubTask={() => {}}
        onKeep={() => {}}
        onMove={() => {}}
        onViewAsBoard={() => {}}
        onLiftPointerDown={() => {}}
      />,
    )
    // Every control the card can carry is on this one, or the assertion proves nothing.
    expect(screen.getByTestId("keep-toggle-TSK-1")).toBeTruthy()
    expect(screen.getByTestId("board-move-TSK-1")).toBeTruthy()
    expect(screen.getByTestId("board-rollup-TSK-1")).toBeTruthy()
    expect(screen.getByTestId("tree-row-TSK-1-a")).toBeTruthy()
    expect(await nestedInteractive(container)).toEqual([])
  })

  it("the routed board: every card on every column", async () => {
    const rows: Partial<Record<WorkItemStatusWire, WorkItemCompactWire[]>> = {
      backlog: [compact("TSK-1", "backlog"), compact("TSK-2", "backlog", { kept: true })],
      executing: [compact("TSK-3", "executing")],
      in_review: [compact("TSK-4", "in_review")],
    }
    listWorkItems.mockImplementation((params: { status?: WorkItemStatusWire }): Promise<WorkItemListWire> => {
      const items = rows[params.status!] ?? []
      return Promise.resolve({ workItems: items, total: items.length, nextOffset: null })
    })
    getWorkItemTrees.mockImplementation((ids: string[]) =>
      Promise.resolve({ trees: Object.fromEntries(ids.map((id) => [id, tree(id, "executing")])) }),
    )
    const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
    const { container } = render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/todos/b/platform"]}>
          <Routes>
            <Route path="/todos/b/:board" element={<TodoBoardPage />} />
          </Routes>
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const column = await screen.findByTestId("board-column-backlog")
    await waitFor(() => expect(within(column).getAllByTestId(/^board-rollup-/)).toHaveLength(2))
    expect(container.querySelectorAll("[data-board-card]")).toHaveLength(4)
    expect(await nestedInteractive(container)).toEqual([])
  })
})

describe("the card's keyboard model", () => {
  const item = compact("TSK-1", "executing", { kept: true })
  const renderFull = (over: Partial<React.ComponentProps<typeof BoardCard>> = {}) => {
    const onOpen = vi.fn()
    const view = render(
      <BoardCard
        item={item}
        enrichment={{ tree: tree("TSK-1", "executing") }}
        byName={new Map()}
        expanded={false}
        onToggleTree={() => {}}
        onOpen={onOpen}
        onOpenChild={() => {}}
        onKeep={() => {}}
        onMove={() => {}}
        {...over}
      />,
    )
    return { ...view, onOpen, card: screen.getByTestId("board-card-TSK-1") }
  }

  it("the card is a container: no role, no tab stop, and the title is the only control that opens it", () => {
    const { card } = renderFull()
    expect(card.getAttribute("role")).toBeNull()
    expect(card.hasAttribute("tabindex")).toBe(false)
    const title = titleOf(card)
    expect(title.tagName).toBe("BUTTON")
    expect(title.getAttribute("aria-label")).toBe("TSK-1 Item TSK-1")
    // The other controls are the title's siblings, never inside it.
    for (const id of ["keep-toggle-TSK-1", "board-move-TSK-1", "board-rollup-TSK-1"]) {
      const control = screen.getByTestId(id)
      expect(title.contains(control)).toBe(false)
      expect(control.closest("button, [role=button]")).toBe(control)
    }
  })

  it("stretches the title over the whole card and raises the other controls above it", () => {
    const { card } = renderFull()
    expect(titleOf(card).className).toContain("after:absolute")
    expect(titleOf(card).className).toContain("after:inset-0")
    // Positioned: the card is the stretch's containing block. Not the title: its own overflow must not clip it.
    expect(card.className).toMatch(/(^|\s)relative(\s|$)/)
    expect(titleOf(card).className).not.toMatch(/(^|\s)(relative|overflow-hidden)(\s|$)/)
    for (const id of ["keep-toggle-TSK-1", "board-move-TSK-1", "board-rollup-TSK-1"]) {
      expect(screen.getByTestId(id).className).toContain("z-[1]")
    }
  })

  it("each control has its own focus stop, in order: the pin, the move menu, the title, the roll-up", async () => {
    const user = userEvent.setup()
    renderFull()
    const order = ["keep-toggle-TSK-1", "board-move-TSK-1", "board-card-open-TSK-1", "board-rollup-TSK-1"]
    await user.tab()
    for (const id of order) {
      expect(document.activeElement).toBe(screen.getByTestId(id))
      await user.tab()
    }
  })

  it("Enter and Space on the focused title open the Todo, once each", async () => {
    const user = userEvent.setup()
    const { card, onOpen } = renderFull()
    titleOf(card).focus()
    await user.keyboard("{Enter}")
    expect(onOpen).toHaveBeenCalledTimes(1)
    await user.keyboard(" ")
    expect(onOpen).toHaveBeenCalledTimes(2)
    expect(onOpen).toHaveBeenLastCalledWith("TSK-1", item)
  })

  it("a click on the title opens it; a click on the pin, the move menu or the roll-up does not", () => {
    const onToggleTree = vi.fn()
    const { card, onOpen } = renderFull({ onToggleTree })
    fireEvent.click(titleOf(card))
    expect(onOpen).toHaveBeenCalledTimes(1)
    fireEvent.click(screen.getByTestId("keep-toggle-TSK-1"))
    fireEvent.click(screen.getByTestId("board-move-TSK-1"))
    fireEvent.click(screen.getByTestId("board-rollup-TSK-1"))
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(onToggleTree).toHaveBeenCalledWith("TSK-1")
  })

  it("a click on a passive child (a titled circle or chip, raised for its tooltip) opens the Todo, once", () => {
    const { card, onOpen } = renderFull({ item: compact("TSK-1", "executing", { sprint: { id: "spr_1", name: "Live", status: "active" } }) })
    const sprint = within(card).getByTestId("board-sprint-TSK-1")
    expect(sprint.getAttribute("title")).toBe("Sprint: Live")
    fireEvent.click(sprint)
    expect(onOpen).toHaveBeenCalledTimes(1)
    fireEvent.click(within(card).getByTestId("agent-circle"))
    expect(onOpen).toHaveBeenCalledTimes(2)
    // Not a second open: the title's own click bubbles to the card, which leaves it be.
    fireEvent.click(titleOf(card))
    expect(onOpen).toHaveBeenCalledTimes(3)
  })

  it("keeps every tooltip reachable: globals.css raises each titled child of a card above the stretched layer", () => {
    const css = readFileSync(resolve(__dirname, "../../globals.css"), "utf8")
    const rule = css.match(/\[data-board-card\] \[title\]:not\(button\)\s*\{([^}]*)\}/)
    expect(rule?.[1]).toMatch(/position:\s*relative/)
    expect(rule?.[1]).toMatch(/z-index:\s*1\b/)
  })

  it("a press on the card reaches the drag, and the lifted copy has no title control to focus", () => {
    const onLiftPointerDown = vi.fn()
    const { card } = renderFull({ onLiftPointerDown })
    fireEvent.pointerDown(titleOf(card))
    expect(onLiftPointerDown).toHaveBeenCalledTimes(1)
    cleanup()
    const ghost = renderFull({ ghost: true })
    expect(ghost.card.querySelector("[data-board-card-open]")).toBeNull()
  })
})

beforeEach(() => {
  vi.clearAllMocks()
  clearBoardScrollCache()
  sessionStorage.clear()
})
