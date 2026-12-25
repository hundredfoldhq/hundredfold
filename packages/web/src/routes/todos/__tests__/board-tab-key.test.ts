import { describe, expect, it } from "vitest"
import type { TodoFilters } from "@/lib/todo-filters"
import type { BoardId } from "../board/board-route"
import { boardLink, boardOfTabId, boardTabId, tabOwnSearch, tabSearchParams } from "../board/board-tab-key"
import { boardTabName } from "../board/board-tab-name"

/* The id of a board's own tab and the link that is copied (specs/018-todo-projects/contracts/board-link.md): only what
 * the board applies, in one order. */

const everything: BoardId = { kind: "everything" }
const platform: BoardId = { kind: "department", slug: "platform" }
const website: BoardId = { kind: "project", ref: "platform:website" }
const filters = (fields: TodoFilters["fields"], extra: Partial<TodoFilters> = {}): TodoFilters => ({ status: "open", fields, ...extra })

describe("a board's tab id", () => {
  it("is the board's link segment, then its department and project filters", () => {
    expect(boardTabId(everything, filters(undefined))).toBe("board:everything")
    expect(boardTabId(platform, filters(undefined))).toBe("board:platform")
    expect(boardTabId(website, filters(undefined))).toBe("board:platform:website")
    expect(boardTabId({ kind: "attention" }, filters(undefined))).toBe("board:attention")
  })

  it("is the same whatever order things were ticked in", () => {
    const one = boardTabId(everything, filters({ department: { values: ["platform", "growth"] }, project: { values: ["platform:website", "growth:launch"] } }))
    const other = boardTabId(everything, filters({ project: { values: ["growth:launch", "platform:website"] }, department: { values: ["growth", "platform"] } }))
    expect(one).toBe("board:everything?department=growth&department=platform&project=growth:launch&project=platform:website")
    expect(other).toBe(one)
  })

  it("keeps 'is not' apart from 'is'", () => {
    expect(boardTabId(everything, filters({ project: { values: ["platform:website"], not: true } }))).toBe("board:everything?not.project=platform:website")
  })

  it("leaves out every filter that is not the board's department or projects", () => {
    const set = filters({ label: { values: ["bug"] }, person: { values: ["sam"] } }, { status: "blocked", q: "export", date: "week" })
    expect(boardTabId(everything, set)).toBe("board:everything")
  })

  it("leaves out what the board does not apply, so it never makes a second tab", () => {
    const remembered = filters({ department: { values: ["growth"] }, project: { values: ["growth:launch", "platform:website"] } })
    expect(boardTabId(platform, remembered)).toBe("board:platform?project=platform:website")
    expect(boardTabId(website, remembered)).toBe("board:platform:website")
    expect(boardTabId({ kind: "attention" }, remembered)).toBe("board:attention")
  })

  it("is none for a sub-board, whose tab is a todo-board: one", () => {
    expect(boardTabId({ kind: "subtree", rootId: "PLT-1", depth: "all" }, filters(undefined))).toBeNull()
  })

  it("reads back as the board and filters it was built from", () => {
    const id = boardTabId(platform, filters({ project: { values: ["platform:billing", "platform:-"] } }))!
    expect(boardOfTabId(id)).toEqual({ board: platform, filters: filters({ project: { values: ["platform:-", "platform:billing"] } }) })
    expect(boardOfTabId("board:platform:website")?.board).toEqual(website)
  })

  it("names no board for another kind of id or a malformed one", () => {
    for (const id of ["board:", "board:two words", "board:platform?status=all", "board:a/b", "todo-board:PLT-1", "todos:", "a-session"]) {
      expect(boardOfTabId(id)).toBeNull()
    }
  })

  it("holds the two filters, and the tab's record the rest", () => {
    const set = filters({ label: { values: ["bug"] }, project: { values: ["platform:website"] } }, { status: "all" })
    const id = boardTabId(everything, set)!
    const own = tabOwnSearch(set)
    expect(own).toBe("status=all&label=bug")
    expect(tabSearchParams(id, own).toString()).toBe("status=all&label=bug&project=platform%3Awebsite")
  })
})

