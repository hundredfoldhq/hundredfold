/* Private and personal stores on the page: what it says of them, the question asked before an entry leaves one, and that
 * their words are dropped with the right to read them. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { MemoryDetailWire, MemoryEntryWire, MemoryStoreWire } from "@/lib/memory-api"

const api = vi.hoisted(() => ({
  list: vi.fn(), stores: vi.fn(), add: vi.fn(), status: vi.fn(), entry: vi.fn(), activity: vi.fn(), edit: vi.fn(), archive: vi.fn(),
  restore: vi.fn(), pin: vi.fn(), move: vi.fn(), remove: vi.fn(),
}))
vi.mock("@/lib/memory-api", async (original) => ({ ...(await original<object>()), memoryApi: api }))
const who = vi.hoisted(() => ({ member: null as null | { user: { id: string } } }))
vi.mock("@/hooks/use-principal", () => ({ useMember: () => who.member, usePrincipal: () => who.member }))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
vi.mock("@/hooks/use-projects", () => ({ useProjectList: () => [] }))
vi.mock("@/routes/todos/board/phone-board", async (original) => ({ ...(await original<object>()), useIsBoardMobile: () => false }))
const share = vi.hoisted(() => vi.fn())
vi.mock("@/components/people/share-board-button", () => ({
  ShareBoardButton: (props: Record<string, unknown>) => { share(props); return <button type="button">Agents on this board</button> },
}))

import { preloadDialogPopup } from "@/components/ui/dialog"
import { MemoryApiError } from "@/lib/memory-api"
import { refreshMemory } from "@/lib/memory-refresh"
import { draftKey, keepDraft, readDraft } from "../draft-storage"
import { forget } from "../outcomes"
import MemoryPage from "../page"

const SECRET = "the dentist is on Friday"
const entry = (id: string, extra: Partial<MemoryEntryWire> = {}): MemoryEntryWire => ({
  id, store: "board:personal", storeName: "Personal", private: true, text: SECRET, kind: "fact",
  writer: { kind: "person", id: "u1", name: "Pia" }, sessionId: null, sessionTitle: null, todoId: null, project: null, deposited: false,
  createdAt: "2026-01-05T10:00:00.000Z", updatedAt: "2026-01-05T10:00:00.000Z", version: 1, strength: 0.9, recallCount: 0, lastUsedAt: null,
  pinned: false, archivedAt: null, archivedReason: null, movedFrom: null, indexed: true, ...extra,
})
const store = (id: string, name: string, extra: Partial<MemoryStoreWire> = {}): MemoryStoreWire =>
  ({ id, name, kind: "board", private: false, entries: 1, archived: 0, role: "operator", closed: false, ...extra })
const COMPANY = store("company", "Company", { kind: "company" })
const PERSONAL = store("board:personal", "Personal", { kind: "personal", private: true, role: "owner" })
const VAULT = store("board:vault", "Vault", { private: true, role: "collaborator" })
const detail = (of: MemoryEntryWire): MemoryDetailWire =>
  ({ entry: of, history: [], can: { edit: true, move: true, archive: true, restore: false, pin: true, delete: false } })
const unconfirmed = (readers: string[], otherReaders?: number) => {
  const error = new MemoryApiError(409, "Send confirm: true to move it.", "confirm_move")
  error.readers = readers
  error.otherReaders = otherReaders
  return error
}

let held: Map<string, MemoryDetailWire>
let client: QueryClient
function open(at = "/memory?store=board:personal&entry=one") {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[at]}><MemoryPage /></MemoryRouter>
    </QueryClientProvider>,
  )
}
const inPanel = async () => within(await screen.findByRole("complementary", { name: "Entry details" }))
const press = async (name: string | RegExp) => fireEvent.click(await (await inPanel()).findByRole("button", { name }))
const dialog = async () => within(await screen.findByRole("dialog"))
/** Picks a store in "Move entry" and asks for the move. */
async function moveTo(name: string) {
  await press("Move…")
  const asked = await dialog()
  fireEvent.click(await asked.findByRole("radio", { name }))
  fireEvent.click(asked.getByRole("button", { name: `Move to ${name}` }))
  return asked
}

