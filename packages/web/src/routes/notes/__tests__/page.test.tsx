import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, useLocation } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  listNotes: vi.fn(),
  createNote: vi.fn(),
}))

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      ...actual.api,
      listNotes: mocks.listNotes,
      createNote: mocks.createNote,
    },
  }
})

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
  { path: "product", name: "Product", count: 1 },
  { path: "product/roadmap", name: "Roadmap", count: 0 },
  { path: "research", name: "Research", count: 1 },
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

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{location.pathname}{location.search}</output>
}

beforeEach(() => {
  vi.useRealTimers()
  pick.mockReset()
  localStorage.clear()
  setMobile(false)
  mocks.listNotes.mockReset().mockResolvedValue({ notes: summaries, folders })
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

describe("Notes tab and sidebar", () => {
  const levelOne = () => screen.getAllByRole("heading", { level: 1 }).map((heading) => heading.textContent)
  const listed = () => screen.findByRole("complementary", { name: "Notes" }).then((aside) => within(aside).findByText("Product principles"))

  it("lists updated-desc rows with previews and an icon each, and filters by folder without moving the tab", async () => {
    renderPage()

    await listed()
    expect(within(sidebar()).getByText("Quiet interfaces create room for thought.")).toBeTruthy()
    const row = await noteRow(/Product principles/)
    expect(row.querySelector("[data-note-icon]")?.getAttribute("data-note-icon")).toBe("markdown")

    fireEvent.click(within(sidebar()).getByRole("button", { name: "Product" }))
    expect(within(sidebar()).getByText("Product principles")).toBeTruthy()
    expect(within(sidebar()).queryByText("Interview notes")).toBeNull()
    expect(address()).toBe("/notes")
  })

  it("searches every note whatever folder is picked, and goes back to the folder when the search is cleared", async () => {
    // The gateway answers a search with its matches, and with the folders of those matches alone.
    mocks.listNotes.mockImplementation(async (query?: string) => (query
      ? { notes: [summaries[1]], folders: [folders[2]] }
      : { notes: summaries, folders }))
    renderPage("/notes/f/product")
    await listed()
    expect(within(sidebar()).queryByText("Interview notes")).toBeNull()

    fireEvent.change(within(sidebar()).getByRole("searchbox"), { target: { value: "obvious" } })
    expect(await noteRow(/Interview notes/)).toBeTruthy()
    expect(within(sidebar()).queryByRole("group", { name: "Folders" })).toBeNull()

    fireEvent.change(within(sidebar()).getByRole("searchbox"), { target: { value: "" } })
    expect((await within(sidebar()).findByRole("button", { name: "Product" })).getAttribute("aria-pressed")).toBe("true")
    expect(within(sidebar()).queryByText("Interview notes")).toBeNull()
  })

  it("opens the note picked in the sidebar at its own address, and marks it current", async () => {
    renderPage()
    fireEvent.click(await noteRow(/Interview notes/))

    await waitFor(() => expect(address()).toBe("/notes/all/n/research/interviews"))
    expect((await noteRow(/Interview notes/)).getAttribute("aria-current")).toBe("page")
    expect((await noteRow(/Product principles/)).getAttribute("aria-current")).toBeNull()
  })

  it("can be dragged: the row carries its note's tab", async () => {
    renderPage()
    const set = vi.fn()
    fireEvent.dragStart(await noteRow(/Interview notes/), { dataTransfer: { setData: set, clearData: vi.fn() } })

    expect(set).toHaveBeenCalledWith(PANE_TAB_DND_MIME, JSON.stringify({ groupId: "", tabId: "note:knowledge/research/interviews.md" }))
  })

  it("lists every note when the folder it was on is gone", async () => {
    renderPage("/notes/f/deleted")

    expect(await noteRow(/Product principles/)).toBeTruthy()
    expect(within(sidebar()).getByRole("button", { name: "All Notes" }).getAttribute("aria-pressed")).toBe("true")
  })

  it("creates a new note inside the selected folder, and opens it", async () => {
    renderPage()
    await listed()
    fireEvent.click(within(sidebar()).getByRole("button", { name: "Product" }))
    fireEvent.click(within(sidebar()).getByRole("button", { name: "New note" }))

    await waitFor(() => expect(mocks.createNote).toHaveBeenCalledWith({
      title: "New Note",
      body: "",
      folder: "product",
    }))
    await waitFor(() => expect(address()).toBe("/notes/all/n/product/new-note"))
  })

  it("keeps All Notes selected when creating a note there", async () => {
    setMobile(true)
    renderPage("/notes/all")
    fireEvent.click(await screen.findByRole("button", { name: "New note" }))

    await waitFor(() => expect(mocks.createNote).toHaveBeenCalledWith({
      title: "New Note",
      body: "",
    }))
    await waitFor(() => expect(address()).toBe("/notes/all/n/product/new-note"))
  })

  // A folder's count takes in its sub-folders (the gateway counts every ancestor), so its list does too.
  describe("a folder that only has notes in sub-folders", () => {
    const nested = { ...summaries[0], path: "knowledge/home/garden/soil.md", title: "Soil", folder: "home/garden" }
    const sibling = { ...summaries[1], path: "knowledge/homework/algebra.md", title: "Algebra", folder: "homework" }

    beforeEach(() => {
      mocks.listNotes.mockResolvedValue({
        notes: [nested, sibling],
        folders: [
          { path: "home", name: "home", count: 1 },
          { path: "home/garden", name: "garden", count: 1 },
          { path: "homework", name: "homework", count: 1 },
        ],
      })
    })

    it("lists them in the sidebar, and not those of a folder that only shares its prefix", async () => {
      renderPage("/notes/all")
      await noteRow(/Soil/)
      fireEvent.click(within(sidebar()).getByRole("button", { name: "home" }))

      expect(await noteRow(/Soil/)).toBeTruthy()
      expect(within(sidebar()).queryByRole("link", { name: /Algebra/ })).toBeNull()
    })

    it("lists them on a phone", async () => {
      setMobile(true)
      renderPage("/notes/f/home")

      expect(await screen.findByRole("link", { name: /Soil/ })).toBeTruthy()
      expect(screen.queryByRole("link", { name: /Algebra/ })).toBeNull()
    })
  })

  describe("a refused New note", () => {
    // Braced: a mock returned from a hook would be run as its teardown.
    beforeEach(() => {
      mocks.createNote.mockRejectedValue(new ApiError(500, "disk full"))
    })

    it("says so in the sidebar, and leaves the tab where it was", async () => {
      renderPage("/notes/all")
      await listed()
      fireEvent.click(within(sidebar()).getByRole("button", { name: "New note" }))

      expect((await within(sidebar()).findByRole("alert")).textContent).toBe("The note was not created: disk full")
      expect(address()).toBe("/notes/all")
    })

    it("says so on a phone, and stops saying it once a retry works", async () => {
      setMobile(true)
      renderPage("/notes/all")
      fireEvent.click(await screen.findByRole("button", { name: "New note" }))
      expect((await screen.findByRole("alert")).textContent).toBe("The note was not created: disk full")
      expect(address()).toBe("/notes/all")

      mocks.createNote.mockResolvedValue({ note: { ...summaries[0], body: "", path: "knowledge/product/new-note.md" } })
      fireEvent.click(screen.getByRole("button", { name: "New note" }))
      await waitFor(() => expect(address()).toBe("/notes/all/n/product/new-note"))
      expect(screen.queryByRole("alert")).toBeNull()
    })
  })

  it("quietly indents nested folders according to their path depth", async () => {
    renderPage()

    const nested = await screen.findByRole("button", { name: "Roadmap" })
    expect(nested.style.paddingInlineStart).toBe("26px")
  })

  it("quietly indents nested folders according to their path depth", async () => {
    renderPage()

    const nested = await screen.findByRole("button", { name: "Roadmap" })
    expect(nested.style.paddingInlineStart).toBe("26px")
  })

  describe("beside the workspace's sidebar", () => {
    it("asks for a note to be chosen: each opens in a tab of its own", async () => {
      renderPage("/notes", { inTab: true })

      expect(await screen.findByText("Choose a note to begin writing.")).toBeTruthy()
      expect(levelOne()).toEqual(["Notes"])
      const page = document.querySelector<HTMLElement>("[data-notes-page]")!
      expect(within(page).queryByRole("searchbox")).toBeNull()
      expect(within(page).queryByRole("button", { name: "Show the note list" })).toBeNull()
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

  it("goes from the folders to a list and back on a phone, and opens a note at its own address", async () => {
    setMobile(true)
    renderPage("/notes", { inTab: true })
    expect(await screen.findByRole("heading", { name: "Folders" })).toBeTruthy()
    expect(document.querySelector<HTMLElement>("[data-notes-page]")!.dataset.notesPage).toBe("stacked")

    fireEvent.click(await screen.findByRole("button", { name: "Product" }))
    expect(await screen.findByRole("heading", { name: "Product" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "Folders" }))
    expect(await screen.findByRole("heading", { name: "Folders" })).toBeTruthy()
    expect(address()).toBe("/notes")

    fireEvent.click(screen.getByRole("button", { name: "Product" }))
    fireEvent.click(await screen.findByRole("link", { name: /Product principles/ }))
    await waitFor(() => expect(address()).toBe("/notes/all/n/product/principles"))
  })
})
