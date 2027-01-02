import "@/test/preload-menus"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { cleanup, render, screen } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { afterEach, describe, expect, it } from "vitest"
import type { OpenedNote } from "../api"
import { NoteMore } from "../more"

const opened = (madeFrom?: string): OpenedNote => ({
  note: { id: "n1", title: "Spring", folder: "", updatedAt: "2026-03-02T10:00:00.000Z", preview: "", hasCanvas: false, role: "viewer" },
  markdown: "",
  ...(madeFrom && { madeFrom }),
})

async function menuOf(data: OpenedNote) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <NoteMore data={data} canvas={false} onCanvas={() => {}} onHistory={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await userEvent.click(screen.getByRole("button", { name: "More" }))
  await screen.findByRole("menu")
}

afterEach(cleanup)

describe("a note's More menu", () => {
  it("says which agents' note the note was made from, and leads there", async () => {
    await menuOf(opened("knowledge/plans/spring-jobs.md"))
    const item = screen.getByRole("menuitem", { name: "Made from spring-jobs" })
    expect(item.getAttribute("href")).toBe("/notes/all/n/plans/spring-jobs")
  })

  it("says nothing of that where the reader was not told", async () => {
    await menuOf(opened())
    expect(screen.queryByRole("menuitem", { name: /Made from/ })).toBeNull()
  })
})
