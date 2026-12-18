import { describe, expect, it } from "vitest"
import type { WorkItemDetailWire } from "@/lib/api"
import type { SessionTreeWire, TodoDispatchWire } from "@/lib/session-tree-api"
import { dispatchOfDetail, freshestDispatch } from "../task-page/dispatch-verdict"

const ALLOWED: TodoDispatchWire = { allowed: true }
const HELD: TodoDispatchWire = { allowed: false, code: "TODO_ALREADY_EXECUTING", reason: "held" }
const detailWith = (dispatch?: TodoDispatchWire) => ({ workItem: { id: "TSK-1" }, ...(dispatch ? { dispatch } : {}) }) as unknown as WorkItemDetailWire
const treeWith = (dispatch: TodoDispatchWire) => ({ dispatch }) as unknown as SessionTreeWire

describe("freshestDispatch", () => {
  it("answers from the Todo before the session tree has arrived", () => {
    expect(freshestDispatch(detailWith(ALLOWED), 100, undefined, 0)).toEqual(ALLOWED)
  })

  it("takes the tree's answer once it arrived after the Todo's", () => {
    expect(freshestDispatch(detailWith(ALLOWED), 100, treeWith(HELD), 200)).toEqual(HELD)
  })

  it("takes the Todo's answer when it was read after the tree (a move or reassignment)", () => {
    expect(freshestDispatch(detailWith(ALLOWED), 300, treeWith(HELD), 200)).toEqual(ALLOWED)
  })

  it("falls back to the tree against a gateway whose Todo carries no verdict", () => {
    expect(dispatchOfDetail(detailWith())).toBeUndefined()
    expect(freshestDispatch(detailWith(), 300, treeWith(HELD), 200)).toEqual(HELD)
    expect(freshestDispatch(undefined, 0, undefined, 0)).toBeUndefined()
  })
})
