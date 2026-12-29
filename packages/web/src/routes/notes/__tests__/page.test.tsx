import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, useLocation } from "react-router-dom"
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
import { InTab } from "@/components/shell/in-tab"
import { noteDraftKey, persistNoteDraft } from "../note-content"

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

function renderPage(entry = "/notes", { inTab = false }: { inTab?: boolean } = {}) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  })
  const rendered = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        {inTab ? <InTab><NotePage /></InTab> : <NotePage />}
        <LocationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { ...rendered, client }
}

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
    expect(levelOne()).toEqual(["All Notes"])
  })

  it("names an open note in one level-1 heading where the note is alone on screen", async () => {
    setMobile(true)
    mocks.readNote.mockResolvedValue({ note: { ...productDocument, body: "# Body" } })
    renderPage("/notes/all/n/product/principles")

    expect(await screen.findByRole("heading", { level: 2, name: "Body" })).toBeTruthy()
    expect(levelOne()).toEqual(["Product principles"])
  })

  it("renders API-derived titles, updated-desc rows, previews, and folder filtering", async () => {
    renderPage()

    expect(await screen.findByDisplayValue("Product principles")).toBeTruthy()
    expect(screen.getByText("Quiet interfaces create room for thought.")).toBeTruthy()
    expect(screen.getByText("Interview notes")).toBeTruthy()

    fireEvent.click(await screen.findByRole("button", { name: "Product" }))
    expect(screen.getByText("Product principles")).toBeTruthy()
    expect(screen.queryByText("Interview notes")).toBeNull()
  })

  it("creates a new note inside the selected folder", async () => {
    renderPage()
    await screen.findByDisplayValue("Product principles")
    fireEvent.click(screen.getByRole("button", { name: "Product" }))
    fireEvent.click(screen.getByRole("button", { name: "New note" }))

    await waitFor(() => expect(mocks.createNote).toHaveBeenCalledWith({
      title: "New Note",
      body: "",
      folder: "product",
    }))
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe(
      "/notes/f/product/n/product/new-note",
    ))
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

  describe("as a tab, it lays out by the width of its pane, not the window's", () => {
    let restore: (() => void) | null = null
    function paneWidth(width: number) {
      const original = HTMLElement.prototype.getBoundingClientRect
      HTMLElement.prototype.getBoundingClientRect = function (this: HTMLElement) {
        if (this.hasAttribute("data-notes-box")) return { width, height: 800, top: 0, left: 0, right: width, bottom: 800, x: 0, y: 0, toJSON: () => ({}) } as DOMRect
        return original.call(this)
      }
      restore = () => { HTMLElement.prototype.getBoundingClientRect = original }
    }
    afterEach(() => { restore?.(); restore = null })

    it("stacks folders, list and editor in a pane too narrow for three columns, on a wide window", async () => {
      setMobile(false)
      paneWidth(500)
      renderPage("/notes", { inTab: true })
      expect(await screen.findByRole("heading", { name: "Folders" })).toBeTruthy()
      fireEvent.click(await screen.findByRole("button", { name: "Product" }))
      expect(await screen.findByRole("heading", { name: "Product" })).toBeTruthy()
      expect(screen.getByTestId("location").textContent).toBe("/notes/f/product")
    })

    it("reaches a note's body in a 360px pane, and goes back to its list", async () => {
      setMobile(false)
      paneWidth(360)
      renderPage("/notes/f/product/n/product/principles", { inTab: true })
      expect(await screen.findByText("Objects get cards. Voices get text.")).toBeTruthy()
      expect(document.querySelector("[data-notes-columns]")).toBeNull()
      const back = screen.getByRole("button", { name: "Back to Product" })
      // The window is wide; the pane is not. A class keyed on the window's width (lg:hidden) would hide the only
      // way back on a desktop, which jsdom cannot see, so the class is checked.
      expect(back.className.split(/\s+/).filter((name) => /^(sm|md|lg|xl|2xl):hidden$/.test(name))).toEqual([])
      fireEvent.click(back)
      expect(await screen.findByRole("heading", { name: "Product" })).toBeTruthy()
    })

    it("keeps three columns in a pane wide enough for them, with no Back: the list is beside the note", async () => {
      setMobile(false)
      paneWidth(1200)
      const { container } = renderPage("/notes/f/product/n/product/principles", { inTab: true })
      expect(await screen.findByText("Objects get cards. Voices get text.")).toBeTruthy()
      await waitFor(() => expect(container.querySelector("[data-notes-columns]")).toBeTruthy())
      expect(screen.queryByRole("button", { name: "Back to Product" })).toBeNull()
    })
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
