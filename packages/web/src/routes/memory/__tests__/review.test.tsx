/* The Review tab: what is asked of the API, what is said of the answers, and what is kept only while it may be. */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider, onlineManager } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { MemoryEntryWire, MemoryReviewWire, MemoryStoreWire, MemorySuggestionWire } from "@/lib/memory-api"

const api = vi.hoisted(() => ({ list: vi.fn(), stores: vi.fn(), status: vi.fn(), entry: vi.fn(), review: vi.fn(), decide: vi.fn() }))
vi.mock("@/lib/memory-api", async (original) => ({ ...(await original<object>()), memoryApi: api }))
// One request takes 5,000: a test lowers it rather than drawing that many rows.
const most = vi.hoisted(() => ({ decisions: 5000 }))
vi.mock("../review/words", async (original) => ({ ...(await original<object>()), get MAX_DECISIONS() { return most.decisions } }))
const who = vi.hoisted(() => ({ viewer: 0 }))
// A viewer of its own each time: what the tab keeps outlives the page, as it does in the app.
vi.mock("@/hooks/use-principal", () => ({ useMember: () => null, usePrincipal: () => ({ user: { id: `viewer-${who.viewer}` } }) }))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
vi.mock("@/hooks/use-projects", () => ({ useProjectList: () => [] }))
const device = vi.hoisted(() => ({ phone: false }))
vi.mock("@/routes/todos/board/phone-board", async (original) => ({ ...(await original<object>()), useIsBoardMobile: () => device.phone }))

import { preloadDialogPopup } from "@/components/ui/dialog"
import { MemoryApiError } from "@/lib/memory-api"
import { refreshMemory } from "@/lib/memory-refresh"
import MemoryPage from "../page"
import "../review/review-tab"

const entry = (id: string, extra: Partial<MemoryEntryWire> = {}): MemoryEntryWire => ({
  id, store: "company", storeName: "Company", private: false, text: `fact ${id}`, kind: "fact",
  writer: { kind: "employee", id: "ada", name: "Ada" }, sessionId: null, sessionTitle: null, todoId: null, project: null, deposited: false,
  createdAt: "2026-01-05T10:00:00.000Z", updatedAt: "2026-01-05T10:00:00.000Z", version: 1, strength: 0.9, recallCount: 0, lastUsedAt: null,
  pinned: false, archivedAt: null, archivedReason: null, movedFrom: null, indexed: true, ...extra,
})
const move = (id: string, extra: Partial<MemorySuggestionWire> = {}): MemorySuggestionWire =>
  ({ id: `s-${id}`, kind: "move", entry: entry(id), target: "board:support", source: "check", note: null, ...extra })
const personal = (id: string): MemorySuggestionWire => move(id, { kind: "personal", target: null })
const duplicate = (id: string): MemorySuggestionWire => move(id, { kind: "duplicate", target: "older" })
const diary = (id: string, text = "the dentist is on Friday"): MemorySuggestionWire =>
  move(id, { entry: entry(id, { store: "board:personal", storeName: "Personal", private: true, text }) })

const store = (id: string, name: string, extra: Partial<MemoryStoreWire> = {}): MemoryStoreWire =>
  ({ id, name, kind: id === "company" ? "company" : "board", private: false, entries: 3, archived: 0, role: "operator", closed: false, ...extra })
const STORES = [
  store("company", "Company"), store("board:support", "Support"), store("board:research", "Research"),
  store("board:events", "Events", { closed: true }), store("board:readonly", "Readonly", { role: "viewer" }),
  store("board:personal", "Personal", { kind: "personal", private: true, role: "owner" }),
]

/** What the gateway lists now: a test changes it as decisions would. */
let listed: MemorySuggestionWire[]
let nextCursor: string | null
const answer = (query: URLSearchParams): MemoryReviewWire => {
  const kind = query.get("kind")
  const counts = { move: 0, personal: 0, duplicate: 0 }
  for (const row of listed) counts[row.kind] += 1
  const suggestions = kind ? listed.filter((row) => row.kind === kind) : listed
  return { suggestions: query.get("limit") === "1" ? suggestions.slice(0, 1) : suggestions, counts, nextCursor }
}
/** Decides as the gateway would: what is decided is listed no longer; `refused` names the ids it will not, by code. */
function decides(refused: Record<string, string> = {}) {
  api.decide.mockImplementation(async (decisions: { id: string }[]) => {
    const results = decisions.map(({ id }) => (refused[id] ? { id, ok: false, code: refused[id] } : { id, ok: true }))
    listed = listed.filter((row) => !results.some((result) => result.id === row.id && (result.ok || refused[row.id] === "stale")))
    return { results }
  })
}
const confirmMove = (readers: string[]) => {
  const error = new MemoryApiError(409, "Send confirm: true to move them.", "confirm_move")
  error.readers = readers
  return error
}

