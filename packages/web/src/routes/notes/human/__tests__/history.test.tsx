import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"
import { preloadDialogPopup } from "@/components/ui/dialog"
import type { NoteChange } from "../api"
import { NoteHistory, type HistoryShown } from "../history"

const asked = vi.hoisted(() => ({
  noteChanges: vi.fn(), noteVersions: vi.fn(), noteVersion: vi.fn(), undoChange: vi.fn(), restoreVersion: vi.fn(),
}))
vi.mock("../api", async (original) => ({ ...await original<typeof import("../api")>(), ...asked }))
vi.mock("@/routes/calendar/use-employee-namer", () => ({ useEmployeeNamer: () => (name: string) => name }))
vi.mock("@/components/ui/employee-avatar", () => ({ EmployeeAvatar: () => null }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { operatorEmoji: "🦊" } }) }))

const AT = new Date().toISOString()
const change = (id: string, more: Partial<NoteChange> = {}): NoteChange => ({
  id, by: "Ada Fox", agent: false, startedAt: AT, endedAt: AT, kind: "edit", blocks: [], undoneBy: null,
  undoable: true, version: null, ...more,
})

const view = vi.fn()
const close = vi.fn()
const mark = vi.fn()

function open(canEdit: boolean, viewing: HistoryShown["viewing"] = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const shown: HistoryShown = { open: true, viewing, marked: null, mark, show: () => {}, view, close }
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <NoteHistory id="n" doc={new Y.Doc()} canEdit={canEdit} shown={shown} onClosed={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

const row = (name: RegExp) => screen.findByRole("button", { name })

beforeAll(async () => { await preloadDialogPopup() })

beforeEach(() => {
  view.mockReset()
  mark.mockReset()
  close.mockReset()
  for (const one of Object.values(asked)) one.mockReset()
  asked.noteChanges.mockResolvedValue({ changes: [change("c1")] })
  asked.noteVersions.mockResolvedValue({ versions: [{ id: "v1", at: new Date(Date.now() - 1000).toISOString() }] })
})

describe("a note's history", () => {
  it("gives somebody who may only read nothing to press on a change with no line to show", async () => {
    open(false)
    await screen.findByText("Ada Fox")
    expect(screen.queryByRole("button", { name: /Ada Fox/ })).toBeNull()
    expect(screen.getByRole("button", { name: /View the note at/ })).toBeTruthy()
  })

  it("gives the reader no initials, only their own picture", async () => {
    asked.noteChanges.mockResolvedValue({ changes: [change("c1", { you: true, by: "Kit Reed" })] })
    open(true)
    await screen.findByText("You")
    expect(screen.queryByTestId("human-avatar")).toBeNull()
    expect(document.querySelector("[data-note-own-picture]")?.textContent).toBe("🦊")
  })

  it("offers one undo for changes made in a row, newest first", async () => {
    asked.noteChanges.mockResolvedValue({ changes: [change("c1"), change("c2")] })
    asked.undoChange.mockResolvedValue({ changeId: "u", left: [], exact: true })
    open(true)
    fireEvent.click(await row(/Ada Fox/))
    fireEvent.click(screen.getByRole("button", { name: "Undo these 2 changes" }))
    await waitFor(() => expect(screen.getAllByText("All 2 changes were taken back.").length).toBeGreaterThan(0))
    expect(asked.undoChange.mock.calls.map(([, id]) => id)).toEqual(["c2", "c1"])
  })

  it("takes one change back and says what came of it", async () => {
    asked.undoChange.mockResolvedValue({ changeId: "u", left: [], exact: true })
    open(true)
    fireEvent.click(await row(/Ada Fox/))
    fireEvent.click(screen.getByRole("button", { name: "Undo this change" }))
    await waitFor(() => expect(screen.getAllByText("The change was taken back.").length).toBeGreaterThan(0))
    expect(asked.undoChange).toHaveBeenCalledWith("n", "c1")
  })

  it("says why a change cannot be taken back, and shows the version from before it", async () => {
    asked.noteChanges.mockResolvedValue({ changes: [change("c1", { undoable: false, version: "v1" })] })
    open(true)
    fireEvent.click(await row(/Ada Fox/))
    expect(screen.getByText(/was not recorded/)).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Undo this change" })).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "View the note from before it" }))
    expect(view).toHaveBeenCalledWith(expect.objectContaining({ id: "v1" }))
  })

  it("shows what a version's text leaves out, and restores only once asked", async () => {
    asked.noteVersion.mockResolvedValue({ id: "v1", at: AT, title: "Beans", markdown: "By the wall.", canvas: true, omitted: true })
    asked.restoreVersion.mockResolvedValue({ changeId: "r", left: [], exact: true })
    open(true, { id: "v1", at: AT })
    await screen.findByText("By the wall.")
    expect(screen.getByText(/layout of the canvas is not drawn here/)).toBeTruthy()
    expect(screen.getByText(/Some blocks cannot be shown here/)).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Restore this version…" }))
    expect(asked.restoreVersion).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByRole("button", { name: "Restore" }))
    await waitFor(() => expect(asked.restoreVersion).toHaveBeenCalledWith("n", "v1"))
    await waitFor(() => expect(view).toHaveBeenCalledWith(null))
  })

  it("says a version that cannot be shown can still be restored, to somebody who may", async () => {
    asked.noteVersion.mockResolvedValue({ id: "v1", at: AT, markdown: null, problem: "unreadable" })
    open(true, { id: "v1", at: AT })
    expect(await screen.findByText("This version cannot be shown. It can still be restored.")).toBeTruthy()
  })

  it("closes on Escape, the version first", async () => {
    asked.noteVersion.mockResolvedValue({ id: "v1", at: AT, markdown: null, problem: "busy" })
    open(true, { id: "v1", at: AT })
    fireEvent.keyDown(screen.getByRole("complementary", { name: "History" }), { key: "Escape" })
    expect(view).toHaveBeenCalledWith(null)
    expect(close).not.toHaveBeenCalled()
  })
})
