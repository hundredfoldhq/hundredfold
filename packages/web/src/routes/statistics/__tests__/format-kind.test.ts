import { describe, expect, it } from "vitest"
import { formatKind, NOT_REPORTED } from "../format"

/** A cache write that nobody reported is "n/a", not a 0 that says none was written (MAR-740). */
describe("formatKind", () => {
  it("is n/a for cache writes beside cache reads that have none, as a provider with an automatic cache reports", () => {
    expect(formatKind({ cacheRead: 514_304, cacheWrite: 0 }, "cacheWrite")).toBe(NOT_REPORTED)
  })

  it("is the figure when something was written, and 0 when nothing was cached either", () => {
    expect(formatKind({ cacheRead: 235_206, cacheWrite: 118_363 }, "cacheWrite")).toBe("118,363")
    expect(formatKind({ cacheRead: 0, cacheWrite: 0 }, "cacheWrite")).toBe("0")
  })

  it("leaves every other kind as it is, zero or not", () => {
    expect(formatKind({ cacheRead: 5, cacheWrite: 0 }, "cacheRead")).toBe("5")
    expect(formatKind({ cacheRead: 5, cacheWrite: 0 }, "input")).toBe("0")
  })
})
