import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, useLocation } from "react-router-dom"
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import { CHATS_SECTION, NOTES_SECTION, ShellSectionProvider, type ShellSection } from "@/components/shell/shell-section"
import { TabHostContext } from "@/components/shell/tabs/tab-state"
import { preloadMenuPopup } from "@/components/ui/menu-root"
import { ApiError } from "@/lib/api"
import { createBrowserGatewayTransport, installGatewayTransport } from "@/lib/gateway-transport"
import { queryClient as appQueryClient } from "@/lib/query-client"
import { queryKeys } from "@/lib/query-keys"
import { formatEditedAt } from "../note-editor"
import { noteDraftKey, persistNoteDraft } from "../note-content"
import { noteAt, noteTabId } from "../note-address"
import NoteTabView from "../note-tab-view"

const mocks = vi.hoisted(() => ({
  readNote: vi.fn(),
  updateNote: vi.fn(),
  openNote: vi.fn(),
  restoreNote: vi.fn(),
  copyText: vi.fn(),
  member: null as null | { user: { id: string }; boards: [] },
  notesEnabled: true,
}))

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      ...actual.api,
      readNote: mocks.readNote,
      updateNote: mocks.updateNote,
    },
  }
})

vi.mock("../human/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("../human/api")>(),
  openNote: mocks.openNote,
  restoreNote: mocks.restoreNote,
}))

vi.mock("@/platform", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/platform")>(),
  copyText: mocks.copyText,
}))

vi.mock("@/hooks/use-principal", () => ({ useMember: () => mocks.member }))
vi.mock("@/hooks/use-features", () => ({ useFeatures: () => ({ data: { notesEnabled: mocks.notesEnabled } }) }))

vi.mock("@/hooks/use-stt", () => ({
  useStt: () => ({
    state: "idle", analyser: null, unavailableReason: null,
    error: null,
    handleMicClick: vi.fn(), startRecording: vi.fn(),
    stopRecording: vi.fn(async () => null), cancelRecording: vi.fn(),
    dismissUnavailable: vi.fn(), dismissError: vi.fn(),
  }),
}))

const productDocument = {
  path: "knowledge/product/principles.md",
  title: "Product principles",
  preview: "Quiet interfaces create room for thought.",
  folder: "product",
  updatedAt: "2026-07-14T08:42:00.000Z",
  revision: "revision-1",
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
const keep = vi.fn()

/** The tab's view at the address it is opened from. */
function Tab() {
  const location = useLocation()
  const ref = noteAt(location.pathname)
  return (
    <>
      {ref ? <NoteTabView tabId={noteTabId(ref)} note={ref} /> : null}
      <output data-testid="location">{location.pathname}</output>
    </>
  )
}

const testClient = () => new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })

/** The app's own defaults, under which a query already read is not read again for being drawn again. */
const appClient = () => new QueryClient({
  defaultOptions: { queries: { ...appQueryClient.getDefaultOptions().queries, retry: false } },
})

function renderNote(
  entry = "/notes/all/n/product/principles",
  { section = NOTES_SECTION, notesOpen = true, client = testClient() }: { section?: string; notesOpen?: boolean; client?: QueryClient } = {},
) {
  const shell: ShellSection = { section, notesOpen, pick, addressOf: () => "/notes/f/product" }
  const rendered = render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[entry]}>
        <ShellSectionProvider value={shell}>
          <TabHostContext.Provider value={{ focusedTabId: null, setTabState: vi.fn(), keep }}>
            <Tab />
          </TabHostContext.Provider>
        </ShellSectionProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return { ...rendered, client }
}

// A note opens as the file it is; the fields only exist in the editor behind Edit Markdown.
const theFile = () => screen.findByRole("button", { name: "Edit Markdown" })

function enterEdit(): HTMLTextAreaElement {
  fireEvent.click(screen.getByRole("button", { name: "Edit Markdown" }))
  return screen.getByLabelText("Note body") as HTMLTextAreaElement
}

