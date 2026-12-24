import { describe, expect, it } from "vitest"
import { matchSummary } from "../format"

describe("matchSummary", () => {
  it("names every condition, so that a hook never looks wider than it is", () => {
    expect(matchSummary({ to: "in_review", department: "engineering", reviewAddressee: "operator" })).toBe("to in_review, department engineering, review for operator")
    expect(matchSummary({ to: ["done", "cancelled"], level: "top" })).toBe("to done or cancelled, level top")
  })

  it("says any for a hook with no conditions", () => {
    expect(matchSummary({})).toBe("any")
  })
})
