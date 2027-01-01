import { describe, expect, it } from "vitest"
import { cleared, filterCount, isNarrowed, listQuery, NO_FILTERS, readFilters, sortOf, withSource, writeFilters, type MemoryFilters } from "../filters"

const read = (query: string) => readFilters(new URLSearchParams(query))
const NOW = new Date(2026, 2, 15, 12, 30)
const ask = (filters: Partial<MemoryFilters>, cursor?: string) =>
  Object.fromEntries(listQuery({ ...NO_FILTERS, ...filters }, { limit: 50, cursor, now: NOW }))
const day = (month: number, date: number, end = false) => new Date(2026, month, date, ...(end ? [23, 59, 59, 999] : [0, 0])).toISOString()

describe("the address", () => {
  it("holds every filter and reads it back, keeping what else is in it", () => {
    const filters: MemoryFilters = {
      store: "board:support", q: "a b", kind: "log", writer: "user:u1", written: "90d", strength: "fading",
      projects: ["support:site", "ops:-"], todo: "SUP-12", session: null, sort: "strength",
    }
    const params = writeFilters(filters, new URLSearchParams("add=1&q=old&project=x%3Ay"))
    expect(params.get("add")).toBe("1")
    expect(readFilters(params)).toEqual(filters)
  })

  it("drops what a link cannot mean, so it never makes every request fail", () => {
    expect(read("kind=rumour&strength=weak&written=yesterday&sort=oldest&store=&writer=")).toEqual(NO_FILTERS)
    expect(read("written=2026-02-30..").written).toBeNull()
    expect(read("written=2026-03-02..2026-03-01").written).toBeNull()
    expect(read("written=..2026-03-01").written).toBe("..2026-03-01")
    expect(read(`${"project=a%3Ab&".repeat(3)}project=c%3Ad`).projects).toEqual(["a:b", "c:d"])
  })

  it("has a search's best match as its default order, and newest otherwise", () => {
    expect([sortOf(read("")), sortOf(read("q=x")), sortOf(read("q=%20%20")), sortOf(read("q=x&sort=newest"))])
      .toEqual(["newest", "relevance", "newest", "newest"])
    // Best match means nothing without a search, and is the default with one: it is not kept.
    expect(read("sort=relevance").sort).toBeNull()
  })
})

describe("the list request", () => {
  it("asks for a plain list by cursor", () => {
    expect(ask({}, "next")).toEqual({ sort: "newest", cursor: "next", limit: "50" })
  })

  it("never gives a search a cursor, and sends its words trimmed", () => {
    expect(ask({ q: "  export ", store: "company" }, "next")).toEqual({ q: "export", store: "company", sort: "relevance", limit: "50" })
  })

  it("asks for days of the viewer's own calendar", () => {
    expect(ask({ written: "today" }).from).toBe(day(2, 15))
    expect(ask({ written: "7d" }).from).toBe(day(2, 9))
    expect(ask({ written: "today" }).to).toBeUndefined()
    expect(ask({ written: "2026-01-05..2026-01-06" })).toMatchObject({ from: day(0, 5), to: day(0, 6, true) })
  })

  it("asks for a strength band as the numbers it stands for, with no band meeting the next", () => {
    expect(ask({ strength: "strong" })).toMatchObject({ minStrength: "0.5" })
    expect(ask({ strength: "strong" }).maxStrength).toBeUndefined()
    expect(ask({ strength: "fading" })).toMatchObject({ minStrength: "0.15", maxStrength: "0.4999999" })
    expect(ask({ strength: "nearly" })).toMatchObject({ maxStrength: "0.1499999" })
  })

  it("repeats the project for each one named", () => {
    expect(listQuery({ ...NO_FILTERS, projects: ["a:b", "c:d"] }, { limit: 10, now: NOW }).getAll("project")).toEqual(["a:b", "c:d"])
  })
})

describe("the filters", () => {
  it("counts the fields that are set, not the store, the words or the order", () => {
    const filters = read("store=company&q=x&sort=strength&kind=fact&project=a%3Ab&project=c%3Ad&session=s1")
    expect(filterCount(filters)).toBe(3)
    expect(isNarrowed(read("store=company&sort=strength"))).toBe(false)
    expect(isNarrowed(read("q=x"))).toBe(true)
  })

  it("clears what narrows the list and keeps the store and the order", () => {
    expect(cleared(read("store=company&sort=strength&q=x&kind=fact&writer=a"))).toEqual({ ...NO_FILTERS, store: "company", sort: "strength" })
  })

  it("reads one box as a Todo's id or else a session's", () => {
    expect(withSource(NO_FILTERS, " sup-12 ")).toMatchObject({ todo: "SUP-12", session: null })
    expect(withSource(NO_FILTERS, "1f2e3d4c-0000-4000-8000-000000000000")).toMatchObject({ todo: null, session: "1f2e3d4c-0000-4000-8000-000000000000" })
    expect(withSource(read("todo=SUP-12"), "  ")).toEqual(NO_FILTERS)
  })
})
