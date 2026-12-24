import { describe, expect, it } from "vitest"
import { FILTER_FIELDS, readFieldFilters, writeFieldFilters, WIRE_FIELD } from "../todo-filter-params"
import { filtersFromSearchParams, filtersToSearchParams, hasFilterParams, withField, type TodoFilters } from "../todo-filters"

/* `project` as a filter field (specs/018-todo-projects/contracts/board-link.md). */

const read = (query: string) => readFieldFilters(new URLSearchParams(query))

describe("the project filter in a link and in memory", () => {
  it("is repeated for several and is sent as `project`", () => {
    expect(FILTER_FIELDS).toContain("project")
    expect(WIRE_FIELD.project).toBe("project")
    expect(read("project=platform:billing&project=platform:website").project).toEqual({ values: ["platform:billing", "platform:website"] })
    expect(read("project=platform:-").project).toEqual({ values: ["platform:-"] })
  })

  it("takes `not.project` for is-not", () => {
    expect(read("not.project=growth:launch").project).toEqual({ values: ["growth:launch"], not: true })
    expect(hasFilterParams(new URLSearchParams("not.project=growth:launch"))).toBe(true)
    const params = new URLSearchParams()
    writeFieldFilters({ project: { values: ["growth:launch"], not: true } }, params)
    expect(params.toString()).toBe("not.project=growth%3Alaunch")
  })

  it("holds at most 50 values", () => {
    const query = Array.from({ length: 60 }, (_, i) => `project=platform:p${i}`).join("&")
    expect(read(query).project?.values).toHaveLength(50)
  })

  it("drops what cannot be a ref, and keeps a well-formed ref that names nothing", () => {
    expect(read("project=website&project=platform:&project=:x&project=a%20b:c&project=nope:gone").project).toEqual({ values: ["nope:gone"] })
  })

  it("round-trips with the other filters", () => {
    const filters: TodoFilters = { status: "open", fields: { label: { values: ["bug"] }, project: { values: ["platform:website"] } } }
    expect(filtersFromSearchParams(filtersToSearchParams(filters))).toEqual(filters)
  })
})

describe("setting the Department filter", () => {
  const held: TodoFilters = { status: "open", fields: { label: { values: ["bug"] }, project: { values: ["platform:website", "growth:launch", "growth:-"] } } }

  it("to is some departments drops the project refs outside them", () => {
    expect(withField(held, "department", { values: ["platform"] }).fields).toEqual({
      label: { values: ["bug"] }, department: { values: ["platform"] }, project: { values: ["platform:website"] },
    })
  })

  it("to is not some departments drops the refs inside them", () => {
    expect(withField(held, "department", { values: ["platform"], not: true }).fields?.project).toEqual({ values: ["growth:launch", "growth:-"] })
  })

  it("leaves no project filter when none is left, and keeps an is-not as one", () => {
    expect(withField(held, "department", { values: ["research"] }).fields?.project).toBeUndefined()
    const not: TodoFilters = { status: "open", fields: { project: { values: ["growth:launch"], not: true } } }
    expect(withField(not, "department", { values: ["growth"] }).fields?.project).toEqual({ values: ["growth:launch"], not: true })
  })

  it("cleared leaves the projects alone, and so does any other field", () => {
    expect(withField(held, "department", undefined).fields?.project).toEqual(held.fields!.project)
    expect(withField(held, "label", { values: ["docs"] }).fields?.project).toEqual(held.fields!.project)
  })
})
