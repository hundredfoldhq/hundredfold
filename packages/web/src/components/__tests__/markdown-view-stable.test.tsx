import { render } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it } from "vitest"
import type { Employee } from "@/lib/api"
import { MarkdownView } from "../markdown-view"

const TEXT = ["# Heading", "", "A paragraph for @writer.", "", "- one", "- two", "", "> quoted", "", "| a | b |", "| - | - |", "| 1 | 2 |", "", "```ts", "const a = 1", "```"].join("\n")
const roster = (displayName: string) => new Map([["writer", { name: "writer", displayName, department: "general" } as Employee]])
const view = (employees: Map<string, Employee>, content = TEXT) => (
  <MemoryRouter><MarkdownView content={content} isDark={false} mentions employees={employees} sessionTags fileLinks underPageTitle /></MemoryRouter>
)
const blocks = (root: HTMLElement) => [...root.querySelectorAll("h2, p, ul, li, blockquote, table, td, pre")]

/* A document that is drawn again keeps its elements. Built anew they lose a selection in them, and the page around them
 * can lose its scroll offset (WebKit). */
describe("MarkdownView drawn again", () => {
  it("keeps its elements when nothing changed", () => {
    const employees = roster("Writer")
    const { container, rerender } = render(view(employees))
    const before = blocks(container)
    expect(before.length).toBeGreaterThan(8)
    rerender(view(employees))
    expect(blocks(container)).toEqual(before)
    before.forEach((element) => expect(element.isConnected).toBe(true))
  })

  it("keeps them when the roster is read again, and draws the new name", () => {
    const { container, rerender, getByTestId } = render(view(roster("Writer")))
    const before = blocks(container)
    rerender(view(roster("Editor")))
    before.forEach((element) => expect(element.isConnected).toBe(true))
    expect(getByTestId("employee-mention").textContent).toBe("Editor")
  })

  it("keeps the blocks before text that is added at the end", () => {
    const employees = roster("Writer")
    const { container, rerender } = render(view(employees))
    const before = blocks(container)
    rerender(view(employees, `${TEXT}\n\nOne more.`))
    before.forEach((element) => expect(element.isConnected).toBe(true))
  })
})