beforeAll(async () => { await preloadDialogPopup() })

beforeEach(() => {
  who.member = null
  sessionStorage.clear()
  for (const viewer of ["operator", "u1"]) forget(viewer, "one")
  vi.resetAllMocks()
  held = new Map([["one", detail(entry("one"))]])
  api.entry.mockImplementation(async (id: string) => {
    const found = held.get(id)
    if (!found) throw new MemoryApiError(404, "No such memory entry.", "not_found")
    return found
  })
  api.list.mockImplementation(async () => ({ entries: [...held.values()].map((each) => each.entry), nextCursor: null, total: held.size, degraded: false }))
  api.stores.mockResolvedValue([COMPANY, PERSONAL, VAULT, store("board:support", "Support")])
  api.status.mockResolvedValue({ enabled: true, backend: { type: "mem0", state: "ok", error: null }, pendingJobs: 0, oldestPendingAt: null })
  api.activity.mockResolvedValue({ activity: [], nextCursor: null })
})

describe("what the page says of a private store", () => {
  it("names who reads the viewer's own personal store, and leads to the agents on its board", async () => {
    open("/memory?store=board:personal")
    expect(await screen.findByText("This is your personal store.")).toBeTruthy()
    expect(document.querySelector(".mem-note")!.textContent).toContain("Only you, your own agents and any agent given access to your personal board can read it.")
    expect(screen.getByRole("button", { name: "Agents on this board" })).toBeTruthy()
    expect(share.mock.calls.at(-1)![0]).toMatchObject({ department: "personal", mode: "operator", people: false, employees: true, personal: true, asText: true })
    expect(screen.getByRole("combobox", { name: "Store: Personal, private. Switch store" })).toBeTruthy()
  })

  it("says of a shared private board that its people and agents read it, and offers nothing there", async () => {
    open("/memory?store=board:vault")
    expect(await screen.findByText("Vault is a private board.")).toBeTruthy()
    expect(document.querySelector(".mem-note")!.textContent).toContain("Only the people and agents on it can read this store.")
    expect(screen.queryByRole("button", { name: "Agents on this board" })).toBeNull()
  })

  it.each([["an open store", "?store=board:support"], ["every store", ""]])("says nothing of the kind for %s", async (_, query) => {
    open(`/memory${query}`)
    await screen.findByText(SECRET)
    expect(document.querySelector(".mem-note")).toBeNull()
  })
})

