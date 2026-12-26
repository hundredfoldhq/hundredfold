import { describe, expect, it } from "vitest"
import type { TodoFilters } from "@/lib/todo-filters"
import type { BoardId } from "../board/board-route"
import { pickDepartment, pickProject, shownFilters, withRemembered } from "../board/board-scope"
import { boardMatch, boardScopeParams } from "../board/use-board"

/* The two tables of specs/018-todo-projects/contracts/board-link.md: which filters a board sends, and what a choice in
 * a chip opens. One test per row, each with a project remembered from the Everything board. */

const everything: BoardId = { kind: "everything" }
const platform: BoardId = { kind: "department", slug: "platform" }
const website: BoardId = { kind: "project", ref: "platform:website" }
const held: TodoFilters = {
  status: "open",
  fields: { label: { values: ["bug"] }, department: { values: ["growth", "platform"] }, project: { values: ["platform:billing", "growth:launch"] } },
}
const sent = (board: BoardId, filters: TodoFilters = held) => Object.fromEntries(boardMatch(board, filters, undefined).map((m) => [m.field, m.values]))

describe("which filters a board sends", () => {
  it("Everything: the Department and Project filters", () => {
    expect(sent(everything)).toEqual({ label: ["bug"], department: ["growth", "platform"], project: ["platform:billing", "growth:launch"] })
    expect(boardScopeParams(everything)).toEqual({ rootsOnly: true })
  })

  it("a department: no Department filter, and only its own project refs", () => {
    expect(sent(platform)).toEqual({ label: ["bug"], project: ["platform:billing"] })
    expect(boardScopeParams(platform)).toEqual({ rootDepartment: "platform", rootsOnly: true })
  })

  it("a department with none of the refs: no Project filter", () => {
    expect(sent({ kind: "department", slug: "research" })).toEqual({ label: ["bug"] })
  })

  it("a project: neither, and the ref as its scope", () => {
    expect(sent(website)).toEqual({ label: ["bug"] })
    expect(boardScopeParams(website)).toEqual({ department: "platform:website", rootsOnly: true })
    expect(boardScopeParams(website, true)).toEqual({ department: "platform:website" })
  })

  it("Attention and a Todo's sub-Todos: the Department filter as before, no Project filter", () => {
    const sub: BoardId = { kind: "subtree", rootId: "PLT-1", depth: "children" }
    expect(sent(sub)).toEqual({ label: ["bug"], department: ["growth", "platform"] })
    expect(sent({ kind: "attention" })).toEqual({ label: ["bug"], department: ["growth", "platform"] })
    expect(boardScopeParams(sub)).toEqual({ parent: "PLT-1" })
  })

  it("counts and shows only what the board applies", () => {
    expect(shownFilters(platform, held).fields).toEqual({ label: { values: ["bug"] }, project: { values: ["platform:billing"] } })
    expect(shownFilters(website, held).fields).toEqual({ label: { values: ["bug"] } })
    expect(shownFilters(everything, held)).toEqual(held)
  })
})

describe("leaving a board by a chip", () => {
  it("from a project's board, another choice of departments opens Everything with it and clears the projects", () => {
    expect(pickDepartment(website, held, { values: ["platform", "growth"] })).toEqual({
      board: everything,
      filters: { status: "open", fields: { label: { values: ["bug"] }, department: { values: ["platform", "growth"] } } },
    })
  })

  it("from a project's board, no department opens Everything with none and clears the projects", () => {
    expect(pickDepartment(website, held, undefined)).toEqual({ board: everything, filters: { status: "open", fields: { label: { values: ["bug"] } } } })
    expect(pickDepartment(website, held, { values: ["platform"] })).toBeNull()
  })

  it("from a project's board, another choice of projects opens its department's board with exactly that choice", () => {
    expect(pickProject(website, held, { values: ["platform:website", "platform:billing"] })).toEqual({
      board: platform,
      filters: { status: "open", fields: { label: { values: ["bug"] }, department: { values: ["growth", "platform"] }, project: { values: ["platform:website", "platform:billing"] } } },
    })
    expect(pickProject(website, held, undefined)?.filters.fields?.project).toBeUndefined()
    expect(pickProject(website, held, { values: ["platform:website"] })).toBeNull()
  })

  it("from a department's board, another choice of departments opens Everything with the refs that board applied", () => {
    expect(pickDepartment(platform, held, { values: ["platform", "growth"] })).toEqual({
      board: everything,
      filters: { status: "open", fields: { label: { values: ["bug"] }, department: { values: ["platform", "growth"] }, project: { values: ["platform:billing"] } } },
    })
  })

  it("from a department's board, the choice rules out the refs outside it, and a remembered ref it was not applying is dropped", () => {
    expect(pickDepartment(platform, held, { values: ["growth"] })?.filters.fields?.project).toBeUndefined()
    expect(pickDepartment(platform, held, undefined)?.filters.fields?.project).toEqual({ values: ["platform:billing"] })
    expect(pickDepartment(platform, held, { values: ["platform"] })).toBeNull()
  })

  it("a choice of projects on a department's board stays on it and replaces what was remembered", () => {
    expect(pickProject(platform, held, { values: ["platform:website"] })).toEqual({
      board: platform,
      filters: { status: "open", fields: { label: { values: ["bug"] }, department: { values: ["growth", "platform"] }, project: { values: ["platform:website"] } } },
    })
  })
})