let client: QueryClient
function open(at = "/memory?tab=review") {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[at]}><MemoryPage /></MemoryRouter>
    </QueryClientProvider>,
  )
}
const settled = () => waitFor(() => expect(client.isFetching() + client.isMutating()).toBe(0))
const row = (text: string) => within(screen.getByText(text).closest("li")!)
const bulk = () => within(screen.getByRole("group", { name: "Selected suggestions" }))
const pick = (text: string) => fireEvent.click(screen.getByRole("checkbox", { name: `Select: ${text}` }))
const said = () => screen.getAllByRole("status").map((region) => region.textContent).join(" | ")
const sent = () => api.decide.mock.calls

beforeAll(async () => { await preloadDialogPopup() })

beforeEach(() => {
  who.viewer += 1
  device.phone = false
  most.decisions = 5000
  vi.clearAllMocks()
  nextCursor = null
  listed = [move("refunds"), personal("lena"), duplicate("webhook")]
  api.review.mockImplementation(async (query: URLSearchParams) => answer(query))
  api.stores.mockResolvedValue(STORES)
  api.status.mockResolvedValue({ enabled: true, backend: { type: "mem0", state: "ok", error: null }, pendingJobs: 0, oldestPendingAt: null })
  api.list.mockResolvedValue({ entries: [], nextCursor: null, total: 0, degraded: false })
  api.entry.mockResolvedValue({ entry: entry("older", { text: "the older copy" }), history: [], can: {} })
  decides()
})

describe("the list", () => {
  it("shows each kind with its count, and the older entry a duplicate repeats", async () => {
    open()
    await screen.findByText("fact refunds")
    expect(await screen.findByText("the older copy")).toBeTruthy()
    const kinds = within(screen.getByRole("group", { name: "Suggestion type" }))
    expect(kinds.getAllByRole("button").map((button) => button.textContent)).toEqual(["All 3", "Move 1", "Looks personal 1", "Duplicate 1"])
    expect(screen.getByRole("navigation", { name: "Memory sections" }).textContent).toContain("Review 3 waiting")
    screen.getByRole("button", { name: /^Review\s*3/ })
    fireEvent.click(kinds.getByRole("button", { name: "Move 1" }))
    await waitFor(() => expect(screen.queryByText("fact lena")).toBeNull())
    expect(api.review.mock.calls.at(-1)![0].get("kind")).toBe("move")
  })

  it("shows the suggestion's own note, or nothing", async () => {
    listed = [move("refunds", { note: "Only Support uses it.", source: "api" }), move("plain")]
    open()
    await screen.findByText("fact refunds")
    expect(row("fact refunds").getByText("Only Support uses it.")).toBeTruthy()
    expect(row("fact plain").queryByText(/only|because/i)).toBeNull()
  })

  it("keeps the counts while another kind is being read", async () => {
    open()
    await screen.findByText("fact refunds")
    await settled()
    api.review.mockReturnValue(new Promise(() => {}))
    const kinds = within(screen.getByRole("group", { name: "Suggestion type" }))
    fireEvent.click(kinds.getByRole("button", { name: "Move 1" }))
    await screen.findByText("Loading suggestions…")
    expect(kinds.getAllByRole("button").map((button) => button.textContent)).toEqual(["All 3", "Move 1", "Looks personal 1", "Duplicate 1"])
  })

  it("has the tab's count on the other sections too", async () => {
    open("/memory")
    expect(await screen.findByRole("button", { name: /^Review\s*3\s*waiting$/ })).toBeTruthy()
  })

  it("reads again when the window is returned to", async () => {
    open()
    await screen.findByText("fact refunds")
    await settled()
    listed = [...listed, move("new")]
    act(() => { window.dispatchEvent(new Event("focus")) })
    expect(await screen.findByText("fact new")).toBeTruthy()
  })

  it("asks nothing about a store the viewer is not listed", async () => {
    api.review.mockRejectedValue(new MemoryApiError(403, "That store is not available to you.", "store_not_available"))
    open("/memory?tab=review&store=board%3Agone")
    expect(await screen.findByText("That store is not available to you")).toBeTruthy()
    // The list asks once; no count is asked for besides.
    expect(api.review).toHaveBeenCalledTimes(1)
  })
})

