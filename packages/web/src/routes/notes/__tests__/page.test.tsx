import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { formatEditedAt } from "../note-editor"

const mocks = vi.hoisted(() => ({
  listNotes: vi.fn(),
  readNote: vi.fn(),
  createNote: vi.fn(),
  updateNote: vi.fn(),
}))

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      ...actual.api,
      listNotes: mocks.listNotes,
      readNote: mocks.readNote,
      createNote: mocks.createNote,
      updateNote: mocks.updateNote,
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
import { queryKeys } from "@/lib/query-keys"
import { NotePage } from "../page"
import NotesSidebar from "../notes-sidebar"
import { InTab } from "@/components/shell/in-tab"
import { CHATS_SECTION, NOTES_SECTION, ShellSectionProvider, type ShellSection } from "@/components/shell/shell-section"
import { TabStateContext } from "@/components/shell/tabs/tab-state"
import { routeTabFor } from "@/components/shell/tabs/route-location"
import { noteDraftKey, persistNoteDraft } from "../note-content"
import { loadLastNotesLocation, persistLastNotesLocation } from "../notes-route"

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

const productDocument = {
  ...summaries[0],
  body: "Objects get cards. Voices get text.",
}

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
const noteRow = (name: RegExp) => within(sidebar()).findByRole("button", { name })
const address = () => screen.getByTestId("location").textContent

function LocationProbe() {
  const location = useLocation()
  return <output data-testid="location">{location.pathname}{location.search}</output>
}

// The body renders as markdown at rest; the textarea only exists in edit mode.
// Notes with a body open in reading mode, so save/draft tests reveal the
// textarea first by clicking the Edit control.
function enterEdit(): HTMLTextAreaElement {
  fireEvent.click(screen.getByRole("button", { name: "Edit note" }))
  return screen.getByLabelText("Note body") as HTMLTextAreaElement
}

