import { describe, expect, it } from "vitest"
import type { WorkItemDetailWire } from "@/lib/api"
import type { SessionTreeWire, TodoDispatchWire } from "@/lib/session-tree-api"
import { freshestDispatch } from "../task-page/dispatch-verdict"

const ALLOWED: TodoDispatchWire = { allowed: true }
const HELD: TodoDispatchWire = { allowed: false, code: "TODO_ALREADY_EXECUTING", reason: "held" }
const detailWith = (dispatch?: TodoDispatchWire, dispatchAsOf?: number) =>
  ({ workItem: { id: "TSK-1" }, ...(dispatch ? { dispatch } : {}), ...(dispatchAsOf === undefined ? {} : { dispatchAsOf }) }) as unknown as WorkItemDetailWire
const treeWith = (dispatch: TodoDispatchWire, fetchedAt?: number) => ({ dispatch, ...(fetchedAt === undefined ? {} : { fetchedAt }) }) as unknown as SessionTreeWire

describe("freshestDispatch", () => {
  it("answers from the Todo before the session tree has arrived", () => {
    expect(freshestDispatch(detailWith(ALLOWED, 100), undefined)).toEqual(ALLOWED)
  })

  it("takes the tree's answer when its request started after the Todo's", () => {
    expect(freshestDispatch(detailWith(ALLOWED, 100), treeWith(HELD, 200))).toEqual(HELD)
  })

  it("takes the Todo's answer when its request started after the tree's (a move, a reassignment, a slow tree read)", () => {
    expect(freshestDispatch(detailWith(ALLOWED, 300), treeWith(HELD, 200))).toEqual(ALLOWED)
  })

  it("falls back to the tree against a gateway whose Todo carries no verdict", () => {
    expect(freshestDispatch(detailWith(undefined, 300), treeWith(HELD, 200))).toEqual(HELD)
    expect(freshestDispatch(undefined, undefined)).toBeUndefined()
  })
})