describe("what a viewer may do", () => {
  it("gives a row in a store they only view no buttons and no box, and says why", async () => {
    listed = [move("held", { entry: entry("held", { store: "board:readonly", storeName: "Readonly" }) })]
    open()
    await screen.findByText("fact held")
    await waitFor(() => expect(row("fact held").getByText(/you can view readonly but not change it/i)).toBeTruthy())
    expect(row("fact held").queryByRole("button")).toBeNull()
    expect(screen.queryByRole("checkbox")).toBeNull()
  })

  it("offers no Accept into a store that cannot take it", async () => {
    listed = [move("closed", { target: "board:events" }), move("shut", { target: "board:readonly" })]
    open()
    await screen.findByText("fact closed")
    await waitFor(() => expect(row("fact closed").getByRole("button", { name: "Change…" })).toBeTruthy())
    expect(row("fact closed").queryByRole("button", { name: "Accept" })).toBeNull()
    expect(row("fact closed").getByText(/events takes no new entries/i)).toBeTruthy()
    expect(row("fact shut").getByText(/you cannot add to readonly/i)).toBeTruthy()
  })

  it("asks for a store, or keeps it here, where none is suggested", async () => {
    open()
    await screen.findByText("fact lena")
    await waitFor(() => expect(row("fact lena").getByRole("button", { name: "Choose store" })).toBeTruthy())
    expect(row("fact lena").queryByRole("button", { name: "Accept" })).toBeNull()
    fireEvent.click(row("fact lena").getByRole("button", { name: "Keep here" }))
    await waitFor(() => expect(said()).toContain("Kept where it is."))
    expect(sent()[0]).toEqual([[{ id: "s-lena", decision: "reject" }], undefined])
  })

  it("offers only stores the viewer may write, and never the one the entry is in", async () => {
    open()
    await screen.findByText("fact refunds")
    await waitFor(() => expect(row("fact refunds").getByRole("button", { name: "Change…" })).toBeTruthy())
    fireEvent.click(row("fact refunds").getByRole("button", { name: "Change…" }))
    const picker = within(await screen.findByRole("dialog", { name: "Move to instead" }))
    const offered = picker.getAllByRole("button").filter((button) => button.classList.contains("mem-opt"))
    expect(offered.map((button) => [button.textContent, button.hasAttribute("disabled")])).toEqual([
      ["CompanyIt is here now", true], ["Support", false], ["Research", false], ["PersonalOnly you", false],
    ])
    fireEvent.click(picker.getByRole("button", { name: "Research" }))
    await waitFor(() => expect(said()).toContain("Moved to Research."))
    expect(sent()[0]![0]).toEqual([{ id: "s-refunds", decision: "change", target: "board:research" }])
  })
})

describe("many at once", () => {
  it("skips what has no store on a bulk accept, and says so", async () => {
    open()
    await screen.findByText("fact refunds")
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select all 3" }))
    expect(bulk().getByText("3 selected")).toBeTruthy()
    expect(bulk().getByText("Accept skips 1 with no store")).toBeTruthy()
    fireEvent.click(bulk().getByRole("button", { name: "Accept" }))
    await waitFor(() => expect(said()).toContain("2 accepted, 1 skipped."))
    expect(said()).toContain("The one skipped has no suggested store. Choose one, or keep it here.")
    expect(sent()[0]![0]).toEqual([{ id: "s-refunds", decision: "accept" }, { id: "s-webhook", decision: "accept" }])
  })

  it("says which all is where there is more than was loaded", async () => {
    nextCursor = "more"
    open()
    await screen.findByText("fact refunds")
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select all 3 loaded" }))
    expect(bulk().getByText("3 selected of those loaded")).toBeTruthy()
  })

  it("leaves duplicates, and entries already there, out of a change of destination", async () => {
    listed = [move("refunds"), duplicate("webhook"), move("there", { entry: entry("there", { store: "board:research", storeName: "Research" }) })]
    open()
    await screen.findByText("fact refunds")
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select all 3" }))
    fireEvent.click(bulk().getByRole("button", { name: "Change destination…" }))
    const dialog = within(await screen.findByRole("dialog"))
    expect(dialog.getByText("1 duplicate is left out: it has no destination.")).toBeTruthy()
    fireEvent.click(dialog.getByRole("radio", { name: "Research" }))
    fireEvent.click(dialog.getByRole("button", { name: "Move 1 to Research" }))
    await waitFor(() => expect(said()).toContain("1 moved to Research, 2 skipped."))
    expect(sent()[0]![0]).toEqual([{ id: "s-refunds", decision: "change", target: "board:research" }])
  })

  it("marks beside its row what was not done, and keeps the row where another decided it", async () => {
    listed = [move("first"), move("second"), move("third")]
    decides({ "s-second": "stale", "s-third": "store_closed" })
    open()
    await screen.findByText("fact first")
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select all 3" }))
    fireEvent.click(bulk().getByRole("button", { name: "Accept" }))
    await waitFor(() => expect(said()).toContain("1 accepted, 2 not."))
    await settled()
    expect(screen.queryByText("fact first")).toBeNull()
    // Gone from the list, kept by the tab to say so, with nothing to press but Dismiss; no guess at why.
    expect(row("fact second").getByText("Not accepted: there was nothing left to decide.")).toBeTruthy()
    expect(row("fact second").queryByRole("button", { name: "Accept" })).toBeNull()
    // Where it stood, not moved to the top, where a scrolled list would leave it out of sight.
    expect([...document.querySelectorAll("[data-suggestion]")].map((item) => item.getAttribute("data-suggestion"))).toEqual(["s-second", "s-third"])
    expect(row("fact third").getByText("Not accepted: that store takes no new entries.")).toBeTruthy()
    expect(row("fact third").getByRole("button", { name: "Accept" })).toBeTruthy()
    fireEvent.click(row("fact second").getByRole("button", { name: "Dismiss" }))
    expect(screen.queryByText("fact second")).toBeNull()
    fireEvent.click(document.querySelector<HTMLElement>(".mem-said button")!)
    expect(document.activeElement).toBe(document.querySelector(".mem-list"))
  })

  it("shows a kept row only under a filter that would have listed it", async () => {
    decides({ "s-refunds": "stale" })
    open()
    await screen.findByText("fact refunds")
    await waitFor(() => expect(row("fact refunds").getByRole("button", { name: "Reject" })).toBeTruthy())
    fireEvent.click(row("fact refunds").getByRole("button", { name: "Reject" }))
    await waitFor(() => expect(said()).toContain("Not rejected."))
    expect(screen.getByText("fact refunds")).toBeTruthy()
    const section = (name: RegExp) => fireEvent.click(within(screen.getByRole("navigation", { name: "Memory sections" })).getByRole("button", { name }))
    section(/^Entries/)
    section(/^Review/)
    expect(await screen.findByText("fact lena")).toBeTruthy()
    expect(screen.getByText("fact refunds")).toBeTruthy()
    fireEvent.click(within(screen.getByRole("group", { name: "Suggestion type" })).getByRole("button", { name: /^Duplicate/ }))
    await waitFor(() => expect(screen.queryByText("fact refunds")).toBeNull())
  })

  it("says it cannot tell where the gateway did not answer, and keeps the selection", async () => {
    api.decide.mockRejectedValue(new Error("offline"))
    open()
    await screen.findByText("fact refunds")
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select all 3" }))
    fireEvent.click(bulk().getByRole("button", { name: "Reject" }))
    await waitFor(() => expect(said()).toContain("may not have been done"))
    expect(bulk().getByText("3 selected")).toBeTruthy()
  })
})

