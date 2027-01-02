import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  get: vi.fn(),
  listHumanNotes: vi.fn(),
  copyNote: vi.fn(),
  openNote: vi.fn(),
  session: null as unknown,
  makeNote: vi.fn(),
  member: null as null | { user: { id: string }; boards: [] },
}))

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, get: mocks.get, api: { ...actual.api, listHumanNotes: mocks.listHumanNotes } }
})
vi.mock("../human/api", async (importOriginal) => ({ ...await importOriginal<typeof import("../human/api")>(), copyNote: mocks.copyNote, makeNote: mocks.makeNote, openNote: mocks.openNote }))
vi.mock("../human/sessions", () => ({ holdNote: () => ({ session: mocks.session, release: () => {} }) }))
vi.mock("@/hooks/use-principal", () => ({ useMember: () => mocks.member }))
vi.mock("../note-shell", () => ({ useNotesShell: () => ({ stacked: false }), useIsDark: () => false, isPhone: () => false }))

import { preloadDialogPopup } from "@/components/ui/dialog"
import { ApiError } from "@/lib/api"
import { Doc } from "yjs"
import { useFirstNoteWarning } from "../first-note"
import NotePage from "../human/note-page"
import { useNewNote } from "../new-note"

const TITLE = "The company’s agents can read and edit your notes"
const make = vi.fn()

function Button({ closed }: { closed?: boolean }) {
  const first = useFirstNoteWarning()
  return (
    <>
      <button type="button" onClick={() => first.before(make, closed)}>New</button>
      {first.warning}
    </>
  )
}

const within = (children: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><MemoryRouter>{children}</MemoryRouter></QueryClientProvider>)
const draw = (closed?: boolean) => within(<Button closed={closed} />)

/** Time passes, so that the words of the warning have been there to be read. */
let skipped = 0
const settle = () => { skipped += 1000 }
/** Long enough for a press that was counted to have made the note. */
const sending = () => act(() => new Promise<void>((resolve) => { setTimeout(resolve, 20) }))
const create = async () => fireEvent.click(await screen.findByRole("button", { name: "Create note" }))
const press = () => fireEvent.click(screen.getByRole("button", { name: "New" }))
const shared = { id: "s1", role: "viewer" }

beforeEach(() => {
  mocks.member = null
  make.mockReset()
  mocks.listHumanNotes.mockReset().mockResolvedValue({ notes: [shared] })
  mocks.get.mockReset().mockResolvedValue({ items: [] })
  mocks.copyNote.mockReset().mockResolvedValue({ note: { id: "copy1" } })
  mocks.makeNote.mockReset().mockResolvedValue({ note: { id: "made1" } })
  const now = Date.now.bind(Date)
  vi.spyOn(Date, "now").mockImplementation(() => now() + skipped)
})
// The dialog is a chunk of its own: fetched before the first test, which would otherwise wait on it.
beforeAll(async () => { await preloadDialogPopup() }, 60_000)
afterEach(() => {
  cleanup()
  vi.mocked(Date.now).mockRestore()
})

