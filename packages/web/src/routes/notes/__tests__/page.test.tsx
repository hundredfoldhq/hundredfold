import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listNotes: vi.fn(),
  createNote: vi.fn(),
  listHumanNotes: vi.fn(),
  searchHumanNotes: vi.fn(),
  member: null as null | { user: { id: string }; boards: [] },
  makeNote: vi.fn(),
}))

vi.mock("../human/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../human/api")>(),
  makeNote: mocks.makeNote,
}))

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      ...actual.api,
      listNotes: mocks.listNotes,
      createNote: mocks.createNote,
      listHumanNotes: mocks.listHumanNotes,
      searchHumanNotes: mocks.searchHumanNotes,
    },
  }
})

vi.mock("@/hooks/use-principal", () => ({ useMember: () => mocks.member }))

vi.mock("@/components/page-layout", () => ({
  PageLayout: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}))

vi.mock("@/hooks/use-stt", () => ({
  useStt: () => ({
    state: "idle", analyser: null, unavailableReason: null,
    error: null,
    handleMicClick: vi.fn(), startRecording: vi.fn(),
    stopRecording: vi.fn(async () => null), cancelRecording: vi.fn(),
    dismissUnavailable: vi.fn(), dismissError: vi.fn(),
  }),
}))

vi.mock("@/hooks/use-gateway", () => ({
  useGateway: () => ({
    connected: true,
    connectionSeq: 1,
    skillsVersion: 1,
    subscribe: vi.fn(() => vi.fn()),
  }),
}))

import { ApiError } from "@/lib/api"
import { NotePage } from "../page"
import NotesSidebar from "../notes-sidebar"
import { chooseNotes } from "../shelf-state"
import { takeAsked } from "@/lib/find-in-note"
import type { HumanNote } from "../types"
import { PANE_TAB_DND_MIME } from "@/routes/chat/layout/pane-tab-dnd"
import { InTab } from "@/components/shell/in-tab"
import { CHATS_SECTION, NOTES_SECTION, ShellSectionProvider, type ShellSection } from "@/components/shell/shell-section"
import { TabStateContext } from "@/components/shell/tabs/tab-state"
import { routeTabFor } from "@/components/shell/tabs/route-location"

const summaries = [
  {
    path: "knowledge/product/principles.md",
    title: "Product principles",
    preview: "Quiet interfaces create room for thought.",
    folder: "product",
    updatedAt: "2026-07-14T08:42:00.000Z",
    revision: "revision-1",
  },
  {
    path: "knowledge/research/interviews.md",
    title: "Interview notes",
    preview: "The next action should stay obvious.",
    folder: "research",
    updatedAt: "2026-07-10T12:00:00.000Z",
    revision: "revision-r1",
  },
]

const folders = [
  { path: "product", name: "product", count: 1 },
  { path: "research", name: "research", count: 1 },
]

/** A third note, in a folder inside `product`. */
const withDeep = [...summaries, { ...summaries[0]!, path: "knowledge/product/deep/plan.md", title: "Deep plan", folder: "product/deep", revision: "revision-d" }]

/** A stand-in for `GET /api/human-notes`, which the gateway does not answer yet. */
const person = (id: string, title: string, more: Partial<HumanNote> = {}): HumanNote => ({
  id, title, folder: "", updatedAt: "2026-07-12T10:00:00.000Z", preview: `${title}, in a line.`, hasCanvas: false, role: "owner", ...more,
})
const people = [
  person("h1", "Release plan", { folder: "Work", hasCanvas: true, updatedAt: "2026-07-13T10:00:00.000Z" }),
  person("h2", "Reading list", { locked: true, closedToAgents: true }),
  person("h3", "Old draft", { deletedAt: "2026-07-01T00:00:00.000Z" }),
  person("h4", "Launch budget", { role: "viewer", owner: { id: "u2", name: "Ada Fox" }, folder: "Money" }),
]