beforeEach(() => {
  vi.useRealTimers()
  pick.mockReset()
  localStorage.clear()
  setMobile(false)
  mocks.listNotes.mockReset().mockResolvedValue({ notes: summaries, folders })
  mocks.readNote.mockReset().mockImplementation(async (path: string) => ({
    note: path === productDocument.path
      ? productDocument
      : { ...summaries[1], body: "Research body" },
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
  mocks.updateNote.mockReset().mockImplementation(async (input: {
    path: string; expectedRevision: string; title: string; body: string
  }) => ({
    note: {
      ...productDocument,
      title: input.title,
      body: input.body,
      revision: input.expectedRevision === "revision-1" ? "revision-2" : "revision-3",
    },
  }))
})

afterEach(() => vi.useRealTimers())

describe("Notes page", () => {
  const levelOne = () => screen.getAllByRole("heading", { level: 1 }).map((heading) => heading.textContent)

  it("has one level-1 heading beside an open note, with the note's own `#` below it", async () => {
    mocks.readNote.mockResolvedValue({ note: { ...productDocument, body: "# Body" } })
    renderPage()

    expect(await screen.findByRole("heading", { level: 2, name: "Body" })).toBeTruthy()
    expect(levelOne()).toEqual(["Product principles"])
  })

  it("names an open note in one level-1 heading where the note is alone on screen", async () => {
    setMobile(true)
    mocks.readNote.mockResolvedValue({ note: { ...productDocument, body: "# Body" } })
    renderPage("/notes/all/n/product/principles")

    expect(await screen.findByRole("heading", { level: 2, name: "Body" })).toBeTruthy()
    expect(levelOne()).toEqual(["Product principles"])
  })

  it("lists updated-desc rows with previews in the sidebar, and filters by folder without moving the tab", async () => {
    renderPage()

    expect(await screen.findByDisplayValue("Product principles")).toBeTruthy()
    expect(within(sidebar()).getByText("Quiet interfaces create room for thought.")).toBeTruthy()
    expect(within(sidebar()).getByText("Interview notes")).toBeTruthy()
    const opened = address()

    fireEvent.click(within(sidebar()).getByRole("button", { name: "Product" }))
    expect(within(sidebar()).getByText("Product principles")).toBeTruthy()
    expect(within(sidebar()).queryByText("Interview notes")).toBeNull()
    expect(address()).toBe(opened)
  })

  it("searches every note whatever folder is picked, and goes back to the folder when the search is cleared", async () => {
    // The gateway answers a search with its matches, and with the folders of those matches alone.
    mocks.listNotes.mockImplementation(async (query?: string) => (query
      ? { notes: [summaries[1]], folders: [folders[2]] }
      : { notes: summaries, folders }))
    renderPage("/notes/f/product/n/product/principles")
    await screen.findByDisplayValue("Product principles")
    expect(within(sidebar()).queryByText("Interview notes")).toBeNull()

    fireEvent.change(within(sidebar()).getByRole("searchbox"), { target: { value: "obvious" } })
    expect(await noteRow(/Interview notes/)).toBeTruthy()
    expect(within(sidebar()).queryByRole("group", { name: "Folders" })).toBeNull()

    fireEvent.change(within(sidebar()).getByRole("searchbox"), { target: { value: "" } })
    expect((await within(sidebar()).findByRole("button", { name: "Product" })).getAttribute("aria-pressed")).toBe("true")
    expect(within(sidebar()).queryByText("Interview notes")).toBeNull()
  })

  it("opens a search hit from another folder under All Notes", async () => {
    renderPage("/notes/f/product/n/product/principles")
    await screen.findByDisplayValue("Product principles")
    fireEvent.change(within(sidebar()).getByRole("searchbox"), { target: { value: "notes" } })
    fireEvent.click(await noteRow(/Interview notes/))

    await waitFor(() => expect(address()).toBe("/notes/all/n/research/interviews"))
  })

  it("opens the note picked in the sidebar, and marks it current", async () => {
    renderPage()
    fireEvent.click(await noteRow(/Interview notes/))

    await waitFor(() => expect(address()).toBe("/notes/all/n/research/interviews"))
    expect(await screen.findByDisplayValue("Interview notes")).toBeTruthy()
    expect((await noteRow(/Interview notes/)).getAttribute("aria-pressed")).toBe("true")
  })

  it("follows the folder of the note the tab shows", async () => {
    renderPage("/notes/f/research/n/research/interviews")

    await screen.findByDisplayValue("Interview notes")
    expect(within(sidebar()).getByRole("button", { name: "Research" }).getAttribute("aria-pressed")).toBe("true")
    expect(within(sidebar()).queryByText("Product principles")).toBeNull()
  })

  it("lists every note when the folder it was on is gone", async () => {
    renderPage("/notes/f/deleted")

    expect(await noteRow(/Product principles/)).toBeTruthy()
    expect(within(sidebar()).getByRole("button", { name: "All Notes" }).getAttribute("aria-pressed")).toBe("true")
  })

  it("creates a new note inside the selected folder", async () => {
    renderPage()
    await screen.findByDisplayValue("Product principles")
    fireEvent.click(within(sidebar()).getByRole("button", { name: "Product" }))
    fireEvent.click(within(sidebar()).getByRole("button", { name: "New note" }))

    await waitFor(() => expect(mocks.createNote).toHaveBeenCalledWith({
      title: "New Note",
      body: "",
      folder: "product",
    }))
    await waitFor(() => expect(address()).toBe("/notes/f/product/n/product/new-note"))
  })

  it("keeps All Notes selected when creating a note there", async () => {
    setMobile(true)
    renderPage("/notes/all")
    fireEvent.click(await screen.findByRole("button", { name: "New note" }))

    await waitFor(() => expect(mocks.createNote).toHaveBeenCalledWith({
      title: "New Note",
      body: "",
    }))
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe(
      "/notes/all/n/product/new-note",
    ))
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
      mocks.readNote.mockImplementation(async (path: string) => ({
        note: { ...(path === nested.path ? nested : sibling), body: "Body" },
      }))
    })

    it("lists them in the sidebar, and not those of a folder that only shares its prefix", async () => {
      renderPage("/notes/all")
      await screen.findByDisplayValue("Soil")
      fireEvent.click(within(sidebar()).getByRole("button", { name: "home" }))

      expect(await noteRow(/Soil/)).toBeTruthy()
      expect(within(sidebar()).queryByRole("button", { name: /Algebra/ })).toBeNull()
    })

    it("lists them on a phone", async () => {
      setMobile(true)
      renderPage("/notes/f/home")

      expect(await screen.findByRole("button", { name: /Soil/ })).toBeTruthy()
      expect(screen.queryByRole("button", { name: /Algebra/ })).toBeNull()
    })
  })

  describe("a fresh load of /notes", () => {
    const remember = () => persistLastNotesLocation({ folder: "research", notePath: summaries[1].path, listOpen: true })

    it.each([
      ["beside the sidebar", false],
      ["on a phone", true],
    ])("opens the stored note and folder %s", async (_where, mobile) => {
      setMobile(mobile)
      remember()
      renderPage("/notes")

      await waitFor(() => expect(address()).toBe("/notes/f/research/n/research/interviews"))
      expect(await screen.findByDisplayValue("Interview notes")).toBeTruthy()
      expect(loadLastNotesLocation()?.notePath).toBe(summaries[1].path)
    })

    // The menus reach Notes by pushing or by replacing the entry; neither is a fresh load.
    it.each([["push", false], ["replace", true]])("lands on the folders home when a menu goes there by %s", async (_how, replace) => {
      setMobile(true)
      remember()
      function Menu() {
        const navigate = useNavigate()
        return <button type="button" onClick={() => { void navigate("/notes", { replace }) }}>Menu</button>
      }
      render(
        <QueryClientProvider client={new QueryClient()}>
          <MemoryRouter initialEntries={["/more"]}>
            <Routes>
              <Route path="/more" element={<Menu />} />
              <Route path="/notes/*" element={<NotePage />} />
            </Routes>
            <LocationProbe />
          </MemoryRouter>
        </QueryClientProvider>,
      )
      fireEvent.click(screen.getByRole("button", { name: "Menu" }))

      expect(await screen.findByRole("button", { name: "Research" })).toBeTruthy()
      // The folders are drawn before the effects that could move the tab have run.
      await act(async () => {})
      expect(address()).toBe("/notes")
    })

    it("opens the newest note when the stored one and its folder are gone", async () => {
      persistLastNotesLocation({ folder: "deleted", notePath: "knowledge/deleted/gone.md", listOpen: true })
      renderPage("/notes")

      await waitFor(() => expect(address()).toBe("/notes/all/n/product/principles"))
    })
  })

  describe("a refused New note", () => {
    // Braced: a mock returned from a hook would be run as its teardown.
    beforeEach(() => {
      mocks.createNote.mockRejectedValue(new ApiError(500, "disk full"))
    })

    it("says so in the sidebar, and leaves the tab where it was", async () => {
      renderPage("/notes/all/n/product/principles")
      await screen.findByDisplayValue("Product principles")
      fireEvent.click(within(sidebar()).getByRole("button", { name: "New note" }))

      expect((await within(sidebar()).findByRole("alert")).textContent).toBe("The note was not created: disk full")
      expect(address()).toBe("/notes/all/n/product/principles")
    })

    it("says so on a phone, and stops saying it once a retry works", async () => {
      setMobile(true)
      renderPage("/notes/all")
      fireEvent.click(await screen.findByRole("button", { name: "New note" }))
      expect((await screen.findByRole("alert")).textContent).toBe("The note was not created: disk full")
      expect(address()).toBe("/notes/all")

      mocks.createNote.mockResolvedValue({ note: { ...productDocument, path: "knowledge/product/new-note.md" } })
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

  it("debounces saves, then uses only the acknowledged revision for the next save", async () => {
    renderPage()
    const title = await screen.findByDisplayValue("Product principles")
    const body = enterEdit()
    vi.useFakeTimers()

    fireEvent.change(title, { target: { value: "Product principles revised" } })
    fireEvent.change(body, { target: { value: "First local edit" } })
    await act(async () => vi.advanceTimersByTimeAsync(500))
    expect(mocks.updateNote).toHaveBeenNthCalledWith(1, {
      path: productDocument.path,
      expectedRevision: "revision-1",
      title: "Product principles revised",
      body: "First local edit",
    })

    await act(async () => {})
    fireEvent.change(body, { target: { value: "Second local edit" } })
    await act(async () => vi.advanceTimersByTimeAsync(500))
    expect(mocks.updateNote).toHaveBeenNthCalledWith(2, {
      path: productDocument.path,
      expectedRevision: "revision-2",
      title: "Product principles revised",
      body: "Second local edit",
    })
  })

  it("keeps the local draft on conflict and overwrites only after re-reading the current revision", async () => {
    const current = { ...productDocument, revision: "revision-9", body: "Remote body" }
    mocks.readNote
      .mockResolvedValueOnce({ note: productDocument })
      .mockResolvedValueOnce({ note: current })
    mocks.updateNote
      .mockRejectedValueOnce(new ApiError(409, "conflict"))
      .mockResolvedValueOnce({ note: { ...current, body: "Protected local draft", revision: "revision-10" } })

    renderPage()
    await screen.findByDisplayValue("Product principles")
    const body = enterEdit()
    vi.useFakeTimers()
    fireEvent.change(body, { target: { value: "Protected local draft" } })
    await act(async () => vi.advanceTimersByTimeAsync(500))
    await act(async () => {})
    vi.useRealTimers()

    expect(await screen.findByRole("status", { name: "Note changed elsewhere" })).toBeTruthy()
    expect(localStorage.getItem(noteDraftKey(productDocument.path))).toContain("Protected local draft")
    expect(screen.getByRole("button", { name: "Reload remote note" })).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "Overwrite remote note" }))
    await waitFor(() => expect(mocks.updateNote).toHaveBeenLastCalledWith({
      path: productDocument.path,
      expectedRevision: "revision-9",
      title: "Product principles",
      body: "Protected local draft",
    }))
  })

  it("autosaves a restored stale draft against its persisted base revision", async () => {
    const remote = { ...productDocument, revision: "revision-9", body: "New remote body" }
    mocks.readNote.mockResolvedValue({ note: remote })
    persistNoteDraft(productDocument.path, {
      title: "Product principles",
      body: "Offline local draft",
      baseRevision: "revision-1",
      updatedAt: 42,
    })
    vi.useFakeTimers()

    renderPage("/notes/all/n/product/principles")
    await act(async () => vi.advanceTimersByTimeAsync(10))
    expect(enterEdit().value).toBe("Offline local draft")
    await act(async () => vi.advanceTimersByTimeAsync(500))

    expect(mocks.updateNote).toHaveBeenCalledWith({
      path: productDocument.path,
      expectedRevision: "revision-1",
      title: "Product principles",
      body: "Offline local draft",
    })
  })

  it("refreshes a clean same-path editor when an external revision is refetched", async () => {
    const { client } = renderPage("/notes/all/n/product/principles")
    expect(await screen.findByDisplayValue("Product principles")).toBeTruthy()
    const body = enterEdit()

    const external = {
      ...productDocument,
      title: "Principles from another session",
      body: "Fresh remote body",
      updatedAt: "2026-07-14T10:20:00.000Z",
      revision: "revision-external",
    }
    mocks.readNote.mockResolvedValue({ note: external })
    await act(async () => {
      await client.invalidateQueries({
        queryKey: queryKeys.notes.document(productDocument.path),
      })
    })

    expect(await screen.findByDisplayValue("Principles from another session")).toBeTruthy()
    expect(body.value).toBe("Fresh remote body")
    // Assert against the component's own formatter so this is timezone-agnostic
    // (both render in the ambient TZ; CI runs UTC, dev machines do not).
    expect(screen.getByText(formatEditedAt("2026-07-14T10:20:00.000Z"))).toBeTruthy()
  })

  describe("beside the workspace's sidebar", () => {
    it("is the open note alone: no folders, list or Back of its own", async () => {
      renderPage("/notes/f/product/n/product/principles", { inTab: true })

      expect(await screen.findByText("Objects get cards. Voices get text.")).toBeTruthy()
      const page = document.querySelector<HTMLElement>("[data-notes-page]")!
      expect(page.dataset.notesPage).toBe("editor")
      expect(within(page).queryByRole("searchbox")).toBeNull()
      expect(within(page).queryByRole("button", { name: "Product" })).toBeNull()
      expect(within(page).queryByRole("button", { name: /Back to/ })).toBeNull()
      expect(within(page).queryByRole("button", { name: "Show the note list" })).toBeNull()
    })

    it.each([
      ["the sidebar shows another section", { section: CHATS_SECTION }],
      ["the sidebar is folded", { notesOpen: false }],
    ])("offers the note list from the note when %s", async (_why, shown) => {
      renderPage("/notes/f/product/n/product/principles", { inTab: true, ...shown })

      await screen.findByText("Objects get cards. Voices get text.")
      fireEvent.click(screen.getByRole("button", { name: "Show the note list" }))
      expect(pick).toHaveBeenCalledWith(NOTES_SECTION)
    })

    it("offers the note list when there is no note to show", async () => {
      mocks.listNotes.mockResolvedValue({ notes: [], folders: [] })
      renderPage("/notes", { inTab: true, section: CHATS_SECTION })

      expect(await screen.findByText("Choose a note to begin writing.")).toBeTruthy()
      expect(levelOne()).toEqual(["Notes"])
      fireEvent.click(screen.getByRole("button", { name: "Show the note list" }))
      expect(pick).toHaveBeenCalledWith(NOTES_SECTION)
    })
  })

  it("stacks on a phone inside a tab too", async () => {
    setMobile(true)
    renderPage("/notes", { inTab: true })

    expect(await screen.findByRole("heading", { name: "Folders" })).toBeTruthy()
    expect(document.querySelector<HTMLElement>("[data-notes-page]")!.dataset.notesPage).toBe("stacked")
  })

  it("uses a reversible folder to list to editor stack on mobile", async () => {
    setMobile(true)
    renderPage()
    expect(await screen.findByRole("heading", { name: "Folders" })).toBeTruthy()

    fireEvent.click(await screen.findByRole("button", { name: "Product" }))
    expect(await screen.findByRole("heading", { name: "Product" })).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: /Product principles/ }))
    expect(await screen.findByDisplayValue("Product principles")).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "Back to Product" }))
    expect(await screen.findByRole("heading", { name: "Product" })).toBeTruthy()
    expect(screen.getByTestId("location").textContent).toBe("/notes/f/product")

    fireEvent.click(screen.getByRole("button", { name: "Folders" }))
    expect(await screen.findByRole("heading", { name: "Folders" })).toBeTruthy()
    expect(screen.getByTestId("location").textContent).toBe("/notes")
  })

  it("uses deterministic URL-state back transitions from a direct mobile editor link", async () => {
    setMobile(true)
    renderPage("/notes/f/product/n/product/principles")
    expect(await screen.findByDisplayValue("Product principles")).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "Back to Product" }))
    expect(await screen.findByRole("heading", { name: "Product" })).toBeTruthy()
    expect(screen.getByTestId("location").textContent).toBe("/notes/f/product")

    fireEvent.click(screen.getByRole("button", { name: "Folders" }))
    expect(await screen.findByRole("heading", { name: "Folders" })).toBeTruthy()
    expect(screen.getByTestId("location").textContent).toBe("/notes")
  })

  it("normalizes a note-only mobile direct link back to the All Notes list", async () => {
    setMobile(true)
    renderPage("/notes/n/product/principles")
    expect(await screen.findByDisplayValue("Product principles")).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: "Back to All Notes" }))
    expect(await screen.findByRole("heading", { name: "All Notes" })).toBeTruthy()
    expect(screen.getByTestId("location").textContent).toBe("/notes/all")
  })
})