describe("out of a private store", () => {
  beforeEach(() => {
    listed = [diary("one"), move("refunds")]
    api.decide.mockRejectedValueOnce(confirmMove(["Ada", "Bo"]))
  })

  async function accept() {
    open()
    await screen.findByText("fact refunds")
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select all 2" }))
    fireEvent.click(bulk().getByRole("button", { name: "Accept" }))
    return within(await screen.findByRole("dialog"))
  }

  it("names who will read it, and after a no has done nothing and keeps the selection", async () => {
    const dialog = await accept()
    expect(dialog.getByText("Move this out of Personal?")).toBeTruthy()
    expect(dialog.getByText("the dentist is on Friday")).toBeTruthy()
    expect(dialog.getByText("Ada")).toBeTruthy()
    expect(dialog.getByText("Bo")).toBeTruthy()
    expect(dialog.getByText("Nothing has been decided yet, the other decisions included.")).toBeTruthy()
    fireEvent.click(dialog.getByRole("button", { name: "Cancel" }))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    expect(bulk().getByText("2 selected")).toBeTruthy()
    expect(sent()).toHaveLength(1)
  })

  it("sends the same decisions with a yes", async () => {
    const dialog = await accept()
    fireEvent.click(dialog.getByRole("button", { name: "Move and let them read it" }))
    await waitFor(() => expect(said()).toContain("2 accepted."))
    expect(sent()[1]).toEqual([sent()[0]![0], true])
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("drops the question, the selection and what was kept with the right to read the store", async () => {
    await accept()
    listed = [move("refunds")]
    api.stores.mockResolvedValue(STORES.filter((each) => each.id !== "board:personal"))
    await act(async () => refreshMemory(client, true))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    await settled()
    expect(document.body.textContent).not.toContain("dentist")
    expect(bulk().getByText("1 selected")).toBeTruthy()
  })

  it("drops a row it kept, once its store is lost", async () => {
    api.decide.mockReset()
    decides({ "s-one": "stale" })
    open()
    await screen.findByText("fact refunds")
    await waitFor(() => expect(row("the dentist is on Friday").getByRole("button", { name: "Reject" })).toBeTruthy())
    fireEvent.click(row("the dentist is on Friday").getByRole("button", { name: "Reject" }))
    await waitFor(() => expect(said()).toContain("Not rejected."))
    expect(screen.getByText("the dentist is on Friday")).toBeTruthy()
    api.stores.mockResolvedValue(STORES.filter((each) => each.id !== "board:personal"))
    await act(async () => refreshMemory(client, true))
    await waitFor(() => expect(screen.queryByText("the dentist is on Friday")).toBeNull())
  })
})

const section = (name: RegExp) => fireEvent.click(within(screen.getByRole("navigation", { name: "Memory sections", hidden: true })).getByRole("button", { name, hidden: true }))
/** A promise settled by hand, for a request still on its way. */
function held<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const nowPrivate = (id: string) => api.stores.mockResolvedValue(STORES.map((each) => (each.id === id ? { ...each, private: true } : each)))

describe("a yes covers what was shown", () => {
  const fromSupport = () => move("rota", { entry: entry("rota", { store: "board:support", storeName: "Support" }), target: "company" })

  beforeEach(() => {
    listed = [diary("one"), fromSupport()]
    api.decide.mockReset()
    decides()
  })

  async function ask() {
    open()
    await screen.findByText("fact rota")
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select all 2" }))
    fireEvent.click(bulk().getByRole("button", { name: "Accept" }))
    return within(await screen.findByRole("dialog"))
  }

  it("asks again, unconfirmed, where another store has become private under the question", async () => {
    api.decide.mockRejectedValueOnce(confirmMove(["Ada"])).mockRejectedValueOnce(confirmMove(["Ada", "Bo"]))
    const dialog = await ask()
    expect(dialog.queryByText("fact rota")).toBeNull()
    nowPrivate("board:support")
    fireEvent.click(dialog.getByRole("button", { name: "Move and let them read it" }))
    await waitFor(() => expect(screen.getByRole("dialog").textContent).toContain("fact rota"))
    expect(sent()[1]).toEqual([sent()[0]![0], undefined])
    expect(screen.getByRole("dialog").textContent).toContain("has changed since you were asked")
    expect(document.activeElement).toBe(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }))
    fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Move and let them read it" }))
    await waitFor(() => expect(said()).toContain("2 accepted."))
    expect(sent()[2]![1]).toBe(true)
  })

  it("quotes what became private since the list was read, the first time it asks", async () => {
    api.decide.mockRejectedValueOnce(confirmMove(["Ada"]))
    open()
    await screen.findByText("fact rota")
    nowPrivate("board:support")
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select all 2" }))
    fireEvent.click(bulk().getByRole("button", { name: "Accept" }))
    const dialog = within(await screen.findByRole("dialog"))
    expect(dialog.getByText("fact rota")).toBeTruthy()
    expect(dialog.getByText("the dentist is on Friday")).toBeTruthy()
  })

  it("sends nothing on a yes it cannot check", async () => {
    api.decide.mockRejectedValueOnce(confirmMove(["Ada"]))
    const dialog = await ask()
    api.stores.mockRejectedValue(new Error("offline"))
    fireEvent.click(dialog.getByRole("button", { name: "Move and let them read it" }))
    await waitFor(() => expect(said()).toContain("Nothing was decided: what would move could not be checked."))
    expect(sent()).toHaveLength(1)
  })

  it("leaves out of a late question what is in a store lost meanwhile", async () => {
    const answer = held<never>()
    api.decide.mockReturnValueOnce(answer.promise)
    open()
    await screen.findByText("fact rota")
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select all 2" }))
    fireEvent.click(bulk().getByRole("button", { name: "Accept" }))
    api.stores.mockResolvedValue(STORES.filter((each) => each.id !== "board:personal").map((each) => (each.id === "board:support" ? { ...each, private: true } : each)))
    await act(async () => answer.reject(confirmMove(["Ada"])))
    const dialog = await screen.findByRole("dialog")
    expect(dialog.textContent).toContain("fact rota")
    expect(dialog.textContent).not.toContain("dentist")
    fireEvent.click(within(dialog).getByRole("button", { name: "Move and let them read it" }))
    await waitFor(() => expect(sent()).toHaveLength(2))
    expect(sent()[1]).toEqual([[sent()[0]![0][1]], true])
    await waitFor(() => expect(said()).toContain("1 accepted, 1 skipped."))
    expect(said()).toContain("One is in a store you can no longer read")
  })

  const without = (...ids: string[]) => api.stores.mockResolvedValue(STORES.filter((each) => !ids.includes(each.id)))
  const yes = () => fireEvent.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Move and let them read it" }))

  it("counts what a yes left out, its store lost since the question", async () => {
    nowPrivate("board:support")
    api.decide.mockRejectedValueOnce(confirmMove(["Ada"]))
    await ask()
    api.stores.mockResolvedValue(STORES.filter((each) => each.id !== "board:personal").map((each) => (each.id === "board:support" ? { ...each, private: true } : each)))
    yes()
    await waitFor(() => expect(said()).toContain("1 accepted, 1 skipped."))
    expect(said()).toContain("One is in a store you can no longer read")
    expect(sent()[1]).toEqual([[sent()[0]![0][1]], true])
  })

  it("says nothing was decided where a yes has nothing left to send", async () => {
    listed = [diary("one")]
    api.decide.mockRejectedValueOnce(confirmMove(["Ada"]))
    open()
    await screen.findByText("the dentist is on Friday")
    await waitFor(() => expect(row("the dentist is on Friday").getByRole("button", { name: "Accept" })).toBeTruthy())
    fireEvent.click(row("the dentist is on Friday").getByRole("button", { name: "Accept" }))
    await screen.findByRole("dialog")
    without("board:personal")
    yes()
    await waitFor(() => expect(said()).toContain("Nothing was decided: none of this is in a store you can still read."))
    expect(said()).not.toContain("accepted")
    expect(sent()).toHaveLength(1)
  })

  it("says the same of a late question with nothing left in it", async () => {
    listed = [diary("one")]
    const answer = held<never>()
    api.decide.mockReturnValueOnce(answer.promise)
    open()
    await screen.findByText("the dentist is on Friday")
    await waitFor(() => expect(row("the dentist is on Friday").getByRole("button", { name: "Accept" })).toBeTruthy())
    fireEvent.click(row("the dentist is on Friday").getByRole("button", { name: "Accept" }))
    without("board:personal")
    await act(async () => answer.reject(confirmMove(["Ada"])))
    await waitFor(() => expect(said()).toContain("none of this is in a store you can still read."))
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("asks nothing where all that would move is in a store lost meanwhile", async () => {
    api.decide.mockRejectedValueOnce(confirmMove(["Ada"]))
    open()
    await screen.findByText("fact rota")
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select all 2" }))
    api.stores.mockResolvedValue(STORES.filter((each) => each.id !== "board:personal"))
    fireEvent.click(bulk().getByRole("button", { name: "Accept" }))
    await waitFor(() => expect(said()).toContain("Nothing was decided"))
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it.each([["at once", false], ["after it has been left", true]])("is not put to a later opening of the tab (answered %s)", async (_, late) => {
    const answer = held<never>()
    api.decide.mockReset()
    api.decide.mockReturnValue(answer.promise)
    open()
    await screen.findByText("fact rota")
    await waitFor(() => expect(row("fact rota").getByRole("button", { name: "Accept" })).toBeTruthy())
    fireEvent.click(row("the dentist is on Friday").getByRole("button", { name: "Accept" }))
    if (!late) {
      await act(async () => answer.reject(confirmMove(["Ada"])))
      await screen.findByRole("dialog")
    }
    section(/^Entries/)
    if (late) await act(async () => answer.reject(confirmMove(["Ada"])))
    section(/^Review/)
    await screen.findByText("fact rota")
    await settled()
    expect(screen.queryByRole("dialog")).toBeNull()
  })
})

describe("what is said when the whole request fails", () => {
  it.each([
    ["the caller was lost part-way", new MemoryApiError(403, "Send x-hundredfold-caller-session.", "identify_session"), /may not have been done/],
    ["it was refused before any", new MemoryApiError(400, "decisions must be a list.", "bad_request"), /Nothing was decided\. decisions must be a list\./],
  ])("where %s", async (_, error, words) => {
    api.decide.mockRejectedValue(error)
    open()
    await screen.findByText("fact refunds")
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select all 3" }))
    fireEvent.click(bulk().getByRole("button", { name: "Reject" }))
    await waitFor(() => expect(said()).toMatch(words))
    expect(said()).not.toContain("x-hundredfold")
    if (error.code !== "bad_request") expect(said()).not.toContain("Nothing was decided")
  })
})

describe("while the list is being read again", () => {
  it("does not say there is nothing where every loaded row was decided and more wait", async () => {
    listed = [move("first")]
    nextCursor = "more"
    open()
    await screen.findByText("fact first")
    await waitFor(() => expect(row("fact first").getByRole("button", { name: "Accept" })).toBeTruthy())
    await settled()
    api.review.mockReturnValue(new Promise(() => {}))
    fireEvent.click(row("fact first").getByRole("button", { name: "Accept" }))
    await waitFor(() => expect(said()).toContain("Accepted."))
    expect(screen.getByText("Loading suggestions…")).toBeTruthy()
    expect(screen.queryByText("Nothing to review")).toBeNull()
  })

  it("does not bring a decided row back with a next page that was on its way", async () => {
    listed = [move("first"), move("second")]
    nextCursor = "more"
    open()
    await screen.findByText("fact first")
    await waitFor(() => expect(row("fact first").getByRole("button", { name: "Reject" })).toBeTruthy())
    await settled()
    const next = held<MemoryReviewWire>()
    api.review.mockImplementation((query: URLSearchParams) => (query.get("cursor") ? next.promise : new Promise(() => {})))
    fireEvent.click(screen.getByRole("button", { name: "Load more" }))
    fireEvent.click(row("fact first").getByRole("button", { name: "Reject" }))
    await waitFor(() => expect(screen.queryByText("fact first")).toBeNull())
    await act(async () => next.resolve({ suggestions: [move("third")], counts: { move: 2, personal: 0, duplicate: 0 }, nextCursor: null }))
    expect(screen.queryByText("fact first")).toBeNull()
  })

  it("reads the older entry of a duplicate again only when who may read may have changed", async () => {
    open()
    await screen.findByText("the older copy")
    await settled()
    await act(async () => refreshMemory(client))
    await settled()
    fireEvent.click(row("fact refunds").getByRole("button", { name: "Reject" }))
    await waitFor(() => expect(said()).toContain("Rejected."))
    await settled()
    expect(api.entry).toHaveBeenCalledTimes(1)
    api.entry.mockRejectedValue(new MemoryApiError(404, "There is no such entry.", "not_found"))
    await act(async () => refreshMemory(client, true))
    expect(await screen.findByText("The older entry could not be read.")).toBeTruthy()
    expect(screen.queryByText("the older copy")).toBeNull()
  })

  it("does not read the older entry a second time for a write made while it was loading", async () => {
    const answer = held<unknown>()
    api.entry.mockReturnValue(answer.promise)
    open()
    await screen.findByText("Loading…")
    await act(async () => refreshMemory(client))
    await act(async () => answer.resolve({ entry: entry("older", { text: "the older copy" }), history: [], can: {} }))
    expect(await screen.findByText("the older copy")).toBeTruthy()
    await settled()
    expect(api.entry).toHaveBeenCalledTimes(1)
  })

  it("reads the older entry afresh for a new suggestion about it", async () => {
    open()
    await screen.findByText("the older copy")
    await settled()
    api.entry.mockResolvedValue({ entry: entry("older", { text: "the older copy, edited" }), history: [], can: {} })
    listed = [{ ...duplicate("webhook"), id: "s-again" }]
    await act(async () => refreshMemory(client))
    expect(await screen.findByText("the older copy, edited")).toBeTruthy()
  })
})

describe("an older entry that could not be read", () => {
  it.each([
    ["a live update", () => refreshMemory(client)],
    ["the window taking focus", () => void window.dispatchEvent(new Event("focus"))],
    ["the tab being shown", () => void window.dispatchEvent(new Event("visibilitychange"))],
    ["the connection coming back", () => { onlineManager.setOnline(false); onlineManager.setOnline(true) }],
  ])("is read again on %s, and then left alone", async (_, happens) => {
    api.entry.mockRejectedValue(new Error("restarting"))
    open()
    await screen.findByText("The older entry could not be read.", {}, { timeout: 3000 })
    await settled()
    api.entry.mockReset()
    api.entry.mockResolvedValue({ entry: entry("older", { text: "the older copy" }), history: [], can: {} })
    await act(async () => happens())
    expect(await screen.findByText("the older copy")).toBeTruthy()
    await settled()
    await act(async () => happens())
    await settled()
    expect(api.entry).toHaveBeenCalledTimes(1)
  })

  it("is not asked for again where it was refused", async () => {
    api.entry.mockRejectedValue(new MemoryApiError(404, "There is no such entry.", "not_found"))
    open()
    await screen.findByText("The older entry could not be read.")
    await settled()
    await act(async () => { window.dispatchEvent(new Event("focus")); window.dispatchEvent(new Event("visibilitychange")); refreshMemory(client) })
    await settled()
    expect(api.entry).toHaveBeenCalledTimes(1)
  })
})

describe("guards", () => {
  it("opens Move … to only when it is asked for", async () => {
    listed = [move("first"), move("second")]
    open()
    await screen.findByText("fact first")
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select all 2" }))
    fireEvent.click(bulk().getByRole("button", { name: "Change destination…" }))
    await screen.findByRole("dialog")
    listed = [move("third")]
    await act(async () => refreshMemory(client))
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull())
    await screen.findByText("fact third")
    pick("fact third")
    expect(bulk().getByText("1 selected")).toBeTruthy()
    expect(screen.queryByRole("dialog")).toBeNull()
  })

  it("selects no more than one request takes, and says so", async () => {
    most.decisions = 2
    open()
    await screen.findByText("fact refunds")
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select the first 2" }))
    expect(bulk().getByText("2 selected")).toBeTruthy()
    expect((screen.getByRole("checkbox", { name: "Select: fact webhook" }) as HTMLInputElement).disabled).toBe(true)
    fireEvent.click(bulk().getByRole("button", { name: "Reject" }))
    await waitFor(() => expect(sent()[0]![0]).toHaveLength(2))
  })

  it("quotes no kept row before the stores it may be from have been read", async () => {
    listed = [diary("one")]
    decides({ "s-one": "stale" })
    const first = open()
    await screen.findByText("the dentist is on Friday")
    await waitFor(() => expect(row("the dentist is on Friday").getByRole("button", { name: "Reject" })).toBeTruthy())
    fireEvent.click(row("the dentist is on Friday").getByRole("button", { name: "Reject" }))
    await waitFor(() => expect(said()).toContain("Not rejected."))
    first.unmount()
    api.stores.mockReturnValue(new Promise(() => {}))
    open()
    expect(await screen.findByText("Nothing to review")).toBeTruthy()
    expect(document.body.textContent).not.toContain("dentist")
  })

  it("marks a pinned entry, which accepting a duplicate archives all the same", async () => {
    listed = [duplicate("kept")]
    listed[0]!.entry.pinned = true
    open()
    await screen.findByText("fact kept")
    expect(row("fact kept").getByText("Pinned")).toBeTruthy()
  })
})

describe("a pinned entry that a decision would move", () => {
  const LINE = "Moving it takes its pin off."
  const pinned = (suggestion: MemorySuggestionWire): MemorySuggestionWire => ({ ...suggestion, entry: { ...suggestion.entry, pinned: true } })

  it("says so on its row before the press, and not where nothing would move", async () => {
    listed = [
      pinned(move("refunds")), pinned(personal("lena")), pinned(duplicate("webhook")), move("plain"),
      pinned(move("locked", { entry: entry("locked", { store: "board:readonly", storeName: "Readonly" }) })),
    ]
    open()
    await screen.findByText("fact refunds")
    await waitFor(() => expect(row("fact refunds").getByText(LINE)).toBeTruthy())
    expect(row("fact lena").getByText(LINE)).toBeTruthy()
    for (const text of ["fact webhook", "fact plain", "fact locked"]) expect(row(text).queryByText(LINE)).toBeNull()
  })

  it("says how many of those selected are pinned, a duplicate's archive aside", async () => {
    listed = [pinned(move("refunds")), pinned(move("lena")), move("plain"), pinned(duplicate("webhook"))]
    open()
    await screen.findByText("fact refunds")
    const select = async (text: string) => fireEvent.click(await screen.findByRole("checkbox", { name: `Select: ${text}` }))
    await select("fact webhook")
    await select("fact plain")
    expect(bulk().queryByText(/pin off|pins off/)).toBeNull()
    await select("fact refunds")
    expect(bulk().getByText("1 is pinned: moving it takes its pin off.")).toBeTruthy()
    await select("fact lena")
    expect(bulk().getByText("2 are pinned: moving them takes their pins off.")).toBeTruthy()
    await select("fact plain")
    await select("fact lena")
    // A duplicate is still selected beside it, so "it" alone would not say which.
    expect(bulk().getByText("1 is pinned: moving it takes its pin off.")).toBeTruthy()
    await select("fact webhook")
    expect(bulk().getByText(LINE)).toBeTruthy()
  })

  it("says so where another store is chosen for several, leaving out what is there already", async () => {
    listed = [move("refunds"), pinned(move("there", { entry: entry("there", { store: "board:research", storeName: "Research" }) }))]
    open()
    await screen.findByText("fact refunds")
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select all 2" }))
    fireEvent.click(bulk().getByRole("button", { name: "Change destination…" }))
    const dialog = within(await screen.findByRole("dialog"))
    expect(dialog.getByText("1 is pinned: moving it takes its pin off.")).toBeTruthy()
    fireEvent.click(dialog.getByRole("radio", { name: "Research" }))
    expect(dialog.queryByText(/pin off/)).toBeNull()
    fireEvent.click(dialog.getByRole("radio", { name: "Support" }))
    expect(dialog.getByText("1 is pinned: moving it takes its pin off.")).toBeTruthy()
    // Only the pinned one would move to Company, the other being there already.
    fireEvent.click(dialog.getByRole("radio", { name: "Company" }))
    expect(dialog.getByText("1 is pinned: moving it takes its pin off.")).toBeTruthy()
  })

  it("says so in the question before anything leaves a private store", async () => {
    listed = [pinned(diary("one"))]
    api.decide.mockRejectedValueOnce(confirmMove(["Ada"]))
    open()
    await screen.findByText("the dentist is on Friday")
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }))
    expect(within(await screen.findByRole("dialog")).getByText(LINE)).toBeTruthy()
  })

  it.each([
    ["only one it does not quote", [diary("one"), pinned(move("refunds"))], "1 of the others being moved is pinned: moving it takes its pin off."],
    ["some it does not quote", [pinned(diary("one")), pinned(move("refunds"))], "2 of the entries being moved are pinned: moving them takes their pins off."],
  ])("does not let the question's quote be taken for the pinned entry: %s", async (_name, rows, words) => {
    listed = rows
    api.decide.mockRejectedValueOnce(confirmMove(["Ada"]))
    open()
    await screen.findByText("the dentist is on Friday")
    fireEvent.click(await screen.findByRole("checkbox", { name: "Select all 2" }))
    fireEvent.click(bulk().getByRole("button", { name: "Accept" }))
    const dialog = within(await screen.findByRole("dialog"))
    expect(dialog.getByText(words)).toBeTruthy()
    expect(dialog.queryByText(LINE)).toBeNull()
  })

  it("says so over the list of stores on a phone, which covers the row", async () => {
    device.phone = true
    listed = [pinned(move("refunds"))]
    open()
    await screen.findByText("fact refunds")
    fireEvent.click(await screen.findByRole("button", { name: "Change…" }))
    expect(within(await screen.findByRole("dialog")).getByText(LINE)).toBeTruthy()
  })
})

