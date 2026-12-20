import { render, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it } from "vitest"
import { EmployeeWork } from "../task-page/employee-work"

const CHAT = "6a1f4c9e-0b3d-4e57-8a21-7c5d9e3b1f40"

describe("the work of a member's own employee on a Todo", () => {
  it("links each piece of work to the member's chat view, and shows no id as text", () => {
    render(<MemoryRouter><EmployeeWork work={[{ chat: CHAT, employeeName: "Pat", status: "running", lastActivity: new Date().toISOString() }]} /></MemoryRouter>)
    const link = screen.getByTestId("employee-work-link")
    expect(link.getAttribute("href")).toBe(`/employees/${CHAT}`)
    expect(link.textContent).toContain("Pat's work on this")
    expect(link.textContent).toContain("working now")
    expect(document.body.textContent).not.toContain(CHAT)
  })

  it("says nothing has been done yet when there is no work", () => {
    render(<MemoryRouter><EmployeeWork work={[]} /></MemoryRouter>)
    expect(screen.getByTestId("task-sessions-empty").textContent).toContain("Nothing shows here yet")
    expect(screen.queryByTestId("employee-work-link")).toBeNull()
  })
})
