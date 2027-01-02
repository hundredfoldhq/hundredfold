import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import * as Y from "yjs"
import { setAppDirectory } from "@/apps/directory"
import type { AppRow } from "@/apps/types"
import { ApiError } from "@/lib/api"
import type { NoteEditor } from "@/lib/notes-editor"
import { preloadDialogPopup } from "@/components/ui/dialog"
import type { NoteChange } from "../api"
import { NoteHistory, useHistoryShown, type HistoryShown } from "../history"

const asked = vi.hoisted(() => ({
  noteChanges: vi.fn(), noteVersions: vi.fn(), noteVersion: vi.fn(), undoChange: vi.fn(), restoreVersion: vi.fn(),
}))
const raised = vi.hoisted(() => vi.fn())
vi.mock("@/lib/notices", async (original) => ({ ...await original<typeof import("@/lib/notices")>(), raiseNotice: raised }))
vi.mock("../api", async (original) => ({ ...await original<typeof import("../api")>(), ...asked }))
vi.mock("@/routes/calendar/use-employee-namer", () => ({ useEmployeeNamer: () => (name: string) => name }))
vi.mock("@/components/ui/employee-avatar", () => ({ EmployeeAvatar: () => null }))
vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { operatorEmoji: "🦊" } }) }))
/** How many times a row has been looked up in the note. */
const looked = vi.hoisted(() => ({ times: 0 }))
vi.mock("../marks", async (original) => {
  const real = await original<typeof import("../marks")>()
  return { ...real, touched: (...args: Parameters<typeof real.touched>) => (looked.times++, real.touched(...args)) }
})

const AT = new Date().toISOString()
const change = (id: string, more: Partial<NoteChange> = {}): NoteChange => ({
  id, by: "Ada Fox", agent: false, startedAt: AT, endedAt: AT, kind: "edit", blocks: [], things: [], undoneBy: null,
  undoable: true, version: null, ...more,
})

const view = vi.fn()
const close = vi.fn()
const mark = vi.fn()

function open(canEdit: boolean, viewing: HistoryShown["viewing"] = null, marked: HistoryShown["marked"] = null) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const shown: HistoryShown = { open: true, viewing, marked, mark, makeWay: () => {}, show: () => {}, view, close }
  const doc = new Y.Doc()
  const page = (synced: boolean, canvas = false, editor: NoteEditor | null = null) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <NoteHistory id="n" doc={doc} synced={synced} canEdit={canEdit} shown={shown} canvas={canvas} editor={editor} onClosed={() => {}} />
      </MemoryRouter>
    </QueryClientProvider>
  )
  const drawn = render(page(true))
  return {
    doc,
    /** The note has not arrived in the document, or now has. */
    arrived: (synced: boolean) => drawn.rerender(page(synced)),
    /** The note is shown as its canvas or its page, with the editor that has drawn it, if one has. */
    as: (canvas: boolean, editor: NoteEditor | null) => drawn.rerender(page(true, canvas, editor)),
    /** Something changed elsewhere, and everything of the notes is asked for again. */
    again: () => client.invalidateQueries({ queryKey: ["human-notes"] }),
  }
}

/** For a step that waits on several readings, on a loaded machine. */
const SLOW = { timeout: 5_000 }

const row = (name: RegExp) => screen.findByRole("button", { name })

beforeAll(async () => { await preloadDialogPopup() })