describe("a copied link", () => {
  const remembered = filters({ department: { values: ["growth"] }, project: { values: ["growth:launch"] } }, { status: "all" })

  it("of a department's board holds no other department's project", () => {
    expect(boardLink(platform, remembered)).toBe("/todos/b/platform?status=all")
  })

  it("of a project's board holds no project or department", () => {
    expect(boardLink(website, remembered)).toBe("/todos/b/platform:website?status=all")
  })

  it("of Everything holds both, with refs written as they are", () => {
    expect(boardLink(everything, remembered)).toBe("/todos/b/everything?status=all&department=growth&project=growth:launch")
  })

  it("of Attention holds no filter", () => {
    expect(boardLink({ kind: "attention" }, remembered)).toBe("/todos/b/attention")
  })
})

describe("what a tab is called", () => {
  const departments = ["platform", "growth", "research", "design"].map((slug) => ({ slug, prefix: "X", createdAt: "", todoCount: 0 }))
  const projects = ["platform:website", "platform:billing", "platform:exports", "growth:launch"].map((ref) => {
    const [department, slug] = ref.split(":") as [string, string]
    return { id: ref, ref, department, slug, name: slug[0]!.toUpperCase() + slug.slice(1), description: null, archived: false }
  })
  const name = (id: string) => boardTabName(id, { departments, projects })

  it("is what it shows", () => {
    expect(name("board:everything")).toBe("Everything")
    expect(name("board:attention")).toBe("Attention")
    expect(name("board:platform")).toBe("Platform")
    expect(name("board:platform:website")).toBe("Website")
    expect(name("board:everything?department=growth&department=platform")).toBe("Growth, Platform")
    expect(name("board:platform?project=platform:billing&project=platform:website")).toBe("Billing, Website")
    expect(name("board:everything?department=platform&project=platform:website")).toBe("Website")
    expect(name("board:platform?project=platform:-")).toBe("Platform: no project")
  })

  it("says what is left out", () => {
    expect(name("board:everything?not.department=growth")).toBe("Not Growth")
    expect(name("board:platform?not.project=platform:website")).toBe("Platform, not Website")
    expect(name("board:everything?not.project=platform:website")).toBe("Everything, not Website")
  })

  it("counts once there are too many to read", () => {
    expect(name("board:everything?department=design&department=growth&department=platform&department=research")).toBe("4 departments")
    expect(name("board:everything?project=growth:launch&project=platform:billing&project=platform:exports&project=platform:website")).toBe("4 projects")
  })

  it("says the same of a project that may not be read as of one that is not there", () => {
    expect(name("board:platform:secret")).toBe("Not available")
    expect(name("board:everything?project=platform:nowhere&project=platform:website")).toBe("Not available, Website")
  })
})

describe("a tab of a department with spaces and punctuation in its name", () => {
  const ref = "Why? R&D 100%:launch"
  const board: BoardId = { kind: "project", ref }

  it("reads back as the project it was built from", () => {
    const id = boardTabId(board, filters(undefined))!
    expect(boardOfTabId(id)).toEqual({ board, filters: { status: "open" } })
    expect(boardTabName(id, { departments: [], projects: [] })).toBe("Not available")
  })

  it("keeps the filters of Everything that name it", () => {
    const set = filters({ project: { values: [ref] } })
    expect(boardOfTabId(boardTabId(everything, set)!)).toEqual({ board: everything, filters: set })
  })

  it("is never an id that cannot be read back, for the department's own board", () => {
    const department: BoardId = { kind: "department", slug: "Customer Success" }
    expect(boardTabId(department, filters(undefined))).toBe("board:everything")
    expect(boardTabId({ kind: "department", slug: "R&D" }, filters({ project: { values: ["R&D:launch"] } }))).toBe("board:everything?project=R%26D:launch")
  })

  it("is nothing where the segment is not a written one", () => {
    expect(boardOfTabId("board:%E0%A4%A:web")).toBeNull()
  })
})
