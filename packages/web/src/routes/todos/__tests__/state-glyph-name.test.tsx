import { render, screen, within } from "@testing-library/react"
import { describe, expect, it } from "vitest"
import type { WorkItemCompactWire, WorkItemStatusWire } from "@/lib/api"
import { StateCircle, StatusCircle } from "../state-glyph"
import { BoardCard } from "../board/card"

/* A state glyph says its state in words, not by colour alone (Hero contract: "state colours always come with an
 * icon or text"). Beside a label that already says it (a column's head), it stays out of the way. */

describe("a state glyph", () => {
  it.each([
    ["backlog", "To do"],
    ["executing", "In progress"],
    ["review", "In review"],
    ["done", "Done"],
    ["blocked", "Blocked"],
    ["cancelled", "Cancelled"],
  ] as const)("names the %s state as %s", (key, name) => {
    render(<StateCircle keyOf={key} />)
    expect(screen.getByRole("img", { name })).toBeTruthy()
  })

  it("names a work item's status the way the board does", () => {
    render(<StatusCircle status="in_review" />)
    expect(screen.getByRole("img", { name: "In review" })).toBeTruthy()
  })

  it("is hidden beside a label that already says the state", () => {
    const { container } = render(<StateCircle keyOf="done" decorative />)
    expect(screen.queryByRole("img")).toBeNull()
    expect(container.firstElementChild?.getAttribute("aria-hidden")).toBe("true")
  })
})

function compact(id: string, status: WorkItemStatusWire): WorkItemCompactWire {
  return {
    id, status, version: 1, title: `Item ${id}`, assignee: null, department: "platform", source: "human", sourceRef: null,
    createdBy: "operator", parentId: null, rootId: id, depth: 0, dueAt: null, labels: [], blocked: false,
    updatedAt: "2026-08-21T08:00:00.000Z", rank: null,
  }
}

describe("a board card's state glyph", () => {
  it("says a blocked card is blocked, though it sits in the In progress column", () => {
    render(
      <BoardCard item={compact("ACM-3", "blocked")} byName={new Map()} expanded={false} onToggleTree={() => {}} onOpen={() => {}} onOpenChild={() => {}} onAddSubTask={() => {}} />,
    )
    expect(within(screen.getByTestId("board-card-ACM-3")).getByRole("img", { name: "Blocked" })).toBeTruthy()
  })
})