describe("moving an entry out of a private store", () => {
  const moved = async () => {
    const next = entry("one", { store: "board:support", storeName: "Support", private: false, version: 2 })
    held.set("one", detail(next))
    return { entry: next }
  }

  it("names who will be able to read it, and moves only on a yes", async () => {
    api.move.mockRejectedValueOnce(unconfirmed(["Pia", "Rory"], 2)).mockImplementation(moved)
    open()
    const asked = await moveTo("Support")
    expect(await asked.findByRole("heading", { name: "Move this out of Personal?" })).toBeTruthy()
    expect(asked.getByText(SECRET)).toBeTruthy()
    expect(asked.getAllByRole("listitem").map((each) => each.textContent)).toEqual([
      expect.stringContaining("Pia"), expect.stringContaining("Rory"), "and 2 people you do not share a board with",
    ])
    expect(api.move.mock.calls).toEqual([["one", "board:support", 1]])
    fireEvent.click(asked.getByRole("button", { name: "Move and let them read it" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(api.move.mock.calls.at(-1)).toEqual(["one", "board:support", 1, true])
    expect(await (await inPanel()).findByText("Moved to Support.")).toBeTruthy()
  })

  it("leaves it where it is, with nothing said, when the question is put aside", async () => {
    api.move.mockRejectedValue(unconfirmed(["Pia"]))
    open()
    const asked = await moveTo("Company")
    await asked.findByRole("button", { name: "Move and let them read it" })
    fireEvent.click(asked.getByRole("button", { name: "Cancel" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(api.move).toHaveBeenCalledTimes(1)
    expect((await inPanel()).queryByRole("alert")).toBeNull()
    expect(document.querySelector(".mem-failed")).toBeNull()
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it.each([
    [0, "No person will be able to read it in Support."],
    [1, "In Support, 1 person you do not share a board with will be able to read it."],
  ])("says so when none of them can be named (%i more)", async (others, words) => {
    api.move.mockRejectedValue(unconfirmed([], others || undefined))
    open()
    expect(await (await moveTo("Support")).findByText(words)).toBeTruthy()
  })

  it("says when the words changed under the question, and sends the version then shown", async () => {
    api.move.mockRejectedValueOnce(unconfirmed(["Pia"])).mockImplementation(moved)
    open()
    const asked = await moveTo("Support")
    await asked.findByRole("button", { name: "Move and let them read it" })
    held.set("one", detail(entry("one", { text: "the dentist moved to Monday", version: 2 })))
    await act(async () => refreshMemory(client))
    expect(await asked.findByText("This entry changed while this was open. The text above is as it is now.")).toBeTruthy()
    fireEvent.click(asked.getByRole("button", { name: "Move it anyway" }))
    await waitFor(() => expect(api.move.mock.calls.at(-1)).toEqual(["one", "board:support", 2, true]))
  })

  it("asks nothing where the gateway asks nothing", async () => {
    api.move.mockImplementation(moved)
    open()
    await moveTo("Support")
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(api.move.mock.calls).toEqual([["one", "board:support", 1]])
  })
})

describe("words of a store the viewer no longer reads", () => {
  const key = draftKey("operator", "one")
  const edit = async (words: string) => {
    await press("Edit")
    fireEvent.change(screen.getByRole("textbox", { name: "Text" }), { target: { value: words } })
  }
  const lose = async () => {
    held.clear()
    api.stores.mockResolvedValue([COMPANY])
    await act(async () => refreshMemory(client, true))
  }

  it("go from an open entry, its unsaved edit and the browser's storage", async () => {
    open()
    await edit(`${SECRET}, at noon`)
    expect(readDraft(key)).toContain("dentist")
    await lose()
    await waitFor(() => expect(readDraft(key)).toBe(""))
    expect(document.body.textContent).not.toContain("dentist")
    expect(screen.queryByRole("textbox", { name: "Text" })).toBeNull()
  })

  it("are dropped from storage as the page opens, though nothing shows them", async () => {
    keepDraft(key, JSON.stringify({ text: { was: SECRET, now: "x" }, kind: null, from: { store: "board:gone", private: true } }))
    keepDraft(draftKey("operator", "two"), JSON.stringify({ text: { was: "a", now: "b" }, kind: null, from: { store: "company", private: false } }))
    open("/memory")
    await waitFor(() => expect(readDraft(key)).toBe(""))
    expect(readDraft(draftKey("operator", "two"))).toContain("company")
  })

  it("go from the notice of a change made to one", async () => {
    let fail!: (error: unknown) => void
    api.pin.mockReturnValue(new Promise((_, reject) => { fail = reject }))
    open("/memory?entry=one")
    await press("Pin")
    await press("Close details")
    await act(async () => fail(new Error("down")))
    // A failed change is named by the entry's words.
    expect((await screen.findByRole("alert")).textContent).toContain(SECRET)
    await lose()
    await waitFor(() => expect(document.body.textContent).not.toContain("dentist"))
  })

  it("is not offered back for a private entry that is gone, though its board is still read", async () => {
    open()
    await edit("my own words over it")
    held.clear()
    await act(async () => refreshMemory(client))
    expect(await screen.findByText("This entry is not there any more, or it is not yours to read.")).toBeTruthy()
    expect(screen.queryByText("my own words over it")).toBeNull()
    await waitFor(() => expect(readDraft(key)).toBe(""))
  })
})