beforeEach(() => {
  view.mockReset()
  raised.mockReset()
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

  it("counts no line in a note that has not arrived, and counts once it has", async () => {
    asked.noteChanges.mockResolvedValue({ changes: [change("c1", { blocks: ["not-here"] })] })
    const history = open(true)
    history.arrived(false)
    await screen.findByText("Ada Fox")
    expect(document.querySelector("[data-change]")?.textContent).toContain("changed the note")
    history.arrived(true)
    await waitFor(() => expect(document.querySelector("[data-change]")?.textContent).toContain("removed 1 line"))
  })

  it("words no row again as a line is typed into, and does as a line is added", async () => {
    const history = open(true)
    const blocks = history.doc.getMap<Y.Map<unknown>>("blocks")
    const under = new Y.Array<string>()
    const block = (id: string, flavour: string, children = new Y.Array<string>()) =>
      blocks.set(id, new Y.Map<unknown>([["sys:flavour", flavour], ["sys:children", children], ["prop:text", new Y.Text("peas")]]))
    const line = (id: string) => {
      block(id, "affine:paragraph")
      under.push([id])
    }
    block("page", "affine:page", under)
    line("one")
    await screen.findByText("Ada Fox")
    const typed = () => new Promise((done) => setTimeout(done, 700))
    await typed()
    const before = looked.times
    blocks.get("one")!.set("prop:text", new Y.Text("beans"))
    await typed()
    expect(looked.times).toBe(before)
    line("two")
    await waitFor(() => expect(looked.times).toBeGreaterThan(before), SLOW)
  })

  it("stops saying a change was taken back once the history shows it standing again, and keeps the focus on its row", async () => {
    asked.undoChange.mockResolvedValue({ changeId: "u", left: [], exact: true })
    const history = open(true)
    const toggle = await row(/Ada Fox/)
    // The list takes the focus a moment after it opens, before which nobody presses anything.
    await waitFor(() => expect(document.activeElement?.tagName).toBe("ASIDE"), SLOW)
    fireEvent.click(toggle)
    const undo = screen.getByRole("button", { name: "Undo this change" })
    asked.noteChanges.mockResolvedValue({ changes: [change("c1", { undoneBy: "u" })] })
    undo.focus()
    fireEvent.click(undo)
    await waitFor(() => expect(screen.getAllByText("The change was taken back.").length).toBeGreaterThan(0), SLOW)
    await waitFor(() => expect(screen.queryByRole("button", { name: "Undo this change" })).toBeNull(), SLOW)
    await waitFor(() => expect(document.activeElement).toBe(toggle), SLOW)
    // Undone from another row, say: it stands again.
    asked.noteChanges.mockResolvedValue({ changes: [change("c1")] })
    await history.again()
    await waitFor(() => expect(screen.queryByText("The change was taken back.")).toBeNull(), SLOW)
    expect(screen.getByRole("button", { name: "Undo this change" })).toBeTruthy()
  }, 30_000)

  it("asks for a version once, whatever changes in the notes meanwhile", async () => {
    asked.noteVersion.mockResolvedValue({ id: "v1", at: AT, title: "Beans", markdown: "By the wall.", canvas: false, omitted: false })
    const history = open(true, { id: "v1", at: AT })
    await screen.findByText("By the wall.")
    await history.again()
    expect(asked.noteVersion).toHaveBeenCalledTimes(1)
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

  it("goes to an open row's line again each time the note is shown the other way", async () => {
    // One line is on the canvas alone, and one on the page too.
    const note = document.body.appendChild(document.createElement("div"))
    note.dataset.noteTab = "n"
    note.innerHTML = '<div class="human-note"><div data-block-id="on-page"></div></div>'
    const scrolled = vi.fn()
    note.querySelector<HTMLElement>("[data-block-id]")!.scrollIntoView = scrolled
    const show = vi.fn()
    const drawn = () => ({ canvas: { show } }) as unknown as NoteEditor
    const history = open(true, null, { lines: ["card-only", "on-page"], opening: 1 })
    await waitFor(() => expect(scrolled).toHaveBeenCalledTimes(1))
    const frames = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(done))))
    // Not until the canvas is drawn.
    history.as(true, null)
    await frames()
    expect(show).not.toHaveBeenCalled()
    history.as(true, drawn())
    await waitFor(() => expect(show).toHaveBeenCalledWith("card-only"))
    // Drawn anew over the same view, it is left where the reader has it.
    history.as(true, drawn())
    await frames()
    expect(show).toHaveBeenCalledTimes(1)
    history.as(false, null)
    await waitFor(() => expect(scrolled).toHaveBeenCalledTimes(2))
    history.as(true, drawn())
    await waitFor(() => expect(show).toHaveBeenCalledTimes(2))
    note.remove()
  })

  it("gets out of the way of something in the note that is to be seen", () => {
    const { result } = renderHook(() => useHistoryShown())
    // Closed, it stays so.
    act(() => result.current.makeWay(false))
    expect(result.current.open).toBe(false)
    act(() => result.current.show())
    act(() => result.current.view({ id: "v1", at: AT }))
    // Beside the note, only the version in its place is left.
    act(() => result.current.makeWay(false))
    expect([result.current.open, result.current.viewing]).toEqual([true, null])
    // Over it, the history goes.
    act(() => result.current.makeWay(true))
    expect(result.current.open).toBe(false)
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

  const TOO_LARGE = "This version is too large to put back."
  const NOT_PUT_BACK = "This version could not be put back. Nothing was changed."
  it.each([
    { refusal: new ApiError(422, TOO_LARGE, "version_too_large"), markdown: "By the wall.", said: `${TOO_LARGE} You can still open it and copy its text.` },
    // Words that are not on the screen are not said to be there to copy.
    { refusal: new ApiError(422, TOO_LARGE, "version_too_large"), markdown: null, said: TOO_LARGE },
    { refusal: new ApiError(422, NOT_PUT_BACK, "version_not_restored"), markdown: "By the wall.", said: NOT_PUT_BACK },
    { refusal: new ApiError(503, "The note could not be reached just now. Try again."), markdown: "By the wall.", said: "The version was not restored. Try again." },
  ])("says of a version not put back: $said", async ({ refusal, markdown, said }) => {
    asked.noteVersion.mockResolvedValue({ id: "v1", at: AT, title: "Beans", markdown, ...(markdown === null && { problem: "unreadable" }), canvas: false, omitted: false })
    asked.restoreVersion.mockRejectedValue(refusal)
    open(true, { id: "v1", at: AT })
    await screen.findByText(markdown ?? /cannot be shown/)
    fireEvent.click(screen.getByRole("button", { name: "Restore this version…" }))
    fireEvent.click(await screen.findByRole("button", { name: "Restore" }))
    await waitFor(() => expect(raised).toHaveBeenCalledWith({ key: "note-restore", level: "error", title: said }))
    // The version stays open.
    expect(view).not.toHaveBeenCalled()
  })

  it("says a version that cannot be shown can still be restored, to somebody who may", async () => {
    asked.noteVersion.mockResolvedValue({ id: "v1", at: AT, markdown: null, problem: "unreadable" })
    open(true, { id: "v1", at: AT })
    expect(await screen.findByText("This version cannot be shown. It can still be restored.")).toBeTruthy()
  })

  it("shows an app in an earlier version as a still box with its name, and starts nothing", async () => {
    setAppDirectory([{ id: "seed-box", name: "Seed box", icon: { svg: false } } as AppRow])
    asked.noteVersion.mockResolvedValue({ id: "v1", at: AT, title: "Beans", markdown: "By the wall.\n\n```app\nseed-box\n```", canvas: false, omitted: false, apps: [{ width: 320, height: 240 }] })
    open(true, { id: "v1", at: AT })
    await screen.findByText("By the wall.")
    const box = document.querySelector<HTMLElement>("[data-note-app-first]")!
    expect([box.textContent, box.style.width, box.style.height]).toEqual(["Seed box", "320px", "240px"])
    expect(box.querySelector("button, a")).toBeNull()
    expect(document.querySelector("[data-note-version] iframe, [data-note-version-words] pre")).toBeNull()
  })

  it("closes on Escape, the version first", async () => {
    asked.noteVersion.mockResolvedValue({ id: "v1", at: AT, markdown: null, problem: "busy" })
    open(true, { id: "v1", at: AT })
    fireEvent.keyDown(screen.getByRole("complementary", { name: "History" }), { key: "Escape" })
    expect(view).toHaveBeenCalledWith(null)
    expect(close).not.toHaveBeenCalled()
  })
})