function setMobile(matches: boolean) {
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    value: vi.fn().mockImplementation(() => ({
      matches,
      media: "(max-width: 1023px)",
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  })
}

const pick = vi.fn()

/** The workspace around the Notes tab: its section, the tab's state from the address, and the section's sidebar. */
function Workspace({ section, notesOpen, inTab }: { section: string; notesOpen: boolean; inTab: boolean }) {
  const location = useLocation()
  const tab = routeTabFor(location)
  const shell: ShellSection = { section, notesOpen, pick, addressOf: (href) => href }
  return (
    <TabStateContext.Provider value={tab ? { [tab.tabId]: tab.state } : {}}>
      <ShellSectionProvider value={shell}>
        {/* A phone has no sidebar. */}
        {!window.matchMedia("").matches && section === NOTES_SECTION && notesOpen ? <NotesSidebar /> : null}
        {inTab ? <InTab><NotePage /></InTab> : <NotePage />}
      </ShellSectionProvider>
    </TabStateContext.Provider>
  )
}

function renderPage(entry = "/notes", { inTab = false, section = NOTES_SECTION, notesOpen = true }: { inTab?: boolean; section?: string; notesOpen?: boolean } = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rendered = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <Workspace section={section} notesOpen={notesOpen} inTab={inTab} />
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { ...rendered, client }
}

const sidebar = () => screen.getByRole("complementary", { name: "Notes" })
const noteRow = (name: RegExp) => within(sidebar()).findByRole("link", { name })
const address = () => screen.getByTestId("location").textContent

let goTo: NavigateFunction

function LocationProbe() {
  goTo = useNavigate()
  const location = useLocation()
  return <output data-testid="location">{location.pathname}{location.search}</output>
}

beforeEach(() => {
  vi.useRealTimers()
  pick.mockReset()
  localStorage.clear()
  setMobile(false)
  chooseNotes({ filter: "all", folder: "" })
  mocks.member = null
  mocks.listHumanNotes.mockReset().mockResolvedValue({ notes: people })
  mocks.listNotes.mockReset().mockResolvedValue({ notes: summaries, folders })
  // The gateway looks through the whole of each note: here the title and the first line stand for it.
  mocks.searchHumanNotes.mockReset().mockImplementation(async (query: string) => ({
    notes: people.filter((note) => `${note.title} ${note.preview}`.toLowerCase().includes(query.toLowerCase()))
      .map((note) => ({ ...note, found: { snippet: `<mark>${query}</mark> in ${note.title}` } })),
  }))
  mocks.createNote.mockReset().mockResolvedValue({
    note: {
      path: "knowledge/product/new-note.md",
      title: "New Note",
      preview: "",
      folder: "product",
      updatedAt: "2026-07-14T09:00:00.000Z",
      revision: "revision-new",
      body: "",
    },
  })
})

afterEach(() => vi.useRealTimers())

const levelOne = () => screen.getAllByRole("heading", { level: 1 }).map((heading) => heading.textContent)
const within_ = () => within(sidebar())
const shelf = (name: string) => within_().getByRole("region", { name })
const choose = (name: string) => fireEvent.click(within_().getByRole("radio", { name }))
const fold = (name: string | RegExp) => within_().getByRole("button", { name })
const titles = (scope: HTMLElement) => within(scope).queryAllByRole("link").map((link) => link.querySelector(".truncate")!.textContent)
/** The list is drawn once both kinds have answered. */
const listed = async () => {
  await within(await screen.findByRole("complementary", { name: "Notes" })).findByRole("link", { name: /Reading list/ })
  await within_().findByRole("button", { name: /Agents’ notes\s*2/ })
}

describe("the sidebar's one list", () => {
  it("holds the reader's notes, then those shared with them, then agents' notes folded with a count", async () => {
    renderPage()
    await listed()

    expect(within_().getAllByRole("region").map((region) => region.getAttribute("aria-label"))).toEqual(["My notes", "Shared with me", "Agents’ notes"])
    // Folders first, open in place; then the notes outside them, newest first.
    expect(titles(shelf("My notes"))).toEqual(["Release plan", "Reading list", "Old draft"])
    expect(fold("Work").getAttribute("aria-expanded")).toBe("true")
    expect(titles(shelf("Shared with me"))).toEqual(["Launch budget"])
    expect(fold(/Agents’ notes/).getAttribute("aria-expanded")).toBe("false")
    expect(titles(shelf("Agents’ notes"))).toEqual([])
  })

  it("gives a note one line: its icon, its title and its marks, with no preview or date", async () => {
    renderPage()
    await listed()

    const icon = async (name: RegExp) => (await noteRow(name)).querySelector("[data-note-icon]")?.getAttribute("data-note-icon")
    expect(await icon(/Release plan/)).toBe("canvas")
    expect(await icon(/Reading list/)).toBe("page")
    expect(sidebar().textContent).not.toContain("in a line.")

    const marks = async (name: RegExp) => within(await noteRow(name)).queryAllByRole("img").map((mark) => mark.getAttribute("aria-label"))
    expect(await marks(/Reading list/)).toEqual(["Locked", "Closed to agents"])
    expect(await marks(/Old draft/)).toEqual(["Deleted"])
    expect(await marks(/Launch budget/)).toEqual(["Ada Fox"])
    expect(await marks(/Release plan/)).toEqual([])
  })

  it("leaves Shared with me out while there is nothing in it", async () => {
    mocks.listHumanNotes.mockResolvedValue({ notes: [] })
    renderPage()

    expect(await within(sidebar()).findByText("No notes of your own yet.")).toBeTruthy()
    expect(within_().queryByRole("region", { name: "Shared with me" })).toBeNull()
  })

  it("is what somebody with no notes of their own sees while the gateway has no route for them", async () => {
    mocks.listHumanNotes.mockRejectedValue(new ApiError(404, "not found"))
    renderPage()

    expect(await within(sidebar()).findByText("No notes of your own yet.")).toBeTruthy()
    expect(within_().queryByText("Notes could not be loaded.")).toBeNull()
  })

  it("opens agents' folders in place, and remembers what was opened on the device", async () => {
    const first = renderPage()
    await listed()
    fireEvent.click(fold(/Agents’ notes/))
    expect(titles(shelf("Agents’ notes"))).toEqual([])
    fireEvent.click(fold("product"))
    expect(titles(shelf("Agents’ notes"))).toEqual(["Product principles"])
    fireEvent.click(fold("Work"))
    first.unmount()

    renderPage()
    expect(await noteRow(/Product principles/)).toBeTruthy()
    expect(within_().queryByRole("link", { name: /Release plan/ })).toBeNull()
    expect(localStorage.getItem("hundredfold:notes-folds:v1")).not.toMatch(/principles|Release plan/)
  })

  it("opens by itself what holds the open note, and marks the note", async () => {
    renderPage("/notes/all/n/research/interviews")

    const row = await noteRow(/Interview notes/)
    expect(row.getAttribute("aria-current")).toBe("page")
    // It can be folded again while the note is still open.
    fireEvent.click(fold(/Agents’ notes/))
    expect(within_().queryByRole("link", { name: /Interview notes/ })).toBeNull()
  })

  it("shows the note brought to the front again, though it is filed beside the one before", async () => {
    const beside = { ...summaries[0]!, path: "knowledge/product/voice.md", title: "Voice and tone", revision: "revision-v" }
    mocks.listNotes.mockResolvedValue({ notes: [...summaries, beside], folders })
    renderPage("/notes/all/n/product/principles")
    await noteRow(/Product principles/)
    fireEvent.click(fold(/Agents’ notes/))
    expect(within_().queryByRole("link", { name: /Voice and tone/ })).toBeNull()

    // As pressing its tab does.
    act(() => { void goTo("/notes/all/n/product/voice") })

    expect((await noteRow(/Voice and tone/)).getAttribute("aria-current")).toBe("page")
  })

  it("opens the note pressed at its own address, and can be dragged to a tab", async () => {
    renderPage()
    await listed()
    const set = vi.fn()
    fireEvent.dragStart(await noteRow(/Release plan/), { dataTransfer: { setData: set, clearData: vi.fn() } })
    expect(set).toHaveBeenCalledWith(PANE_TAB_DND_MIME, JSON.stringify({ groupId: "", tabId: "note:people/h1" }))

    fireEvent.click(await noteRow(/Release plan/))
    await waitFor(() => expect(address()).toBe("/notes/people/h1"))
    expect((await noteRow(/Release plan/)).getAttribute("aria-current")).toBe("page")
  })

  it("goes to the overview when the word Notes is pressed", async () => {
    renderPage("/notes/people/h2")
    await listed()
    fireEvent.click(within_().getByRole("button", { name: "Notes" }))

    await waitFor(() => expect(address()).toBe("/notes"))
  })
})

describe("the list by keyboard", () => {
  const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key })
  const at = () => document.activeElement!.getAttribute("data-note-row") ?? document.activeElement!.textContent

  it("goes down from the search, up and down the rows, and opens and folds with right and left", async () => {
    renderPage()
    await listed()

    within_().getByRole("searchbox").focus()
    press("ArrowDown")
    expect(at()).toBe("Work")
    press("ArrowDown")
    expect(at()).toBe("people/h1")
    // Left on a note goes to its folder; left again folds it, right opens it.
    press("ArrowLeft")
    expect(at()).toBe("Work")
    press("ArrowLeft")
    expect(fold("Work").getAttribute("aria-expanded")).toBe("false")
    press("ArrowRight")
    expect(fold("Work").getAttribute("aria-expanded")).toBe("true")
    press("ArrowRight")
    expect(at()).toBe("people/h1")

    press("End")
    expect(at()).toContain("Agents’ notes")
    press("ArrowDown")
    expect(at()).toContain("Agents’ notes")
    press("ArrowRight")
    expect(fold(/Agents’ notes/).getAttribute("aria-expanded")).toBe("true")
    press("ArrowDown")
    press("ArrowRight")
    press("ArrowDown")
    const deepest = at()
    press("ArrowLeft")
    press("ArrowLeft")
    press("ArrowLeft")
    expect(at()).toContain("Agents’ notes")
    expect(deepest).not.toContain("Agents’ notes")
    press("Home")
    expect(at()).toBe("Work")
  })
})

