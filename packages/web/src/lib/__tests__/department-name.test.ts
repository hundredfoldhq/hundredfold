import { describe, expect, it } from "vitest"
import { departmentNameIn, departmentTitleOf, slugTitle } from "../department-name"

/* The one rule every surface names a department by: display name, else the slug read as words. */

const rows = [
  { slug: "side-project", displayName: "Side project" },
  { slug: "platform", displayName: null },
  { slug: "growth" },
  { slug: "ops", displayName: "   " },
]

describe("slugTitle", () => {
  it("reads a slug as capitalised words", () => {
    expect(slugTitle("platform")).toBe("Platform")
    expect(slugTitle("side-project")).toBe("Side Project")
  })
})

describe("departmentTitleOf", () => {
  it("prefers the display name", () => {
    expect(departmentTitleOf({ displayName: "Side project" }, "side-project")).toBe("Side project")
  })

  it("falls back to the slug when there is no row, no name, a null name or a blank one", () => {
    expect(departmentTitleOf(undefined, "side-project")).toBe("Side Project")
    expect(departmentTitleOf({}, "side-project")).toBe("Side Project")
    expect(departmentTitleOf({ displayName: null }, "side-project")).toBe("Side Project")
    expect(departmentTitleOf({ displayName: "  " }, "side-project")).toBe("Side Project")
  })
})

describe("departmentNameIn", () => {
  it("finds the row by slug", () => {
    expect(departmentNameIn(rows, "side-project")).toBe("Side project")
  })

  it("falls back for a row without a name, a blank name, an unknown slug and rows still loading", () => {
    expect(departmentNameIn(rows, "platform")).toBe("Platform")
    expect(departmentNameIn(rows, "growth")).toBe("Growth")
    expect(departmentNameIn(rows, "ops")).toBe("Ops")
    expect(departmentNameIn(rows, "customer-success")).toBe("Customer Success")
    expect(departmentNameIn(undefined, "customer-success")).toBe("Customer Success")
  })
})