describe("before the operator's first note", () => {
  it("says who can read it, and Cancel makes nothing", async () => {
    draw()
    press()
    await screen.findByText(TITLE)
    expect(screen.getByText(/This note starts open to them\. You can lock it or close it to agents at any time\./)).toBeTruthy()
    expect(screen.getByText("What can go wrong")).toBeTruthy()
    expect(screen.getByText(/^What it reads can trick it into that/)).toBeTruthy()
    // Said once, above the press.
    expect(screen.queryByText("An agent that can read this note can repeat it elsewhere.")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    await waitFor(() => expect(screen.queryByText(TITLE)).toBeNull())
    expect(make).not.toHaveBeenCalled()
    // Still their first: said again.
    press()
    await screen.findByText(TITLE)
  })

  it("makes the note once agreed to", async () => {
    draw()
    press()
    await screen.findByText(TITLE)
    settle()
    await create()
    expect(make).toHaveBeenCalledTimes(1)
    await waitFor(() => expect(screen.queryByText(TITLE)).toBeNull())
  })

  it("counts no press and no dismissal just after the warning comes up", async () => {
    draw()
    press()
    await create()
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })
    await sending()
    expect(make).not.toHaveBeenCalled()
    expect(screen.getByText(TITLE)).toBeTruthy()
    settle()
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" })
    await waitFor(() => expect(screen.queryByText(TITLE)).toBeNull())
    expect(make).not.toHaveBeenCalled()
  })

  it("does not say that a copy of a closed note starts open", async () => {
    draw(true)
    press()
    await screen.findByText(/this copy stays closed/)
    expect(screen.queryByText(/This note starts open/)).toBeNull()
  })

  it.each([
    ["they have a note of their own", () => mocks.listHumanNotes.mockResolvedValue({ notes: [shared, { id: "n1", role: "owner" }] })],
    ["they are not the operator", () => mocks.get.mockRejectedValue(new ApiError(404, "Not found"))],
    ["they are a board member", () => { mocks.member = { user: { id: "m" }, boards: [] } }],
  ])("is not said where %s", async (_when, arrange) => {
    arrange()
    draw()
    press()
    await waitFor(() => expect(make).toHaveBeenCalledTimes(1))
    expect(screen.queryByText(TITLE)).toBeNull()
  })

  it("makes one note of two quick presses where none is due", async () => {
    mocks.listHumanNotes.mockResolvedValue({ notes: [{ id: "n1", role: "owner" }] })
    draw()
    press()
    press()
    await waitFor(() => expect(make).toHaveBeenCalled())
    await sending()
    expect(make).toHaveBeenCalledTimes(1)
  })

  it("is said where that cannot be told, and one press asks once", async () => {
    mocks.listHumanNotes.mockRejectedValue(new ApiError(500, "no"))
    draw()
    press()
    press()
    await screen.findByText(TITLE)
    await act(async () => {})
    expect(mocks.listHumanNotes).toHaveBeenCalledTimes(1)
    expect(make).not.toHaveBeenCalled()
  })
})

describe("where a person's note is made", () => {
  function NewNote() {
    const note = useNewNote()
    return <><button type="button" onClick={note.make}>New</button>{note.warning}</>
  }

  /** The page of a note closed to agents that takes no new writer, which offers a copy. No editor: nothing is synced. */
  beforeEach(() => {
    const view = { doc: new Doc(), link: { status: "ended", end: "worn", edit: false, synced: false, people: [] }, offers: [] }
    mocks.session = { noteId: "n9", snapshot: view, subscribe: () => () => {}, actions: { settle: () => {}, act: () => {} }, files: { waiting: 0, dismiss: () => {} }, dismiss: () => {} }
    mocks.openNote.mockResolvedValue({ note: { id: "n9", role: "owner", title: "Plan", folder: "", closedToAgents: true }, markdown: "", apps: [], stopped: [] })
  })

  it.each([
    ["New note", <NewNote key="new" />, "New", () => mocks.makeNote],
    ["a copy", <NotePage key="copy" id="n9" tabId="t" />, "Make a copy", () => mocks.copyNote],
  ])("is warned of first by %s", async (_way, screenOf, name, made) => {
    within(screenOf)
    // The page has the button before it has the note, so the note is waited for.
    if (name === "Make a copy") await screen.findByText("My notes")
    fireEvent.click(screen.getByRole("button", { name }))
    await screen.findByText(TITLE)
    // A copy of a note closed to agents is closed too, and is not said to start open.
    expect(screen.queryByText(/this copy stays closed/) !== null).toBe(name === "Make a copy")
    await sending()
    expect(made()).not.toHaveBeenCalled()
    settle()
    await create()
    await waitFor(() => expect(made()).toHaveBeenCalledTimes(1))
  })
})