describe("the filter", () => {
  it("shows one kind alone, with no heading of its own", async () => {
    renderPage()
    await listed()

    choose("Mine")
    expect(titles(sidebar())).toEqual(["Release plan", "Reading list", "Old draft"])
    expect(within_().queryByRole("heading", { level: 3 })).toBeNull()
    choose("Shared")
    expect(titles(sidebar())).toEqual(["Launch budget"])
    // Alone, agents' notes are open, folders and all.
    choose("Agents")
    expect(titles(sidebar())).toEqual(["Product principles", "Interview notes"])
  })

  it("says that nothing is shared when that is all it was asked to show", async () => {
    mocks.listHumanNotes.mockResolvedValue({ notes: [] })
    renderPage()
    choose("Shared")

    expect(await within(sidebar()).findByText("Nothing has been shared with you.")).toBeTruthy()
  })

  it("decides what a search covers, and the search says so", async () => {
    mocks.listNotes.mockImplementation(async (query?: string) => (query ? { notes: [summaries[1]], folders: [] } : { notes: summaries, folders }))
    renderPage()
    await listed()

    const search = (words: string) => fireEvent.change(within_().getByRole("searchbox"), { target: { value: words } })
    expect(within_().getByRole("searchbox", { name: "Search all notes" })).toBeTruthy()
    search("re")
    await waitFor(() => expect(titles(sidebar())).toEqual(["Release plan", "Reading list", "Interview notes"]))

    choose("Shared")
    expect(within_().getByRole("searchbox", { name: "Search shared notes" })).toBeTruthy()
    search("budget")
    await waitFor(() => expect(titles(sidebar())).toEqual(["Launch budget"]))
    choose("Mine")
    expect(await within_().findByText("No notes match this search.")).toBeTruthy()
    choose("Agents")
    expect(within_().getByRole("searchbox", { name: "Search agents’ notes" })).toBeTruthy()
    await within_().findByRole("link", { name: /Interview notes/ })
    expect(mocks.listNotes).toHaveBeenCalledWith("budget")
  })
})