describe("keyboard and screen reader", () => {
  it("has the result's region there before there is a result", async () => {
    open()
    await screen.findByText("fact refunds")
    expect(document.querySelector('.mem-said[role="status"]')!.textContent).toBe("")
  })

  it("puts the focus on the row that took the place of the one it was on", async () => {
    listed = [move("first"), move("second")]
    open()
    await screen.findByText("fact first")
    await waitFor(() => expect(row("fact first").getByRole("button", { name: "Accept" })).toBeTruthy())
    const accept = row("fact first").getByRole("button", { name: "Accept" })
    accept.focus()
    fireEvent.click(accept)
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("checkbox", { name: "Select: fact second" })))
  })

  it("puts the focus on what was said once a bulk decision takes its buttons away", async () => {
    open()
    await screen.findByText("fact refunds")
    pick("fact refunds")
    const reject = bulk().getByRole("button", { name: "Reject" })
    reject.focus()
    fireEvent.click(reject)
    await waitFor(() => expect(document.activeElement).toBe(document.querySelector(".mem-said")))
  })

  it("sends one request while one is on its way", async () => {
    api.decide.mockReturnValue(new Promise(() => {}))
    open()
    await screen.findByText("fact refunds")
    await waitFor(() => expect(row("fact refunds").getByRole("button", { name: "Accept" })).toBeTruthy())
    const accept = row("fact refunds").getByRole("button", { name: "Accept" })
    fireEvent.click(accept)
    await waitFor(() => expect(accept.getAttribute("aria-disabled")).toBe("true"))
    fireEvent.click(accept)
    expect(sent()).toHaveLength(1)
  })
})
