import "@/test/preload-dialogs"
import { fireEvent, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({ searchGlobal: vi.fn() }))

vi.mock("@/lib/search-api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/search-api")>()
  return { ...actual, searchGlobal: mocks.searchGlobal }
})
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { portalName: "Hundredfold" } }) }))

import { renderOverlay, searchField } from "./harness"
import { searchResponse, searchResult } from "./fixtures"

const RESULTS = [
  searchResult({ kind: "todo", id: "AAA-1", preview: { title: "First row", excerpt: "", url: "/todos/AAA-1" }, url: "/todos/AAA-1" }),
  searchResult({ kind: "todo", id: "AAA-2", preview: { title: "Second row", excerpt: "", url: "/todos/AAA-2" }, url: "/todos/AAA-2" }),
  searchResult({ kind: "note", id: "n-1", preview: { title: "Third row", excerpt: "", url: "/notes/n-1" }, url: "/notes/n-1" }),
]

async function typeQuery(text = "match") {
  fireEvent.change(searchField(), { target: { value: text } })
  await screen.findByTestId("search-row-todo:AAA-1")
}

describe("the overlay, driven from the keyboard alone", () => {
  beforeEach(() => {
    localStorage.clear()
    mocks.searchGlobal.mockReset()
    mocks.searchGlobal.mockResolvedValue(searchResponse({ results: RESULTS }))
  })

  it("moves the selection down and up, and the preview follows it", async () => {
    renderOverlay()
    await typeQuery()
    expect(screen.getByTestId("search-preview").textContent).toContain("First row")

    fireEvent.keyDown(searchField(), { key: "ArrowDown" })
    expect(screen.getByTestId("search-preview").textContent).toContain("Second row")

    fireEvent.keyDown(searchField(), { key: "ArrowDown" })
    expect(screen.getByTestId("search-preview").textContent).toContain("Third row")

    fireEvent.keyDown(searchField(), { key: "ArrowUp" })
    expect(screen.getByTestId("search-preview").textContent).toContain("Second row")
  })

  it("scrolls to a row the arrows select, and not to one the pointer does", async () => {
    const scrolled = vi.fn()
    Element.prototype.scrollIntoView = function (this: Element) { scrolled(this.getAttribute("data-testid")) }
    renderOverlay()
    await typeQuery()
    fireEvent.pointerMove(screen.getByTestId("search-row-todo:AAA-2"))
    expect(scrolled).not.toHaveBeenCalled()
    fireEvent.keyDown(searchField(), { key: "ArrowDown" })
    expect(scrolled.mock.calls).toEqual([["search-row-note:n-1"]])
  })

  it("goes back to the top of the list when the query changes, where the selection starts again", async () => {
    renderOverlay()
    await typeQuery()
    const list = screen.getByRole("region", { name: "Results" })
    fireEvent.keyDown(searchField(), { key: "ArrowUp" })
    list.scrollTop = 195
    fireEvent.change(searchField(), { target: { value: "matche" } })
    expect(list.scrollTop).toBe(0)
  })

  it("shows the selection again when new results move it while the list is scrolled", async () => {
    renderOverlay()
    await typeQuery()
    let land = (_: unknown) => {}
    mocks.searchGlobal.mockImplementation(() => new Promise(resolve => { land = resolve }))
    fireEvent.change(searchField(), { target: { value: "matches" } })
    // The last query's results are still up; the arrows go to the last of them.
    fireEvent.keyDown(searchField(), { key: "ArrowUp" })
    const list = screen.getByRole("region", { name: "Results" })
    list.scrollTop = 195
    await waitFor(() => expect(mocks.searchGlobal).toHaveBeenCalledTimes(2))
    land(searchResponse({ results: [RESULTS[1], RESULTS[0]] }))
    await waitFor(() => expect(screen.queryByTestId("search-row-note:n-1")).toBeNull())
    expect(screen.getByTestId("search-row-todo:AAA-2").getAttribute("aria-selected")).toBe("true")
    expect(list.scrollTop).toBe(0)
  })

  it("wraps at both ends so either end is one keypress away", async () => {
    renderOverlay()
    await typeQuery()

    fireEvent.keyDown(searchField(), { key: "ArrowUp" })
    expect(screen.getByTestId("search-preview").textContent).toContain("Third row")

    fireEvent.keyDown(searchField(), { key: "ArrowDown" })
    expect(screen.getByTestId("search-preview").textContent).toContain("First row")
  })

  it("opens the selected row on Enter and remembers it", async () => {
    renderOverlay()
    await typeQuery()

    fireEvent.keyDown(searchField(), { key: "ArrowDown" })
    fireEvent.keyDown(searchField(), { key: "Enter" })

    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/todos/AAA-2"))
    expect(JSON.parse(localStorage.getItem("hundredfold-command-recent") ?? "[]")).toEqual([
      { id: "todo-AAA-2", label: "AAA-2 row", href: "/todos/AAA-2", type: "todo" },
    ])
  })

  it("clears a non-empty query on the first Escape and closes on the second", async () => {
    renderOverlay()
    await typeQuery()

    fireEvent.keyDown(searchField(), { key: "Escape" })
    await waitFor(() => expect(searchField().value).toBe(""))

    fireEvent.keyDown(searchField(), { key: "Escape" })
    await waitFor(() => expect(document.querySelector("input[aria-label^='Search']")).toBeNull())
  })

  it("closes on the first Escape from the command list, with a filter typed or not", async () => {
    renderOverlay({ initialMode: "commands" })
    fireEvent.change(searchField(), { target: { value: "new" } })
    expect(screen.getByRole("listbox", { name: "Commands" })).toBeTruthy()

    fireEvent.keyDown(searchField(), { key: "Escape" })

    await waitFor(() => expect(document.querySelector("input[aria-label^='Search']")).toBeNull())
  })

  it("goes back to the results when the commands pill is deleted, and the arrows work on them again", async () => {
    renderOverlay({ initialMode: "commands" })
    expect(screen.queryByRole("listbox", { name: "Search results" })).toBeNull()
    fireEvent.keyDown(searchField(), { key: "Backspace" })

    await typeQuery()
    fireEvent.keyDown(searchField(), { key: "ArrowDown" })
    expect(screen.getByTestId("search-preview").textContent).toContain("Second row")
  })

  it("closes straight away when Escape lands on an empty query", async () => {
    renderOverlay()
    await screen.findByTestId("search-preview-hint")

    fireEvent.keyDown(searchField(), { key: "Escape" })

    await waitFor(() => expect(document.querySelector("input[aria-label^='Search']")).toBeNull())
  })
})