describe("what a search finds", () => {
  const search = (words: string) => fireEvent.change(within_().getByRole("searchbox"), { target: { value: words } })

  it("shows the words found, and hands them to the page of a note that is pressed", async () => {
    renderPage()
    await listed()

    search("budget")
    const row = await within_().findByRole("link", { name: /Launch budget/ })
    expect(row.querySelector("[data-note-snippet] mark")!.textContent).toBe("budget")
    // A click for another window or tab leaves the words with nobody.
    for (const held of [{ ctrlKey: true }, { metaKey: true }, { shiftKey: true }]) {
      fireEvent.click(row, held)
      expect(takeAsked("h4")).toBeUndefined()
    }
    fireEvent.click(row)

    expect(takeAsked("h4")).toEqual({ words: "budget" })
    expect(localStorage.length === 0 || !JSON.stringify(localStorage).includes("budget")).toBe(true)
  })

  it("shows the words found in an agents' note too", async () => {
    mocks.listNotes.mockImplementation(async (query?: string) => (query
      ? { notes: [{ ...summaries[1], found: { snippet: "one <mark>week</mark> each" } }], folders: [] }
      : { notes: summaries, folders }))
    renderPage()
    await listed()

    choose("Agents")
    search("week")

    await waitFor(() => expect(sidebar().querySelector("[data-note-snippet]")?.textContent).toBe("one week each"))
  })

  it("puts an agents' note with a word in its title first", async () => {
    renderPage()
    await listed()

    choose("Agents")
    search("interview")

    await waitFor(() => expect(titles(sidebar())).toEqual(["Interview notes", "Product principles"]))
  })
})