describe("a Department filter the board does not show", () => {
  const growth: TodoFilters = { status: "open", fields: { department: { values: ["growth"] } } }
  const notPlatform: TodoFilters = { status: "open", fields: { department: { values: ["platform"], not: true } } }
  const billing = { values: ["platform:billing"] }
  const research: BoardId = { kind: "department", slug: "research" }

  it.each([["is", growth], ["is not", notPlatform]])("is dropped by a choice of a project it rules out (%s)", (_name, remembered) => {
    expect(pickProject(platform, remembered, billing)?.filters).toEqual({ status: "open", fields: { project: billing } })
    expect(pickProject(website, remembered, billing)?.filters).toEqual({ status: "open", fields: { project: billing } })
  })

  it.each([["is", growth], ["is not", notPlatform]])("is dropped by a link that names a project it rules out (%s)", (_name, remembered) => {
    expect(withRemembered(platform, { status: "open", fields: { project: billing } }, remembered)).toEqual({ status: "open", fields: { project: billing } })
  })

  it("is kept when it allows every chosen project", () => {
    const platformOnly: TodoFilters = { status: "open", fields: { department: { values: ["platform"] } } }
    expect(pickProject(platform, platformOnly, billing)?.filters.fields?.department).toEqual({ values: ["platform"] })
    expect(withRemembered(platform, { status: "open", fields: { project: billing } }, platformOnly).fields?.department).toEqual({ values: ["platform"] })
  })

  it("is kept by 'is not' a project, and by no project at all", () => {
    const except = { values: ["platform:billing"], not: true }
    expect(pickProject(platform, growth, except)?.filters.fields?.department).toEqual({ values: ["growth"] })
    expect(pickProject(platform, growth, undefined)?.filters.fields?.department).toEqual({ values: ["growth"] })
    expect(withRemembered(platform, { status: "open", fields: { project: except } }, growth).fields?.department).toEqual({ values: ["growth"] })
    expect(withRemembered(research, { status: "open", fields: { label: { values: ["bug"] } } }, growth).fields?.department).toEqual({ values: ["growth"] })
  })

  it("is kept on Everything, where it shows", () => {
    expect(pickProject(everything, growth, billing)?.filters.fields?.department).toEqual({ values: ["growth"] })
    expect(withRemembered(everything, { status: "open", fields: { department: { values: ["growth"] }, project: billing } }, growth).fields?.department).toEqual({ values: ["growth"] })
  })
})

describe("leaving a project's board in a department with no link of its own", () => {
  const onboarding: BoardId = { kind: "project", ref: "Customer Success:onboarding" }
  const department = { values: ["Customer Success"] }
  const remembered: TodoFilters = { status: "open", fields: { department: { values: ["growth"] } } }

  it("opens Everything filtered to that department, whatever Department filter was hidden", () => {
    const another = { values: ["Customer Success:onboarding", "Customer Success:-"] }
    expect(pickProject(onboarding, remembered, another)).toEqual({ board: everything, filters: { status: "open", fields: { department, project: another } } })
    expect(pickProject(onboarding, remembered, undefined)).toEqual({ board: everything, filters: { status: "open", fields: { department } } })
  })

  it("stays put where the choice is the project it shows", () => {
    expect(pickProject(onboarding, remembered, { values: ["Customer Success:onboarding"] })).toBeNull()
  })
})
