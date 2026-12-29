import { afterEach, describe, expect, it, vi } from "vitest"
import type { WorkItemDetailWire, WorkItemTreeNodeWire } from "@/lib/api"
import { ancestorsOf, nodeOf, workingElapsed } from "../task-page/task-tree"
import { event } from "./fixtures/task-wire"

function treeNode(id: string, parentId: string | null, children: WorkItemTreeNodeWire[] = []): WorkItemTreeNodeWire {
  return { id, title: `Item ${id}`, parentId, children } as WorkItemTreeNodeWire
}

describe("ancestor helpers", () => {
  const root = treeNode("TSK-1", null, [
    treeNode("TSK-2", "TSK-1", [treeNode("TSK-4", "TSK-2")]),
    treeNode("TSK-3", "TSK-1"),
  ])

  it("derives the ancestor trail root-first", () => {
    expect(ancestorsOf(root, "TSK-4").map((a) => a.id)).toEqual(["TSK-1", "TSK-2"])
    expect(ancestorsOf(root, "TSK-1")).toEqual([])
    expect(ancestorsOf(root, "TSK-9")).toEqual([])
  })

  it("finds the item's own node", () => {
    expect(nodeOf(root, "TSK-4")?.id).toBe("TSK-4")
    expect(nodeOf(root, "TSK-9")).toBeUndefined()
  })
})

describe("how long a Todo has been worked on", () => {
  afterEach(() => vi.useRealTimers())

  const working = (events: WorkItemDetailWire["events"]) =>
    workingElapsed({ workItem: { id: "TSK-12", status: "executing", updatedAt: "2026-08-13T10:00:00.000Z" }, events } as WorkItemDetailWire)
  const started = event("e1", "status_change", "2026-08-13T08:00:00.000Z", { toStatus: "executing" })
  const closed = event("e2", "status_change", "2026-08-13T09:50:00.000Z", { fromStatus: "executing", toStatus: "done" })

  it("counts from the last start, and through a close that was undone", () => {
    vi.useFakeTimers({ now: new Date("2026-08-13T10:00:00.000Z") })
    const alone = working([started])
    const again = event("e3", "status_change", "2026-08-13T09:51:00.000Z", { fromStatus: "done", toStatus: "executing" })
    expect(working([started, closed, { ...again, detail: { undoneClose: "e2" } }])).toBe(alone)
    expect(working([started, closed, again])).not.toBe(alone)
  })
})