describe("New note", () => {
  const newNote = () => within_().queryByRole("button", { name: "New note" })

  it("is offered from every filter but Shared", async () => {
    renderPage()
    await listed()

    for (const name of ["All", "Mine", "Agents"]) {
      choose(name)
      expect(newNote()).toBeTruthy()
    }
    choose("Shared")
    expect(newNote()).toBeNull()
  })

  it.each(["All", "Mine"])("makes a person's note from %s, and opens it", async (filter) => {
    mocks.makeNote.mockResolvedValue({ note: { id: "made1" } })
    renderPage()
    await listed()
    choose(filter)
    fireEvent.click(newNote()!)

    await waitFor(() => expect(address()).toBe("/notes/people/made1"))
    expect(mocks.createNote).not.toHaveBeenCalled()
  })

  it("makes an agent's note in the folder last opened, and opens it", async () => {
    renderPage()
    await listed()
    choose("Agents")
    fireEvent.click(fold("product"))
    fireEvent.click(fold("product"))
    fireEvent.click(newNote()!)

    await waitFor(() => expect(mocks.createNote).toHaveBeenCalledWith({ title: "New Note", body: "", folder: "product" }))
    await waitFor(() => expect(address()).toBe("/notes/all/n/product/new-note"))
  })

  it("makes it at the top when no folder is open, or the open one was folded", async () => {
    renderPage()
    await listed()
    choose("Agents")
    fireEvent.click(fold("product"))
    fireEvent.click(newNote()!)

    await waitFor(() => expect(mocks.createNote).toHaveBeenCalledWith({ title: "New Note", body: "" }))
  })

  // Alone, every folder starts open, so the first press on one closes it.
  it.each([
    ["another folder is closed", ["research", "research", "product"], "research"],
    ["the chosen folder is closed, for the one that holds it", ["deep", "deep", "deep"], "product"],
    ["a folder holding the chosen one is closed, for the top", ["deep", "deep", "product"], undefined],
  ])("keeps New where the reader is when %s", async (_when, presses, folder) => {
    mocks.listNotes.mockResolvedValue({ notes: withDeep, folders: [...folders, { path: "product/deep", name: "deep", count: 1 }] })
    renderPage()
    await within(await screen.findByRole("complementary", { name: "Notes" })).findByRole("button", { name: /Agents’ notes\s*3/ })
    choose("Agents")
    for (const name of presses) fireEvent.click(fold(name))
    fireEvent.click(newNote()!)

    await waitFor(() => expect(mocks.createNote).toHaveBeenCalledWith({ title: "New Note", body: "", ...(folder ? { folder } : {}) }))
  })

  describe("when refused", () => {
    // Braced: a mock returned from a hook would be run as its teardown.
    beforeEach(() => {
      mocks.createNote.mockRejectedValue(new ApiError(500, "disk full"))
    })

    it("says so in the sidebar, and leaves the tab where it was", async () => {
      renderPage("/notes")
      await listed()
      choose("Agents")
      fireEvent.click(newNote()!)

      expect((await within_().findByRole("alert")).textContent).toBe("The note was not created: disk full")
      expect(address()).toBe("/notes")
    })

    it("says so on a phone, and stops saying it once a retry works", async () => {
      setMobile(true)
      renderPage("/notes")
      fireEvent.click(screen.getByRole("radio", { name: "Agents" }))
      fireEvent.click(await screen.findByRole("button", { name: "New note" }))
      expect((await screen.findByRole("alert")).textContent).toBe("The note was not created: disk full")

      mocks.createNote.mockResolvedValue({ note: { ...summaries[0], body: "", path: "knowledge/product/new-note.md" } })
      fireEvent.click(screen.getByRole("button", { name: "New note" }))
      await waitFor(() => expect(address()).toBe("/notes/all/n/product/new-note"))
      expect(screen.queryByRole("alert")).toBeNull()
    })
  })
})

