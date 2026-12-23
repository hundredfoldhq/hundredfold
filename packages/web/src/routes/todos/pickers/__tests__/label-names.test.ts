import { describe, expect, it } from "vitest"
import { labelChoices } from "../label-names"

const label = (name: string) => ({ id: `lbl_${name}`, name, color: null, department: null, createdAt: "2026-12-01T00:00:00Z" })
const labels = [label("bug"), label("needs-design")]
const choices = (query: string, canCreate = true, held: typeof labels | undefined = labels) => labelChoices({ labels: held, query, canCreate })

describe("labelChoices", () => {
  it("offers no new label for a name that differs from one only by case or punctuation", () => {
    for (const query of ["BUG", " bug ", "Needs Design", "needs_design!"]) {
      expect(choices(query).offerCreate, query).toBe(false)
      expect(choices(query).exact, query).toBeDefined()
    }
  })

  it("offers the name as it will be stored, beside the labels that contain it", () => {
    expect(choices("Design")).toMatchObject({ offerCreate: true, name: "design", shown: [labels[1]] })
  })

  it("offers nothing for a name with no letter or number in it, and says what one needs", () => {
    expect(choices("!!!")).toMatchObject({ offerCreate: false, shown: [], note: expect.stringContaining("needs a letter") })
  })

  it("offers nothing until the registry has answered", () => {
    expect(labelChoices({ labels: undefined, query: "bug", canCreate: true })).toMatchObject({ offerCreate: false, note: null })
  })

  it("never offers one to someone who may not create, and tells them who does", () => {
    expect(choices("ops", false)).toMatchObject({ offerCreate: false, note: 'No label matches "ops".' })
    expect(choices("", false, [])).toMatchObject({ offerCreate: false, note: expect.stringContaining("operator or a manager") })
  })
})
