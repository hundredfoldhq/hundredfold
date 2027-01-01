import "@/test/preload-dialogs"
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { renderOverlay, searchField } from "./harness"
import { searchResponse, searchResult } from "./fixtures"

const mocks = vi.hoisted(() => ({ searchGlobal: vi.fn(), notes: [] as Array<{ id: string; title: string; deletedAt: string | null }> }))

vi.mock("@/lib/search-api", async (original) => ({ ...(await original<object>()), searchGlobal: mocks.searchGlobal }))
vi.mock("@/routes/notes/people", () => ({ useHumanNotes: () => ({ data: mocks.notes }) }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { portalName: "Hundredfold" } }) }))

const KEY = "hundredfold-command-recent"
const recent = (id: string, label: string) => ({ id: `note-${id}`, label, href: `/notes/people/${id}`, type: "note" })

beforeEach(() => {
  localStorage.clear()
  mocks.notes = []
})
afterEach(cleanup)

describe("a person's note among the recents", () => {
  it("is kept as its address, with no title", async () => {
    mocks.searchGlobal.mockResolvedValue(searchResponse({
      results: [searchResult({ kind: "note", id: "abc", title: "Harbour plan", url: "/notes/people/abc" })],
    }))
    renderOverlay()
    fireEvent.change(searchField(), { target: { value: "harbour" } })

    fireEvent.click(await screen.findByTestId("search-row-note:abc"))

    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/notes/people/abc"))
    expect(JSON.parse(localStorage.getItem(KEY)!)).toEqual([recent("abc", "")])
    expect(localStorage.getItem(KEY)).not.toContain("Harbour")
  })

  it("shows the title asked for now, and nothing of one that cannot be opened or is deleted", async () => {
    localStorage.setItem(KEY, JSON.stringify([recent("open", ""), recent("taken", "Taken back"), recent("binned", "")]))
    mocks.notes = [{ id: "open", title: "As it is called now", deletedAt: null }, { id: "binned", title: "In the bin", deletedAt: "then" }]

    renderOverlay()

    const options = await screen.findAllByRole("option")
    expect(options).toHaveLength(1)
    expect(options[0]!.textContent).toContain("As it is called now")
    expect(document.body.textContent).not.toMatch(/Taken back|In the bin/)
  })
})