describe("a board member", () => {
  beforeEach(() => { mocks.member = { user: { id: "u1" }, boards: [] } })

  it("sees no agents' notes and no Agents filter, and asks for none", async () => {
    renderPage("/notes", { inTab: true })
    await within(await screen.findByRole("complementary", { name: "Notes" })).findByRole("link", { name: /Reading list/ })

    expect(within_().getAllByRole("radio").map((radio) => radio.textContent)).toEqual(["All", "Mine", "Shared"])
    expect(screen.queryByText(/Agents/)).toBeNull()
    expect(within_().getByRole("button", { name: "New note" })).toBeTruthy()
    expect(mocks.listNotes).not.toHaveBeenCalled()
  })

  it("is not left on the Agents filter somebody else chose", async () => {
    chooseNotes({ filter: "agents" })
    renderPage()

    expect((await within(sidebar()).findByRole("radio", { name: "All" })).getAttribute("aria-checked")).toBe("true")
  })
})

describe("the overview", () => {
  const overview = () => document.querySelector<HTMLElement>("[data-notes-overview]")!
  const part = (name: string) => within(overview()).getByRole("region", { name })
  const cards = (name: string) => [...part(name).querySelectorAll("[data-note-card]")].map((card) => card.getAttribute("data-note-card"))
  const rows = () => within(part("Agents’ notes")).getAllByRole("row").slice(1).map((row) => [...row.querySelectorAll("td")].slice(0, 2).map((cell) => cell.textContent))
  const many = Array.from({ length: 7 }, (_, index) => ({
    ...summaries[0], path: `knowledge/log/day-${index}.md`, title: `Day ${index}`, folder: "log", updatedAt: `2026-07-0${index + 1}T08:00:00.000Z`,
  }))

  beforeEach(() => { mocks.listNotes.mockResolvedValue({ notes: many, folders: [{ path: "log", name: "log", count: 7 }] }) })

  it("shows every kind: people's notes as cards, and the five agents' notes changed last as files", async () => {
    renderPage("/notes", { inTab: true })
    await within(overview()).findByRole("table")
    await within(overview()).findByRole("region", { name: "Shared with me" })

    expect(levelOne()).toEqual(["Notes"])
    expect(cards("My notes")).toEqual(["note:people/h1", "note:people/h2", "note:people/h3"])
    expect(cards("Shared with me")).toEqual(["note:people/h4"])
    expect(part("Shared with me").textContent).toContain("Ada Fox")
    expect(part("My notes").textContent).toContain("Release plan, in a line.")
    expect(rows()).toEqual([["Day 6", "log/day-6.md"], ["Day 5", "log/day-5.md"], ["Day 4", "log/day-4.md"], ["Day 3", "log/day-3.md"], ["Day 2", "log/day-2.md"]])
  })

  it("follows the filter, and lists every agents' note when they are alone", async () => {
    renderPage("/notes", { inTab: true })
    await within(overview()).findByRole("table")

    choose("Agents")
    expect(levelOne()).toEqual(["Agents’ notes"])
    expect(rows()).toHaveLength(7)
    expect(overview().querySelector("[data-note-card]")).toBeNull()
    choose("Mine")
    expect(levelOne()).toEqual(["My notes"])
    expect(within(overview()).queryByRole("table")).toBeNull()
    expect(overview().querySelectorAll("[data-note-card]")).toHaveLength(3)
  })

  it.each([
    ["a card", () => fireEvent.click(overview().querySelector('[data-note-card="note:people/h1"]')!), "/notes/people/h1"],
    ["a row", () => fireEvent.click(within(overview()).getByText("log/day-6.md")), "/notes/all/n/log/day-6"],
    ["a row's title", () => fireEvent.click(within(overview()).getByRole("link", { name: "Day 5" })), "/notes/all/n/log/day-5"],
  ])("opens the note picked from %s at its own address", async (_what, press, to) => {
    renderPage("/notes", { inTab: true })
    await within(overview()).findByRole("table")
    await within(overview()).findByRole("region", { name: "Shared with me" })
    press()

    await waitFor(() => expect(address()).toBe(to))
  })

  it("leaves a press with a modifier to the browser, on a row as on its title", async () => {
    renderPage("/notes", { inTab: true })
    await within(overview()).findByRole("table")

    fireEvent.click(within(overview()).getByText("log/day-6.md"), { ctrlKey: true })
    fireEvent.click(within(overview()).getByRole("link", { name: "Day 5" }), { metaKey: true })
    expect(address()).toBe("/notes")
  })

  it.each([
    ["the sidebar shows another section", { section: CHATS_SECTION }],
    ["the sidebar is folded", { notesOpen: false }],
  ])("offers the note list when %s", async (_why, shown) => {
    renderPage("/notes", { inTab: true, ...shown })

    fireEvent.click(await screen.findByRole("button", { name: "Show the note list" }))
    expect(pick).toHaveBeenCalledWith(NOTES_SECTION)
  })
})

describe("on a phone", () => {
  beforeEach(() => setMobile(true))

  it("fills the screen with the same list, filter included, and opens a note at its own address", async () => {
    renderPage("/notes", { inTab: true })
    expect(await screen.findByRole("link", { name: /Release plan/ })).toBeTruthy()
    expect(document.querySelector<HTMLElement>("[data-notes-page]")!.dataset.notesPage).toBe("stacked")
    expect(levelOne()).toEqual(["Notes"])
    expect(screen.getByRole("radiogroup", { name: "Show" })).toBeTruthy()

    fireEvent.click(screen.getByRole("radio", { name: "Agents" }))
    fireEvent.click(await screen.findByRole("link", { name: /Product principles/ }))
    await waitFor(() => expect(address()).toBe("/notes/all/n/product/principles"))
  })

  it("opens the folder an old link names", async () => {
    renderPage("/notes/f/research", { inTab: true })

    expect(await screen.findByRole("link", { name: /Interview notes/ })).toBeTruthy()
    expect(screen.queryByRole("link", { name: /Product principles/ })).toBeNull()
  })
})
