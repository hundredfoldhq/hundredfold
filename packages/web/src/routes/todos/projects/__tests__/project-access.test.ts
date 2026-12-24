import { describe, expect, it } from "vitest"
import type { DepartmentRowWire } from "@/lib/department-api"
import type { ProjectWire } from "@/lib/project-api"
import { manageableDepartments, offeredProjects } from "../project-access"

const row = (slug: string, extra: Partial<DepartmentRowWire> = {}): DepartmentRowWire => ({ slug, prefix: slug.slice(0, 3).toUpperCase(), createdAt: "", todoCount: 0, ...extra })
const project = (ref: string, extra: Partial<ProjectWire> = {}): ProjectWire => {
  const [department, slug] = ref.split(":") as [string, string]
  return { id: `prj_${slug}`, ref, department, slug, name: slug, description: null, archived: false, ...extra }
}

const ROWS = [
  row("platform"),
  row("closed", { archived: true }),
  row("mine", { private: true, owned: true }),
  row("theirs", { private: true, owned: false }),
  row("growth"),
]

describe("offeredProjects", () => {
  const projects = [project("platform:web"), project("platform:old", { archived: true }), project("growth:launch")]

  it("offers a department's projects, without archived ones", () => {
    expect(offeredProjects(projects, "platform").map((p) => p.ref)).toEqual(["platform:web"])
  })

  it("offers none for a Todo with no department", () => {
    expect(offeredProjects(projects, null)).toEqual([])
  })
})

describe("manageableDepartments", () => {
  it("gives the operator every department but an archived one and a private one they do not own", () => {
    expect(manageableDepartments(ROWS, null).map((d) => d.slug)).toEqual(["platform", "mine", "growth"])
  })

  it("gives a member only the departments they own", () => {
    const grants = [
      { department: "platform", role: "owner" as const },
      { department: "growth", role: "collaborator" as const },
      { department: "mine", role: "viewer" as const },
      { department: "closed", role: "owner" as const },
    ]
    expect(manageableDepartments(ROWS, grants).map((d) => d.slug)).toEqual(["platform"])
  })
})
