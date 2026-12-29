import { render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import type { WorkItemCompactWire } from "@/lib/api"

/* A board member is never sent a Todo's auto-dispatch state (their Todos are all created with it off), so the card
 * must draw neither mark for them: a play glyph there would claim the opposite of what is true. */

vi.mock("@/components/ui/employee-avatar", () => ({
  EmployeeAvatar: ({ name }: { name: string }) => <span data-testid={`avatar-${name}`} />,
}))
vi.mock("@/hooks/use-principal", async (importActual) => {
  const actual = await importActual<typeof import("@/hooks/use-principal")>()
  return { ...actual, useMember: () => ({ user: { id: "usr_me", email: "me@example.test", displayName: "Me" }, boards: [] }) }
})

import { BoardCard } from "../board/card"

const item: WorkItemCompactWire = {
  id: "TSK-1",
  version: 1,
  title: "A Todo",
  status: "backlog",
  assignee: null,
  department: "platform",
  source: "human",
  sourceRef: null,
  createdBy: "operator",
  parentId: null,
  rootId: "TSK-1",
  depth: 0,
  dueAt: null,
  labels: [],
  blocked: false,
  updatedAt: "2026-08-21T08:00:00.000Z",
  rank: null,
}

describe("the card for a board member", () => {
  it("draws no auto-dispatch mark, whatever the field says", () => {
    render(<BoardCard item={item} byName={new Map()} expanded={false} onToggleTree={() => {}} onOpen={() => {}} onOpenChild={() => {}} />)
    const card = screen.getByTestId("board-card-TSK-1")
    expect(card.querySelector('[data-testid^="auto-dispatch-"]')).toBeNull()
    // The bottom row is still there, holding the priority.
    expect(card.lastElementChild?.querySelector('[data-testid="prio-bars"]')).toBeTruthy()
  })
})