const levelOne = () => screen.getAllByRole("heading", { level: 1 }).map((heading) => heading.textContent)

beforeEach(() => {
  vi.useRealTimers()
  pick.mockReset()
  keep.mockReset()
  localStorage.clear()
  setMobile(false)
  mocks.member = null
  mocks.notesEnabled = true
  mocks.readNote.mockReset().mockResolvedValue({ note: productDocument })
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

describe("an agent's note in its tab", () => {
  it("has one level-1 heading, with the note's own `#` below it", async () => {
    mocks.readNote.mockResolvedValue({ note: { ...productDocument, body: "# Body" } })
    renderNote()

    expect(await screen.findByRole("heading", { level: 2, name: "Body" })).toBeTruthy()
    expect(levelOne()).toEqual(["Product principles"])
  })

  it("is the note alone beside the sidebar: no Back of its own", async () => {
    renderNote()

    expect(await screen.findByText("Objects get cards. Voices get text.")).toBeTruthy()
    expect(screen.queryByRole("button", { name: /Back to/ })).toBeNull()
    expect(screen.queryByRole("button", { name: "Show the note list" })).toBeNull()
  })

  it.each([
    ["the sidebar shows another section", { section: CHATS_SECTION }],
    ["the sidebar is folded", { notesOpen: false }],
  ])("offers the note list when %s", async (_why, shown) => {
    renderNote(undefined, shown)

    await screen.findByText("Objects get cards. Voices get text.")
    fireEvent.click(screen.getByRole("button", { name: "Show the note list" }))
    expect(pick).toHaveBeenCalledWith(NOTES_SECTION)
  })

  it("goes back to the Notes tab as it was left, on a phone", async () => {
    setMobile(true)
    renderNote()

    fireEvent.click(await screen.findByRole("button", { name: "Back to Notes" }))
    await waitFor(() => expect(screen.getByTestId("location").textContent).toBe("/notes/f/product"))
  })

  it("is kept once it is typed in, and not for being read", async () => {
    renderNote()
    await theFile()
    enterEdit()
    const title = screen.getByDisplayValue("Product principles")
    expect(keep).not.toHaveBeenCalled()

    fireEvent.change(title, { target: { value: "Product principles!" } })
    expect(keep).toHaveBeenCalledWith("note:knowledge/product/principles.md")
  })

  it("says it is not available once the note is gone", async () => {
    const { client } = renderNote()
    await theFile()

    mocks.readNote.mockRejectedValue(new ApiError(404, "not found"))
    await act(async () => { await client.invalidateQueries({ queryKey: queryKeys.notes.document(productDocument.path) }) })

    expect(await screen.findByText("This note is not available.")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Edit Markdown" })).toBeNull()
  })

  it.each([
    ["a board member, who gets no agents' notes", () => { mocks.member = { user: { id: "u1" }, boards: [] } }],
    ["Notes switched off", () => { mocks.notesEnabled = false }],
  ])("is not asked for by %s", async (_who, arrange) => {
    arrange()
    renderNote()

    expect(await screen.findByText("This note is not available.")).toBeTruthy()
    expect(mocks.readNote).not.toHaveBeenCalled()
  })

  it("debounces saves, then uses only the acknowledged revision for the next save", async () => {
    renderNote()
    await theFile()
    const body = enterEdit()
    const title = screen.getByDisplayValue("Product principles")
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

    renderNote()
    await theFile()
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

    renderNote()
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
    const { client } = renderNote()
    await theFile()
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
})

describe("an agent note's frame", () => {
  // The menu under More is fetched when it is first needed.
  beforeAll(async () => { await preloadMenuPopup() })

  it("names the file, says where it is and when it changed, and offers nothing to share or copy to", async () => {
    renderNote()
    await theFile()

    const file = screen.getByRole("article", { name: "product/principles.md" })
    expect(file.textContent).toContain("product/principles.md")
    expect(file.textContent).toContain("Changed ")
    expect(screen.getByRole("navigation", { name: "Where this note is" }).textContent).toBe("Agents’ notes / product")
    expect(screen.queryByRole("textbox")).toBeNull()
    expect(screen.queryByRole("button", { name: /Share|Copy to my notes/ })).toBeNull()
    expect(screen.getByRole("button", { name: "More" })).toBeTruthy()
  })

  it("says nothing of saving or dictation while it is only read, and both in the editor", async () => {
    renderNote()
    await theFile()
    expect(screen.queryByText("Saved")).toBeNull()
    expect(screen.queryByRole("button", { name: "Voice input" })).toBeNull()

    enterEdit()
    expect(screen.getByText("Saved")).toBeTruthy()
    expect(screen.getByRole("button", { name: "Voice input" })).toBeTruthy()
  })

  it.each([
    ["Copy link", new URL("/notes/all/n/product/principles", window.location.origin).href],
    ["Copy file path", "knowledge/product/principles.md"],
  ])("offers %s under More", async (item, copied) => {
    mocks.copyText.mockReset().mockResolvedValue({ status: "performed" })
    renderNote()
    await theFile()

    fireEvent.keyDown(screen.getByRole("button", { name: "More" }), { key: "Enter" })
    fireEvent.click(await screen.findByRole("menuitem", { name: item }))

    await waitFor(() => expect(mocks.copyText).toHaveBeenCalledWith(copied))
  })

  it("opens a new, empty note straight in the editor", async () => {
    mocks.readNote.mockResolvedValue({ note: { ...productDocument, body: "" } })
    renderNote()

    expect(await screen.findByLabelText("Note body")).toBeTruthy()
  })

  it("shows the words typed once the editor is done with, and sends them", async () => {
    let land = () => {}
    mocks.updateNote.mockImplementation(() => new Promise((resolve) => {
      land = () => resolve({ note: { ...productDocument, body: "Written in the editor.", revision: "revision-2" } })
    }))
    renderNote()
    await theFile()
    fireEvent.change(enterEdit(), { target: { value: "Written in the editor." } })
    fireEvent.click(screen.getByRole("button", { name: "Done" }))

    expect(screen.queryByLabelText("Note body")).toBeNull()
    expect(screen.getByText("Written in the editor.")).toBeTruthy()
    await waitFor(() => expect(mocks.updateNote).toHaveBeenCalledWith(expect.objectContaining({ body: "Written in the editor." })))
    // What is still on its way is said over the file too, until it has landed.
    expect(screen.getByText("Saving…")).toBeTruthy()
    await act(async () => land())
    expect(screen.queryByText("Saving…")).toBeNull()
    expect(screen.queryByText("Saved")).toBeNull()
  })
})

// A tab behind another is not drawn: leaving it takes its view away, and coming back makes a new one.
describe("a note's tab left and come back to", () => {
  const path = productDocument.path
  const external = { ...productDocument, body: "An agent's new words", revision: "revision-external" }

  async function typeInto(words: string) {
    await theFile()
    const body = enterEdit()
    vi.useFakeTimers()
    fireEvent.change(body, { target: { value: words } })
  }
  const tick = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms))

  /** Saves that answer when the test says so. */
  function heldSaves() {
    const answers: Array<() => void> = []
    mocks.updateNote.mockImplementation((input: { expectedRevision: string; title: string; body: string }) => new Promise((resolve) => {
      const next = `${input.expectedRevision}+`
      answers.push(() => resolve({ note: { ...productDocument, title: input.title, body: input.body, revision: next } }))
    }))
    return async () => {
      await act(async () => { answers.shift()?.() })
      await tick(0)
    }
  }

  const sent = () => mocks.updateNote.mock.calls.map(([input]) => [input.expectedRevision, input.body])
  /** Back on the file with nothing on its way and nothing wrong, the header says nothing of saving. */
  const settled = () => expect(screen.queryByText(/Saving…|Not saved|Changed elsewhere|Save paused/)).toBeNull()

  it.each([
    ["announced", true],
    ["written straight to the file, which nothing announces", false],
  ])("shows a change made meanwhile, %s", async (_how, announced) => {
    const client = appClient()
    const first = renderNote(undefined, { client })
    await screen.findByText("Objects get cards. Voices get text.")
    first.unmount()

    mocks.readNote.mockResolvedValue({ note: external })
    if (announced) await client.invalidateQueries({ queryKey: queryKeys.notes.document(path) })
    renderNote(undefined, { client })

    expect(await screen.findByText("An agent's new words")).toBeTruthy()
  })

  it("sends words not yet sent as it is left", async () => {
    const first = renderNote()
    await typeInto("Typed and left")
    expect(mocks.updateNote).not.toHaveBeenCalled()

    first.unmount()
    await tick(0)

    expect(sent()).toEqual([["revision-1", "Typed and left"]])
    expect(localStorage.getItem(noteDraftKey(path))).toBeNull()
  })

  it("waits for a save still on its way, and finds no conflict", async () => {
    const answer = heldSaves()
    const client = appClient()
    const first = renderNote(undefined, { client })
    await typeInto("Slow to save")
    await tick(500)
    first.unmount()

    renderNote(undefined, { client })
    await tick(1000)
    expect(mocks.updateNote).toHaveBeenCalledTimes(1)
    await answer()
    await tick(1000)

    expect(sent()).toEqual([["revision-1", "Slow to save"]])
    settled()
    expect(localStorage.getItem(noteDraftKey(path))).toBeNull()
  })

  it("sends what was typed during a save after it, from the revision it made", async () => {
    const answer = heldSaves()
    const client = appClient()
    const first = renderNote(undefined, { client })
    await typeInto("First words")
    await tick(500)
    fireEvent.change(screen.getByLabelText("Note body"), { target: { value: "First words and more" } })
    first.unmount()

    renderNote(undefined, { client })
    await tick(1000)
    await answer()
    await answer()
    await tick(1000)

    expect(sent()).toEqual([["revision-1", "First words"], ["revision-1+", "First words and more"]])
    settled()
    expect(localStorage.getItem(noteDraftKey(path))).toBeNull()
  })

  it("sends what is typed on coming back after the save it left, from the revision that made", async () => {
    const answer = heldSaves()
    const client = appClient()
    const first = renderNote(undefined, { client })
    await typeInto("Before leaving")
    await tick(500)
    first.unmount()

    renderNote(undefined, { client })
    await tick(0)
    fireEvent.click(screen.getByRole("button", { name: "Edit Markdown" }))
    fireEvent.change(screen.getByLabelText("Note body"), { target: { value: "After coming back" } })
    await tick(1000)
    await answer()
    await answer()

    expect(sent()).toEqual([["revision-1", "Before leaving"], ["revision-1+", "After coming back"]])
    expect(screen.getByText("Saved")).toBeTruthy()
  })

  it("sends once, from the revision the save made, when left and come back to twice during it", async () => {
    const answer = heldSaves()
    const client = appClient()
    const first = renderNote(undefined, { client })
    await typeInto("First words")
    await tick(500)
    first.unmount()

    const second = renderNote(undefined, { client })
    await tick(0)
    fireEvent.click(screen.getByRole("button", { name: "Edit Markdown" }))
    fireEvent.change(screen.getByLabelText("Note body"), { target: { value: "First words and more" } })
    second.unmount()
    renderNote(undefined, { client })
    await tick(1000)
    await answer()
    await answer()
    await tick(1000)

    expect(sent()).toEqual([["revision-1", "First words"], ["revision-1+", "First words and more"]])
    settled()
  })

  describe("where the browser will not keep a draft", () => {
    beforeEach(() => {
      vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("quota") })
    })
    afterEach(() => { vi.restoreAllMocks() })

    async function leaveDuringASave() {
      const answer = heldSaves()
      const client = appClient()
      const first = renderNote(undefined, { client })
      await typeInto("Saved as I left")
      await tick(500)
      first.unmount()
      renderNote(undefined, { client })
      await tick(0)
      return answer
    }

    it("shows the words that were saved, not the ones before them", async () => {
      const answer = await leaveDuringASave()
      await answer()

      fireEvent.click(screen.getByRole("button", { name: "Edit Markdown" }))
      expect((screen.getByLabelText("Note body") as HTMLTextAreaElement).value).toBe("Saved as I left")
      expect(mocks.updateNote).toHaveBeenCalledTimes(1)
    })

    it("does not send words typed over the old text as if they followed the saved ones", async () => {
      const answer = await leaveDuringASave()
      fireEvent.click(screen.getByRole("button", { name: "Edit Markdown" }))
      fireEvent.change(screen.getByLabelText("Note body"), { target: { value: "Typed over the old text" } })
      await answer()
      await tick(1000)

      // The old revision, which the gateway refuses, and the reader is asked.
      expect(sent()).toEqual([["revision-1", "Saved as I left"], ["revision-1", "Typed over the old text"]])
    })
  })
})

describe("a person's note in its tab", () => {
  const held = { id: "n1", title: "Launch budget", folder: "", updatedAt: "2026-07-14T08:42:00.000Z", preview: "", hasCanvas: false, role: "owner" }
  const deleted = { ...held, deletedAt: "2026-07-15T08:00:00.000Z" }
  /** A socket nothing is ever heard from. */
  const silent = () => ({ binaryType: "arraybuffer", send: vi.fn(), close: vi.fn(), onmessage: null, onclose: null }) as never
  let restoreTransport = () => {}

  beforeEach(() => {
    mocks.openNote.mockReset().mockResolvedValue({ note: held, markdown: "Beans go by the south wall." })
    mocks.restoreNote.mockReset().mockResolvedValue({})
    restoreTransport = installGatewayTransport({
      ...createBrowserGatewayTransport({ origin: window.location.origin, request: vi.fn(), navigate: vi.fn() }),
      openSocket: silent,
    })
  })
  afterEach(() => restoreTransport())

  it("does not call it unavailable before the note has come", async () => {
    mocks.openNote.mockReturnValue(new Promise(() => {}))
    renderNote("/notes/people/n1")

    expect(await screen.findByText("Opening note…")).toBeTruthy()
    expect(screen.queryByText("This note is not available.")).toBeNull()
  })

  it("says it is not available when the reader may not have it", async () => {
    mocks.openNote.mockRejectedValue(new ApiError(404, "not found"))
    renderNote("/notes/people/n1")

    expect(await screen.findByText("This note is not available.")).toBeTruthy()
    expect(mocks.readNote).not.toHaveBeenCalled()
  })

  it("says it could not be opened when the gateway fails", async () => {
    mocks.openNote.mockRejectedValue(new ApiError(500, "no"))
    renderNote("/notes/people/n1")

    expect(await screen.findByText("This note could not be opened.")).toBeTruthy()
  })

  it("shows its title and words before the editor, with nothing to type in", async () => {
    renderNote("/notes/people/n1")

    expect(await screen.findByText("Beans go by the south wall.")).toBeTruthy()
    const title = screen.getByRole("textbox", { name: "Title" }) as HTMLTextAreaElement
    expect(title.value).toBe("Launch budget")
    expect(title.readOnly).toBe(true)
  })

  it("offers its owner a deleted one back", async () => {
    mocks.openNote.mockResolvedValue({ note: deleted, markdown: "Beans." })
    renderNote("/notes/people/n1")

    fireEvent.click(await screen.findByRole("button", { name: "Restore" }))
    await waitFor(() => expect(mocks.restoreNote).toHaveBeenCalledWith("n1"))
    expect(screen.queryByText("Beans.")).toBeNull()
  })

  it("offers nobody else a deleted one", async () => {
    mocks.openNote.mockResolvedValue({ note: { ...deleted, role: "editor" }, markdown: "Beans." })
    renderNote("/notes/people/n1")

    await screen.findByText("This note has been deleted.")
    expect(screen.queryByRole("button", { name: "Restore" })).toBeNull()
  })
})
