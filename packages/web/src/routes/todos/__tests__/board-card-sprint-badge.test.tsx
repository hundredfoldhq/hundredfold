import { render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import type { WorkItemCompactWire, WorkItemTreeWire } from "@/lib/api"
import { BoardCard } from "../board/card"

/* The sprint badge on a board card's metadata row, beside the sub-Todo count. */

vi.mock("@/components/ui/employee-avatar", () => ({
  EmployeeAvatar: ({ name }: { name: string }) => <span data-testid={`avatar-${name}`} />,
}))

function compact(over: Partial<WorkItemCompactWire> = {}): WorkItemCompactWire {
  return {
    id: "TSK-7",
    version: 3,
    title: "Ship the parser",
    status: "executing",
    assignee: null,
    department: "platform",
    source: "human",
    sourceRef: null,
    createdBy: "operator",
    parentId: null,
    rootId: "TSK-7",
    depth: 0,
    dueAt: null,
    labels: [],
    blocked: false,
    updatedAt: "2026-08-21T08:00:00.000Z",
    rank: null,
    ...over,
  }
}

function tree(totals: WorkItemTreeWire["totals"]): WorkItemTreeWire {
  return {
    root: {
      id: "TSK-7",
      version: 3,
      title: "Ship the parser",
      body: "",
      status: "executing",
      department: "platform",
      assignee: null,
      priority: 2,
      rank: null,
      source: "human",
      sourceRef: null,
      rounds: 0,
      budgetUsd: null,
      createdBy: "operator",
      parentId: null,
      rootId: "TSK-7",
      depth: 0,
      dueAt: null,
      createdAt: "2026-08-21T08:00:00.000Z",
      updatedAt: "2026-08-21T08:00:00.000Z",
      closedAt: null,
      children: [],
    },
    totals,
    spendUsd: 0,
  } as unknown as WorkItemTreeWire
}

function renderCard(item: WorkItemCompactWire, totals?: WorkItemTreeWire["totals"], flat = false) {
  render(
    <BoardCard
      item={item}
      enrichment={totals ? { tree: tree(totals) } : undefined}
      byName={new Map()}
      expanded={false}
      flat={flat}
      onToggleTree={() => {}}
      onOpen={() => {}}
      onOpenChild={() => {}}
    />,
  )
  return screen.getByTestId("board-card-TSK-7")
}

const SPRINT = { id: "spr_1", name: "Sprint 12", status: "active" as const }

describe("the sprint badge on the card", () => {
  it("shows the sprint's name in the roll-up's row, after the sub-Todo count", () => {
    const card = renderCard(compact({ sprint: SPRINT }), { executing: 2, done: 1 })
    const badge = screen.getByTestId("board-sprint-TSK-7")
    const rollup = screen.getByTestId("board-rollup-TSK-7")
    expect(badge.textContent).toBe("Sprint 12")
    expect(badge.parentElement).toBe(rollup.parentElement)
    expect(card.children[2]).toBe(badge.parentElement)
    expect(rollup.compareDocumentPosition(badge) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it("shows nothing for a Todo with no sprint, whether the field is null or absent", () => {
    renderCard(compact({ sprint: null }), { executing: 1, done: 1 })
    expect(screen.queryByTestId("board-sprint-TSK-7")).toBeNull()
    expect(screen.queryByText(/no sprint/i)).toBeNull()
  })

  it("shows nothing when an older gateway omits the field", () => {
    renderCard(compact())
    expect(screen.queryByTestId("board-sprint-TSK-7")).toBeNull()
  })

  it("truncates a long name, keeps the full name in the title, and lets the roll-up keep its width", () => {
    const name = "Quarterly platform hardening and observability sprint, second half"
    renderCard(compact({ sprint: { ...SPRINT, name } }), { executing: 2, done: 1 })
    const badge = screen.getByTestId("board-sprint-TSK-7")
    expect(badge.getAttribute("title")).toBe(`Sprint: ${name}`)
    expect(badge.className).toContain("min-w-0")
    expect(badge.className).not.toContain("flex-none")
    expect(badge.querySelector(".truncate")?.textContent).toBe(name)
    expect(screen.getByTestId("board-rollup-TSK-7").className).toContain("flex-none")
  })

  it("keeps the count right with no children, one child and many, with the badge alongside", () => {
    const item = compact({ sprint: SPRINT })
    const none = renderCard(item)
    expect(screen.queryByTestId("board-rollup-TSK-7")).toBeNull()
    expect(screen.getByTestId("board-sprint-TSK-7")).toBeTruthy()
    expect(none.children).toHaveLength(4)
  })

  it.each([
    ["one child", { executing: 1, backlog: 1 }, "0/1"],
    ["many children", { executing: 1, backlog: 3, done: 2 }, "2/5"],
  ])("renders %s as %s beside the badge", (_name, totals, text) => {
    renderCard(compact({ sprint: SPRINT }), totals)
    expect(screen.getByTestId("board-rollup-TSK-7").textContent).toBe(text)
    expect(screen.getByTestId("board-sprint-TSK-7").textContent).toBe("Sprint 12")
  })

  it("also shows on a flattened sub-board, where the roll-up is a plain count", () => {
    renderCard(compact({ sprint: SPRINT }), { executing: 1, done: 1 }, true)
    expect(screen.getByTestId("board-rollup-TSK-7").tagName).toBe("SPAN")
    expect(screen.getByTestId("board-sprint-TSK-7").textContent).toBe("Sprint 12")
  })
})
