import { render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it } from "vitest"
import { MarkdownView } from "@/components/markdown-view"
import type { HumanMentions } from "@/components/markdown-mentions"
import type { Employee } from "@/lib/api"

const MEMBER_ID = "usr_0123456789ab"

function emp(name: string, displayName: string): Employee {
  return { name, displayName, department: "d", rank: "senior", engine: "claude", model: "m", persona: "" }
}

const EMPLOYEES = new Map([emp("build-lead", "Build Lead"), emp("operator", "Operator Bot")].map((e) => [e.name, e]))

function renderBody(content: string, humans: HumanMentions | undefined, employees = new Map<string, Employee>()) {
  return render(
    <MemoryRouter>
      <MarkdownView content={content} isDark={false} mentions employees={employees} humans={humans} />
    </MemoryRouter>,
  )
}

const humans = (operatorLabel: string): HumanMentions => ({ operatorLabel, people: new Map([[MEMBER_ID, "Ada Member"]]) })

describe("person chips in a comment body", () => {
  it("shows @operator as the viewer's reading of the operator", () => {
    renderBody("Waiting on @operator for this.", humans("You"))
    expect(screen.getByTestId("person-mention").textContent).toBe("You")
  })

  it("shows @operator as Operator to a member viewer", () => {
    renderBody("Waiting on @operator for this.", humans("Operator"))
    expect(screen.getByTestId("person-mention").textContent).toBe("Operator")
  })

  it("shows a known member id as the display name, in any case", () => {
    renderBody(`Needs @${MEMBER_ID.toUpperCase()} to decide.`, humans("You"))
    expect(screen.getByTestId("person-mention").textContent).toBe("Ada Member")
  })

  it("leaves an id nobody knows as plain text", () => {
    renderBody("Needs @usr_ffffffffffff to decide.", humans("You"))
    expect(screen.queryByTestId("person-mention")).toBeNull()
    expect(screen.getByText(/Needs @usr_ffffffffffff to decide/)).toBeTruthy()
  })

  it("leaves tags in code spans and fences as plain text", () => {
    renderBody(["Inline `@operator` and `@" + MEMBER_ID + "`.", "", "```", "@operator", "```"].join("\n"), humans("You"))
    expect(screen.queryByTestId("person-mention")).toBeNull()
  })

  it("leaves the employee chip unchanged, and lets it win when an employee is named operator", () => {
    renderBody("@build-lead asks @operator", humans("You"), EMPLOYEES)
    expect(screen.getAllByTestId("employee-mention").map((chip) => chip.textContent)).toEqual(["Build Lead", "Operator Bot"])
    expect(screen.queryByTestId("person-mention")).toBeNull()
  })

  it("renders no person chip without person data, and employee chips still work", () => {
    renderBody("@build-lead and @operator", undefined, EMPLOYEES.has("build-lead") ? new Map([["build-lead", EMPLOYEES.get("build-lead")!]]) : undefined)
    expect(screen.queryByTestId("person-mention")).toBeNull()
    expect(screen.getByTestId("employee-mention").textContent).toBe("Build Lead")
  })
})
