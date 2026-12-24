import { render, screen } from "@testing-library/react"
import { describe, expect, it, vi } from "vitest"
import type { WorkItemTreeWire } from "@/lib/api"
import { SubBoardHeader } from "../board/sub-board-header"

const tree = (project: unknown) => ({ root: { id: "A-1", title: "Root", status: "backlog", project, children: [] }, totals: {}, spendUsd: 0 }) as unknown as WorkItemTreeWire

const header = (project: unknown) =>
  render(<SubBoardHeader rootId="A-1" tree={tree(project)} missing={false} error={false} onRetry={vi.fn()} depth="children" onDepth={vi.fn()} onOpenRoot={vi.fn()} />)

describe("a sub-board's header", () => {
  it("names the root's project", () => {
    header({ id: "prj_1", ref: "platform:website", name: "Website", archived: false })
    expect(screen.getByTestId("sub-board-project").textContent).toBe("Website")
  })

  it("marks an archived one", () => {
    header({ id: "prj_1", ref: "platform:website", name: "Website", archived: true })
    expect(screen.getByTestId("sub-board-project").textContent).toBe("Website (archived)")
  })

  it("says nothing for a root in no project", () => {
    header(null)
    expect(screen.queryByTestId("sub-board-project")).toBeNull()
  })
})
