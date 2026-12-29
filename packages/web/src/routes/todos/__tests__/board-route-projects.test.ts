import { describe, expect, it } from "vitest"
import { boardKey, boardPath, isSameBoard, parseBoardParam } from "../board/board-route"

/* The links of specs/018-todo-projects/contracts/board-link.md, as the address's board segment reads them. */

describe("a project's board in a link", () => {
  it("reads a segment with a colon as a project", () => {
    expect(parseBoardParam("platform:website")).toEqual({ kind: "project", ref: "platform:website" })
    expect(parseBoardParam("Platform:Website")).toEqual({ kind: "project", ref: "platform:website" })
  })

  it("never shows Everything for a segment with a colon, however it is made", () => {
    for (const raw of ["platform:", ":website", "has space:x", "platform:-", "a:b:c"]) {
      expect(parseBoardParam(raw).kind).toBe("project")
    }
  })

  it("keys and links by the ref, the colon left as it is", () => {
    const board = parseBoardParam("platform:website")
    expect(boardKey(board)).toBe("platform:website")
    expect(boardPath(board)).toBe("/todos/b/platform:website")
    expect(isSameBoard(board, { kind: "department", slug: "platform" })).toBe(false)
    expect(isSameBoard(board, { kind: "project", ref: "platform:billing" })).toBe(false)
  })

  it("tries an exact match before the lower-cased one", () => {
    const known = new Set(["Ops", "Ops:website", "My_Team", "platform"])
    expect(parseBoardParam("Ops", known)).toEqual({ kind: "department", slug: "Ops" })
    expect(parseBoardParam("Ops:website", known)).toEqual({ kind: "project", ref: "Ops:website" })
    expect(parseBoardParam("My_Team", known)).toEqual({ kind: "department", slug: "My_Team" })
    expect(parseBoardParam("Platform", known)).toEqual({ kind: "department", slug: "platform" })
  })

  it("accepts in a department's link what a department slug may hold", () => {
    expect(parseBoardParam("my_team")).toEqual({ kind: "department", slug: "my_team" })
    expect(parseBoardParam("web.v2")).toEqual({ kind: "department", slug: "web.v2" })
    expect(boardPath(parseBoardParam("web.v2"))).toBe("/todos/b/web.v2")
    expect(parseBoardParam(".hidden")).toEqual({ kind: "everything" })
  })
})
