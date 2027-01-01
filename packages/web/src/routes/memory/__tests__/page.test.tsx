import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import type { MemoryEntryWire, MemoryListWire, MemoryStoreWire } from "@/lib/memory-api"

const api = vi.hoisted(() => ({ list: vi.fn(), stores: vi.fn(), add: vi.fn(), status: vi.fn() }))
vi.mock("@/lib/memory-api", () => ({ memoryApi: api }))
const who = vi.hoisted(() => ({ member: null as null | { user: { id: string } }, owner: null as null | { user: { id: string } } }))
vi.mock("@/hooks/use-principal", () => ({ useMember: () => who.member, usePrincipal: () => who.member ?? who.owner }))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
vi.mock("@/hooks/use-projects", () => ({ useProjectList: () => [] }))
const device = vi.hoisted(() => ({ phone: false }))
vi.mock("@/routes/todos/board/phone-board", async (original) => ({ ...(await original<object>()), useIsBoardMobile: () => device.phone }))

import { appViewPushed } from "@/components/shell/tabs/app-tabs"
import { refreshMemory } from "@/lib/memory-refresh"
import MemoryPage from "../page"
import { useMemoryAddress } from "../use-memory-address"

const entry = (id: string, extra: Partial<MemoryEntryWire> = {}): MemoryEntryWire => ({
  id, store: "board:support", storeName: "Support", private: false, text: `fact ${id}`, kind: "fact",
  writer: { kind: "employee", id: "ada", name: "Ada" }, sessionId: null, sessionTitle: null, todoId: null, project: null, deposited: false,
  createdAt: "2026-01-05T10:00:00.000Z", updatedAt: "2026-01-05T10:00:00.000Z", version: 1, strength: 0.9, recallCount: 0, lastUsedAt: null,
  pinned: false, archivedAt: null, archivedReason: null, movedFrom: null, indexed: true, ...extra,
})
const store = (id: string, name: string, extra: Partial<MemoryStoreWire> = {}): MemoryStoreWire =>
  ({ id, name, kind: id === "company" ? "company" : "board", private: false, entries: 3, archived: 0, role: "operator", closed: false, ...extra })
const listed = (entries: MemoryEntryWire[], extra: Partial<MemoryListWire> = {}): MemoryListWire =>
  ({ entries, nextCursor: null, total: entries.length, degraded: false, ...extra })

let client: QueryClient
let address = ""
let path = ""
let go: NavigateFunction
function Address() {
  const location = useLocation()
  address = location.search
  path = location.pathname
  go = useNavigate()
  return null
}
const back = () => act(async () => { await go(-1) })

/** A promise settled by hand, for a request still on its way. */
function held<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const added = { id: "new", store: "board:support", storeName: "Support" }

function open(at = "/memory", before: string[] = []) {
  // The page's reads are tried twice, as in the app; with no wait in between.
  client = new QueryClient({ defaultOptions: { queries: { retry: false, retryDelay: 0 } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[...before, at]}><MemoryPage /><Address /></MemoryRouter>
    </QueryClientProvider>,
  )
}

const asked = () => api.list.mock.calls.map(([query]) => Object.fromEntries(query as URLSearchParams))
/** A row's button, by the text of its entry. */
const rowOf = (text: string) => screen.getByText(text).closest("button")!
const textBox = () => screen.getByRole("textbox", { name: "Text" }) as HTMLTextAreaElement

beforeEach(() => {
  who.member = null
  who.owner = null
  device.phone = false
  sessionStorage.clear()
  vi.clearAllMocks()
  api.list.mockResolvedValue(listed([entry("one"), entry("two", { pinned: true }), entry("three", { strength: 0.1 })]))
  api.stores.mockResolvedValue([store("company", "Company"), store("board:support", "Support"), store("board:events", "Events", { closed: true })])
  api.status.mockResolvedValue({ enabled: true, backend: { type: "mem0", state: "ok", error: null }, pendingJobs: 0, oldestPendingAt: null })
  api.add.mockResolvedValue({ id: "new", store: "board:support", storeName: "Support" })
})

describe("the list", () => {
  it("says every state in words", async () => {
    open()
    expect(await screen.findByText("fact one")).toBeTruthy()
    const rows = screen.getByText("fact one").closest("ul")!
    expect(within(rows).getAllByRole("listitem").map((row) => /Strong|Pinned|Nearly archived/.exec(row.textContent!)?.[0]))
      .toEqual(["Strong", "Pinned", "Nearly archived"])
  })

  it("reads the next page by the cursor, and moves the focus to it when the button goes", async () => {
    api.list
      .mockResolvedValueOnce(listed([entry("one")], { total: 2, nextCursor: "after-one" }))
      .mockResolvedValue(listed([entry("two")], { total: 2 }))
    open()
    expect(await screen.findByText("1 of 2 shown")).toBeTruthy()
    const more = screen.getByRole("button", { name: "Load more" })
    more.focus()
    fireEvent.click(more)
    await screen.findByText("fact two")
    expect(asked()[1]!.cursor).toBe("after-one")
    await waitFor(() => expect(document.activeElement).toBe(rowOf("fact two")))
  })

  it("never calls a search's total a count of matches, and reaches further by a larger limit", async () => {
    api.list.mockResolvedValue(listed([entry("one")], { total: 137 }))
    open("/memory?q=fact")
    await screen.findByText("1 shown")
    expect(document.body.textContent).not.toContain("137")
    expect(asked()[0]).toMatchObject({ q: "fact", limit: "50", sort: "relevance" })
    fireEvent.click(screen.getByRole("button", { name: "Show more" }))
    await waitFor(() => expect(asked().at(-1)!.limit).toBe("100"))
    expect(asked().at(-1)!.cursor).toBeUndefined()
  })

  it("says nothing of a store it may not show, and offers the way back", async () => {
    api.list.mockImplementation(async (query: URLSearchParams) => {
      if (query.get("store")) throw new ApiError(403, "That store is not available to you.", "store_not_available")
      return listed([entry("one")])
    })
    open("/memory?store=board%3Agone")
    fireEvent.click(await screen.findByRole("button", { name: "Show all stores" }))
    await screen.findByText("fact one")
    expect(address).toBe("")
  })

  it("takes the rows away with the right to read them, but not with a gateway that is down", async () => {
    open("/memory?store=board%3Asupport")
    await screen.findByText("fact one")
    api.list.mockRejectedValue(new Error("down"))
    await act(async () => refreshMemory(client))
    await waitFor(() => expect(client.isFetching()).toBe(0))
    expect(screen.getByText("fact one")).toBeTruthy()
    api.list.mockRejectedValue(new ApiError(403, "That store is not available to you.", "store_not_available"))
    await act(async () => refreshMemory(client))
    expect(await screen.findByText("That store is not available to you")).toBeTruthy()
    expect(screen.queryByText("fact one")).toBeNull()
  })

  it.each(["constructor", "toString", "__proto__"])("drops a date it does not know (%s)", async (written) => {
    open(`/memory?written=${written}`)
    expect(await screen.findByText("fact one")).toBeTruthy()
    expect(asked()[0]!.from).toBeUndefined()
  })

  it("offers to clear what matches nothing", async () => {
    api.list.mockImplementation(async (query: URLSearchParams) => listed(query.get("kind") ? [] : [entry("one")]))
    open("/memory?kind=log&sort=strength")
    await screen.findByText("No entries match")
    fireEvent.click(screen.getAllByRole("button", { name: "Clear all" }).at(-1)!)
    await screen.findByText("fact one")
    expect(address).toBe("?sort=strength")
  })

  it("tells the operator why search is by words, and a member only that it is", async () => {
    api.status.mockResolvedValue({ enabled: true, backend: { type: "mem0", state: "unauthorised", error: "401" }, pendingJobs: 0, oldestPendingAt: null })
    const first = open()
    expect(await screen.findByText(/The search server refused the key\./)).toBeTruthy()
    first.unmount()
    who.member = { user: { id: "u1" } }
    api.status.mockClear()
    api.list.mockResolvedValue(listed([entry("one")], { degraded: true }))
    open("/memory?q=fact")
    expect(await screen.findByText(/Search matches words, not meaning, for now\./)).toBeTruthy()
    expect(api.status).not.toHaveBeenCalled()
  })
})

describe("a new entry", () => {
  it("goes to the store the page shows, and the list is read again", async () => {
    open("/memory?store=board%3Asupport")
    await screen.findByText("fact one")
    fireEvent.click(screen.getByRole("button", { name: "Add" }))
    fireEvent.change(textBox(), { target: { value: "Ring before ten." } })
    const reads = api.list.mock.calls.length
    fireEvent.click(screen.getByRole("button", { name: "Add entry" }))
    expect(await screen.findByText("Added to Support.")).toBeTruthy()
    expect(api.add.mock.calls[0]![0]).toEqual({ store: "board:support", text: "Ring before ten.", kind: "fact" })
    await waitFor(() => expect(api.list.mock.calls.length).toBeGreaterThan(reads))
    expect(screen.queryByRole("alert")).toBeNull()
    await waitFor(() => expect(screen.queryByRole("complementary", { name: "New entry" })).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "Add" })))
    // The next one starts empty: the last entry's store is not carried over.
    expect(sessionStorage.length).toBe(0)
  })

  it("keeps what was typed through a live update, a close and a page opened again", async () => {
    const first = open("/memory?add=1")
    await screen.findByRole("radio", { name: "Company" })
    fireEvent.change(textBox(), { target: { value: "Half a thought" } })
    await act(() => client.invalidateQueries({ queryKey: ["memory"] }))
    expect(textBox().value).toBe("Half a thought")
    fireEvent.click(screen.getByRole("button", { name: "Close" }))
    fireEvent.click(await screen.findByRole("button", { name: "Add" }))
    expect(textBox().value).toBe("Half a thought")
    first.unmount()
    open("/memory?add=1")
    await waitFor(() => expect(textBox().value).toBe("Half a thought"))
  })

  it("keeps the text when the store refuses it, and does not offer a closed store", async () => {
    api.add.mockRejectedValue(new ApiError(409, "closed", "store_closed"))
    open("/memory?add=1")
    fireEvent.click(await screen.findByRole("radio", { name: "Support" }))
    expect(screen.queryByRole("radio", { name: "Events" })).toBeNull()
    fireEvent.change(textBox(), { target: { value: "Keep me" } })
    fireEvent.click(screen.getByRole("button", { name: "Add entry" }))
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", "That store takes no new entries now. Pick another store.")
    expect(textBox().value).toBe("Keep me")
  })

  it("never moves words to another store when the picked one stops taking entries", async () => {
    open("/memory?add=1&store=board%3Asupport")
    await screen.findByRole("radio", { name: "Support" })
    fireEvent.change(textBox(), { target: { value: "Meant for Support" } })
    api.stores.mockResolvedValue([store("company", "Company"), store("board:support", "Support", { closed: true })])
    await act(() => client.invalidateQueries({ queryKey: ["memory"] }))
    await waitFor(() => expect(screen.queryByRole("radio", { name: "Support" })).toBeNull())
    fireEvent.click(screen.getByRole("button", { name: "Add entry" }))
    expect((await screen.findByRole("alert")).textContent).toBe("That store takes no new entries now. Pick another store.")
    expect(textBox().value).toBe("Meant for Support")
    expect(api.add).not.toHaveBeenCalled()
  })

  it("is not offered while a store that takes none is shown", async () => {
    api.stores.mockResolvedValue([store("company", "Company"), store("board:support", "Support", { role: "viewer" })])
    open("/memory?store=board%3Asupport")
    await screen.findByText("fact one")
    await waitFor(() => expect(screen.queryByRole("button", { name: "Add" })).toBeNull())
  })

  it("is not sent without a store or words, and says which is missing", async () => {
    open("/memory?add=1")
    await screen.findByRole("radio", { name: "Company" })
    fireEvent.click(screen.getByRole("button", { name: "Add entry" }))
    expect((await screen.findByRole("alert")).textContent).toBe("Pick a store.")
    fireEvent.click(screen.getByRole("radio", { name: "Company" }))
    expect(screen.getByRole("alert").textContent).toBe("Write something to remember.")
    expect(api.add).not.toHaveBeenCalled()
  })

  it("is not offered to someone who may only read", async () => {
    who.member = { user: { id: "u1" } }
    api.stores.mockResolvedValue([store("board:support", "Support", { role: "viewer" })])
    open()
    await screen.findByText("fact one")
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull()
    expect(screen.getByRole("link", { name: "Your boards" }).getAttribute("href")).toBe("/")
  })
})

describe("words that are waiting", () => {
  const supportClosed = [store("company", "Company"), store("board:support", "Support", { closed: true })]

  it("stay with their store when more is typed after it has gone", async () => {
    open("/memory?add=1&store=company")
    fireEvent.click(await screen.findByRole("radio", { name: "Support" }))
    fireEvent.change(textBox(), { target: { value: "Meant for Support" } })
    api.stores.mockResolvedValue(supportClosed)
    await act(() => client.invalidateQueries({ queryKey: ["memory"] }))
    await waitFor(() => expect(screen.queryByRole("radio", { name: "Support" })).toBeNull())
    fireEvent.change(textBox(), { target: { value: "Meant for Support!" } })
    expect((screen.getByRole("radio", { name: "Company" }) as HTMLInputElement).checked).toBe(false)
    fireEvent.click(screen.getByRole("button", { name: "Add entry" }))
    expect((await screen.findByRole("alert")).textContent).toBe("That store takes no new entries now. Pick another store.")
    expect(api.add).not.toHaveBeenCalled()
  })

  it("wait for the stores to be read, and keep the store they were for", async () => {
    const first = open("/memory?add=1")
    fireEvent.click(await screen.findByRole("radio", { name: "Support" }))
    fireEvent.change(textBox(), { target: { value: "Held" } })
    first.unmount()
    const stores = held<MemoryStoreWire[]>()
    api.stores.mockReturnValue(stores.promise)
    open("/memory?add=1&store=company")
    expect(await screen.findByText("Loading stores…")).toBeTruthy()
    expect(screen.queryByText("There is no store you can add to.")).toBeNull()
    await act(async () => stores.resolve([store("company", "Company"), store("board:support", "Support")]))
    await waitFor(() => expect(textBox().value).toBe("Held"))
    fireEvent.change(textBox(), { target: { value: "Held still" } })
    expect((screen.getByRole("radio", { name: "Support" }) as HTMLInputElement).checked).toBe(true)
  })

  it("says the stores could not be read, and reads them again", async () => {
    api.stores.mockRejectedValueOnce(new Error("down")).mockRejectedValueOnce(new Error("down"))
    open("/memory?add=1")
    expect((await screen.findByRole("alert")).textContent).toBe("The stores could not be read.")
    fireEvent.click(screen.getByRole("button", { name: "Try again" }))
    expect(await screen.findByRole("radio", { name: "Company" })).toBeTruthy()
  })
})

describe("an add whose answer is lost", () => {
  const UNSURE = "The gateway did not confirm it, so it may have been added. Look in the list before you try again. Your text is still here."

  it.each([["no answer", new TypeError("Failed to fetch")], ["a 5xx", new ApiError(502, "bad gateway")]])(
    "is said to have perhaps gone in after %s, keeps the words and reads the list again", async (_name, error) => {
      api.add.mockRejectedValue(error)
      open("/memory?add=1&store=board%3Asupport")
      await screen.findByRole("radio", { name: "Support" })
      await screen.findByText("fact one")
      fireEvent.change(textBox(), { target: { value: "Ring before ten." } })
      const reads = api.list.mock.calls.length
      fireEvent.click(screen.getByRole("button", { name: "Add entry" }))
      expect((await screen.findByRole("alert")).textContent).toBe(UNSURE)
      expect(textBox().value).toBe("Ring before ten.")
      await waitFor(() => expect(api.list.mock.calls.length).toBeGreaterThan(reads))
      fireEvent.click(screen.getByRole("button", { name: "Close" }))
      expect((await screen.findByRole("alert")).textContent)
        .toBe("Your entry may not have been added. Look in the list before adding it again. Its text is kept in New entry.")
    })
})

describe("words typed just before a view is pushed", () => {
  it.each([
    ["an entry", () => fireEvent.click(rowOf("fact one")), "entry=one"],
    ["New entry", () => fireEvent.click(screen.getByRole("button", { name: "Add" })), "add=1"],
  ])("are still searched for on the way back from %s", async (_name, push, pushed) => {
    device.phone = true
    open("/memory", ["/org"])
    await screen.findByText("fact one")
    await screen.findByRole("button", { name: "Add" })
    fireEvent.change(screen.getByRole("searchbox", { name: "Search memory" }), { target: { value: "export" } })
    push()
    expect(address).toBe(`?q=export&${pushed}`)
    await back()
    expect(address).toBe("?q=export")
    expect((screen.getByRole("searchbox", { name: "Search memory" }) as HTMLInputElement).value).toBe("export")
    await back()
    expect(path).toBe("/org")
  })

  it("leaves nothing behind for a later view once they are cleared", async () => {
    device.phone = true
    open("/memory?q=export")
    await screen.findByText("fact one")
    fireEvent.change(screen.getByRole("searchbox", { name: "Search memory" }), { target: { value: "exports" } })
    await act(async () => { await go("/memory?kind=fact") })
    fireEvent.click((await screen.findByText("fact one")).closest("button")!)
    expect(address).toBe("?kind=fact&entry=one")
  })
})

describe("leaving a new entry", () => {
  it.each([["desktop", false], ["phone", true]])("takes one Back to leave the page after it was closed (%s)", async (_, phone) => {
    device.phone = phone
    open("/memory", ["/org"])
    await screen.findByText("fact one")
    fireEvent.click(await screen.findByRole("button", { name: "Add" }))
    fireEvent.click(await screen.findByRole("button", { name: phone ? "Back to Memory" : "Close" }))
    await screen.findByText("fact one")
    expect(address).toBe("")
    await back()
    expect(path).toBe("/org")
  })

  it("leaves a phone's view by the back button", async () => {
    device.phone = true
    open("/memory", ["/org"])
    fireEvent.click(await screen.findByRole("button", { name: "Add" }))
    await screen.findByRole("textbox", { name: "Text" })
    await back()
    expect(path).toBe("/memory")
    expect(address).toBe("")
  })

  it("keeps the search made while it was open", async () => {
    open("/memory")
    fireEvent.click(await screen.findByRole("button", { name: "Add" }))
    fireEvent.change(screen.getByRole("searchbox", { name: "Search memory" }), { target: { value: "export" } })
    await waitFor(() => expect(address).toBe("?add=1&q=export"))
    fireEvent.click(screen.getByRole("button", { name: "Close" }))
    expect(address).toBe("?q=export")
  })

  it("is not opened a second time by Add", async () => {
    open("/memory", ["/org"])
    fireEvent.click(await screen.findByRole("button", { name: "Add" }))
    fireEvent.click(screen.getByRole("button", { name: "Add" }))
    fireEvent.click(screen.getByRole("button", { name: "Close" }))
    expect(address).toBe("")
  })

  it("is not left a second time by a late answer, which is still said", async () => {
    device.phone = true
    const answer = held<typeof added>()
    api.add.mockReturnValue(answer.promise)
    open("/memory?store=board%3Asupport", ["/org"])
    await screen.findByText("fact one")
    fireEvent.click(await screen.findByRole("button", { name: "Add" }))
    fireEvent.change(textBox(), { target: { value: "Slow one" } })
    fireEvent.click(screen.getByRole("button", { name: "Add entry" }))
    await screen.findByRole("button", { name: "Adding…" })
    fireEvent.click(screen.getByRole("button", { name: "Back to Memory" }))
    await screen.findByText("fact one")
    await act(async () => answer.resolve(added))
    expect(await screen.findByText("Added to Support.")).toBeTruthy()
    expect(path).toBe("/memory")
    expect(sessionStorage.length).toBe(0)
  })

  it("is not sent twice from a form opened again, and keeps what that one was given since", async () => {
    const answer = held<typeof added>()
    api.add.mockReturnValue(answer.promise)
    open("/memory?add=1&store=board%3Asupport")
    await screen.findByRole("radio", { name: "Support" })
    fireEvent.change(textBox(), { target: { value: "First" } })
    fireEvent.click(screen.getByRole("button", { name: "Add entry" }))
    fireEvent.click(screen.getByRole("button", { name: "Close" }))
    fireEvent.click(await screen.findByRole("button", { name: "Add" }))
    fireEvent.click(await screen.findByRole("button", { name: "Adding…" }))
    expect(api.add).toHaveBeenCalledTimes(1)
    fireEvent.change(textBox(), { target: { value: "Second" } })
    await act(async () => answer.resolve(added))
    await screen.findByRole("button", { name: "Add entry" })
    expect(textBox().value).toBe("Second")
  })
})

describe("a search's words in a row", () => {
  it("are marked whole, as the search matches them, and not inside other words", async () => {
    api.list.mockResolvedValue(listed([entry("one", { text: "Customers are told to export reports, not exports. To: finance." })]))
    open(`/memory?q=${encodeURIComponent("to export, finance?")}`)
    await waitFor(() => expect([...document.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(["to", "export", "To", "finance"]))
    expect(document.querySelector(".mem-row__t")!.textContent).toBe("Customers are told to export reports, not exports. To: finance.")
  })

  it("leave what lies between them as one piece, so a long row costs no more to draw", async () => {
    api.list.mockResolvedValue(listed([entry("one", { text: "export the monthly reports for every finance team, then export again" })]))
    open("/memory?q=export")
    await waitFor(() => expect(document.querySelectorAll("mark")).toHaveLength(2))
    // Mark, the words between, mark, the rest.
    expect(document.querySelector(".mem-row__t")!.childNodes).toHaveLength(4)
  })
})

describe("further entries that do not come", () => {
  it("leave the found rows, say so and can be asked for again", async () => {
    api.list.mockImplementation(async (query: URLSearchParams) => {
      if (query.get("limit") === "100") throw new Error("500")
      return listed([entry("one")], { total: 80 })
    })
    open("/memory?q=fact")
    fireEvent.click(await screen.findByRole("button", { name: "Show more" }))
    expect((await screen.findByRole("alert")).textContent).toBe("Could not load more.")
    expect(screen.getByText("1 shown")).toBeTruthy()
    api.list.mockResolvedValue(listed([entry("one"), entry("two")], { total: 2 }))
    fireEvent.click(screen.getByRole("button", { name: "Try again" }))
    // The search marks its words, so a row is counted and not read.
    await waitFor(() => expect(within(screen.getByText(/two/).closest("ul")!).getAllByRole("listitem")).toHaveLength(2))
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("say so under a list, too", async () => {
    api.list.mockImplementation(async (query: URLSearchParams) => {
      if (query.get("cursor")) throw new Error("500")
      return listed([entry("one")], { total: 2, nextCursor: "after-one" })
    })
    open()
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }))
    expect((await screen.findByRole("alert")).textContent).toBe("Could not load more.")
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy()
    expect(screen.getByText("1 of 2 shown")).toBeTruthy()
  })

  it("still arrive when something is written while they are on the way", async () => {
    const next = held<MemoryListWire>()
    api.list.mockImplementation((query: URLSearchParams) =>
      query.get("cursor") ? next.promise : Promise.resolve(listed([entry("one")], { total: 2, nextCursor: "after-one" })))
    open()
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }))
    await screen.findByRole("button", { name: "Loading…" })
    const before = api.list.mock.calls.length
    await act(async () => refreshMemory(client))
    expect(api.list.mock.calls.length).toBe(before)
    await act(async () => next.resolve(listed([entry("two")], { total: 2 })))
    expect(await screen.findByText("fact two")).toBeTruthy()
    // And the list is then read again, for what was written.
    await waitFor(() => expect(api.list.mock.calls.length).toBeGreaterThan(before))
  })
})

describe("a slow add", () => {
  const search = () => screen.getByRole("searchbox", { name: "Search memory" }) as HTMLInputElement
  async function sent(at = "/memory?add=1&store=board%3Asupport") {
    const answer = held<typeof added>()
    api.add.mockReturnValue(answer.promise)
    open(at)
    // With no store in the address, none is offered first: there are two to pick from.
    const support = await screen.findByRole("radio", { name: "Support" })
    if (!at.includes("store=")) fireEvent.click(support)
    fireEvent.change(textBox(), { target: { value: "Slow one" } })
    fireEvent.click(screen.getByRole("button", { name: "Add entry" }))
    await screen.findByRole("button", { name: "Adding…" })
    return answer
  }

  it("keeps the search made while it was on its way, and leaves the focus in it", async () => {
    const answer = await sent()
    search().focus()
    fireEvent.change(search(), { target: { value: "export" } })
    await waitFor(() => expect(address).toBe("?add=1&store=board%3Asupport&q=export"))
    await act(async () => answer.resolve(added))
    await waitFor(() => expect(address).toBe("?store=board%3Asupport&q=export"))
    expect(search().value).toBe("export")
    expect(await screen.findByText("Added to Support.")).toBeTruthy()
    expect(document.activeElement).toBe(search())
  })

  const radio = (name: string) => screen.getByRole("radio", { name }) as HTMLElement
  const reopen = async () => {
    await waitFor(() => expect(screen.queryByRole("button", { name: "Add entry" })).toBeNull())
    fireEvent.click(screen.getByRole("button", { name: "Add" }))
    await screen.findByRole("button", { name: "Add entry" })
  }

  it("keeps a store and a Kind picked while it was on its way", async () => {
    const answer = await sent()
    fireEvent.click(radio("Company"))
    fireEvent.click(radio("Log"))
    await act(async () => answer.resolve(added))
    await reopen()
    expect(textBox().value).toBe("")
    expect((radio("Company") as HTMLInputElement).checked).toBe(true)
    expect(radio("Log").getAttribute("aria-checked")).toBe("true")
  })

  it("keeps a Kind picked meanwhile, without holding on to the store it was sent to", async () => {
    const answer = await sent("/memory?add=1")
    fireEvent.click(radio("Log"))
    await act(async () => answer.resolve(added))
    await reopen()
    expect(radio("Log").getAttribute("aria-checked")).toBe("true")
    expect((radio("Support") as HTMLInputElement).checked).toBe(false)
  })

  it("that fails once the form is closed says so, and again in the form", async () => {
    const answer = await sent()
    fireEvent.click(screen.getByRole("button", { name: "Close" }))
    await act(async () => answer.reject(new ApiError(400, "no")))
    expect((await screen.findByRole("alert")).textContent).toBe("Your entry was not added. Its text is kept in New entry.")
    fireEvent.click(screen.getByRole("button", { name: "Add" }))
    expect((await screen.findByRole("alert")).textContent).toBe("The entry could not be added. Your text is still here; try again.")
    expect(textBox().value).toBe("Slow one")
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("that fails after its words were thrown away says nothing", async () => {
    const answer = await sent()
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    await act(async () => answer.reject(new Error("down")))
    await waitFor(() => expect(client.isMutating()).toBe(0))
    expect(screen.queryByRole("alert")).toBeNull()
  })
})

describe("words that were refused", () => {
  const box = () => screen.findByRole("textbox", { name: "Text" })
  async function sent() {
    const answer = held<typeof added>()
    api.add.mockReturnValue(answer.promise)
    const page = open("/memory?add=1&store=board%3Asupport")
    fireEvent.change(await box(), { target: { value: "Slow one" } })
    fireEvent.click(screen.getByRole("button", { name: "Add entry" }))
    await screen.findByRole("button", { name: "Adding…" })
    return { page, answer }
  }

  it("say nothing over words typed before the old ones were answered", async () => {
    const { answer } = await sent()
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    fireEvent.click(await screen.findByRole("button", { name: "Add" }))
    fireEvent.change(await box(), { target: { value: "The next one" } })
    await act(async () => answer.reject(new Error("down")))
    await waitFor(() => expect(client.isMutating()).toBe(0))
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("say nothing over the next entry when they were thrown away", async () => {
    const { answer } = await sent()
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }))
    await act(async () => answer.reject(new Error("down")))
    fireEvent.click(await screen.findByRole("button", { name: "Add" }))
    fireEvent.change(await box(), { target: { value: "N" } })
    expect(screen.queryByRole("alert")).toBeNull()
    fireEvent.click(screen.getByRole("button", { name: "Close" }))
    expect(screen.queryByRole("alert")).toBeNull()
  })

  it("are said on coming back, if the page was left before the answer", async () => {
    const { page, answer } = await sent()
    page.unmount()
    await act(async () => answer.reject(new ApiError(400, "no")))
    open("/memory")
    expect((await screen.findByRole("alert")).textContent).toBe("Your entry was not added. Its text is kept in New entry.")
  })

  it("are one owner's own, in a browser another signs in to", async () => {
    who.owner = { user: { id: "sam" } }
    const first = open("/memory?add=1")
    fireEvent.change(await box(), { target: { value: "Sam's words" } })
    first.unmount()
    who.owner = { user: { id: "ada" } }
    const second = open("/memory?add=1")
    expect(await box()).toHaveProperty("value", "")
    second.unmount()
    who.owner = { user: { id: "sam" } }
    open("/memory?add=1")
    await waitFor(() => expect(textBox().value).toBe("Sam's words"))
  })
})

describe("the focus, in use elsewhere", () => {
  const twoPages = (next: () => Promise<MemoryListWire>) => api.list.mockImplementation((query: URLSearchParams) =>
    query.get("cursor") ? next() : Promise.resolve(listed([entry("one")], { total: 2, nextCursor: "after-one" })))

  it("is not taken by the last page while someone types an entry", async () => {
    const next = held<MemoryListWire>()
    twoPages(() => next.promise)
    open()
    const more = await screen.findByRole("button", { name: "Load more" })
    more.focus()
    fireEvent.click(more)
    fireEvent.click(await screen.findByRole("button", { name: "Add" }))
    expect(document.activeElement).toBe(textBox())
    await act(async () => next.resolve(listed([entry("two")], { total: 2 })))
    await screen.findByText("fact two")
    expect(document.activeElement).toBe(textBox())
  })

  it("is not given to a row by a last page asked for without it", async () => {
    const next = held<MemoryListWire>()
    twoPages(() => next.promise)
    open()
    // A press that leaves the focus where it was, as one from the script or some touch screens does.
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }))
    await act(async () => next.resolve(listed([entry("two")], { total: 2 })))
    await screen.findByText("fact two")
    expect(document.activeElement).toBe(document.body)
  })

  it("is still on the way to the new rows after the window was switched away from", async () => {
    const next = held<MemoryListWire>()
    twoPages(() => next.promise)
    open()
    const more = await screen.findByRole("button", { name: "Load more" })
    more.focus()
    fireEvent.click(more)
    // A window that loses the focus blurs what holds it and leaves it the active element.
    fireEvent.blur(more)
    expect(document.activeElement).toBe(more)
    await act(async () => next.resolve(listed([entry("two")], { total: 2 })))
    await waitFor(() => expect(document.activeElement).toBe(rowOf("fact two")))
  })

  it("is not moved in a list that was whole by a page that failed in another", async () => {
    api.list.mockImplementation(async (query: URLSearchParams) => {
      if (query.get("cursor")) throw new Error("500")
      return query.get("kind") ? listed([entry("a"), entry("b")]) : listed([entry("one")], { total: 2, nextCursor: "after-one" })
    })
    // Read already, so its rows are there at once when it is come back to.
    open("/memory?kind=log")
    await screen.findByText("fact b")
    await act(async () => { await go("/memory") })
    const more = await screen.findByRole("button", { name: "Load more" })
    more.focus()
    fireEvent.click(more)
    await screen.findByRole("button", { name: "Try again" })
    await act(async () => { await go("/memory?kind=log") })
    await screen.findByText("fact b")
    expect(document.activeElement).not.toBe(rowOf("fact b"))
  })

  it("is not taken by a form whose stores came late", async () => {
    const stores = held<MemoryStoreWire[]>()
    api.stores.mockReturnValue(stores.promise)
    open("/memory?add=1")
    await screen.findByText("Loading stores…")
    const search = screen.getByRole("searchbox", { name: "Search memory" })
    search.focus()
    await act(async () => stores.resolve([store("company", "Company")]))
    await screen.findByRole("textbox", { name: "Text" })
    expect(document.activeElement).toBe(search)
  })
})

describe("trying again", () => {
  it("keeps the button and its focus while the stores still cannot be read, and the panel's Escape after", async () => {
    api.stores.mockRejectedValueOnce(new Error("down")).mockRejectedValueOnce(new Error("down"))
    open("/memory?add=1")
    const again = await screen.findByRole("button", { name: "Try again" })
    const second = held<MemoryStoreWire[]>()
    const third = held<MemoryStoreWire[]>()
    api.stores.mockReturnValueOnce(second.promise).mockRejectedValueOnce(new Error("down")).mockReturnValueOnce(third.promise)
    again.focus()
    fireEvent.click(again)
    expect(await screen.findByRole("button", { name: "Trying again…" })).toBe(again)
    fireEvent.click(again)
    expect(api.stores).toHaveBeenCalledTimes(3)
    await act(async () => second.reject(new Error("down")))
    await screen.findByRole("button", { name: "Try again" })
    expect(document.activeElement).toBe(again)
    fireEvent.click(again)
    // Nothing in the form to take the focus this time: the panel does.
    await act(async () => third.resolve([store("board:events", "Events", { closed: true })]))
    await screen.findByText("There is no store you can add to.")
    expect(document.activeElement).toBe(screen.getByRole("complementary", { name: "New entry" }))
    fireEvent.keyDown(document.activeElement!, { key: "Escape" })
    await waitFor(() => expect(address).toBe(""))
  })

  it("keeps the list's button and its focus until the list answers", async () => {
    api.list.mockRejectedValueOnce(new Error("down")).mockRejectedValueOnce(new Error("down"))
    open()
    const again = await screen.findByRole("button", { name: "Try again" })
    const second = held<MemoryListWire>()
    api.list.mockReturnValueOnce(second.promise)
    again.focus()
    fireEvent.click(again)
    expect(await screen.findByRole("button", { name: "Trying again…" })).toBe(again)
    await act(async () => second.resolve(listed([entry("one")])))
    const row = await screen.findByText("fact one")
    expect(document.activeElement!.contains(row)).toBe(true)
    expect(document.activeElement).not.toBe(document.body)
  })
})

describe("reading again", () => {
  const paged = (first: () => Promise<MemoryListWire>, next: () => Promise<MemoryListWire>) =>
    api.list.mockImplementation((query: URLSearchParams) => (query.get("cursor") ? next() : first()))
  const firstPage = (...ids: string[]) => Promise.resolve(listed(ids.map((id) => entry(id)), { total: 3, nextCursor: "after" }))

  it("is not lost to a next page asked for meanwhile", async () => {
    paged(() => firstPage("one"), async () => listed([entry("two")]))
    open()
    await screen.findByText("fact one")
    const slow = held<MemoryListWire>()
    paged(() => slow.promise, async () => listed([entry("two")]))
    await act(async () => refreshMemory(client))
    paged(() => firstPage("new", "one"), async () => listed([entry("two")]))
    fireEvent.click(screen.getByRole("button", { name: "Load more" }))
    expect(await screen.findByText("fact two")).toBeTruthy()
    expect(await screen.findByText("fact new")).toBeTruthy()
  })

  it("happens once after a next page, however much was written meanwhile", async () => {
    const next = held<MemoryListWire>()
    paged(() => firstPage("one"), () => next.promise)
    open()
    fireEvent.click(await screen.findByRole("button", { name: "Load more" }))
    await screen.findByRole("button", { name: "Loading…" })
    const before = api.list.mock.calls.length
    for (let write = 0; write < 6; write++) await act(async () => refreshMemory(client))
    paged(() => firstPage("one"), async () => listed([entry("two")]))
    await act(async () => next.resolve(listed([entry("two")])))
    await waitFor(() => expect(client.isFetching()).toBe(0))
    // The two pages, read again.
    expect(api.list.mock.calls.length - before).toBe(2)
  })

  it("follows a first answer that something was written under", async () => {
    const first = held<MemoryListWire>()
    api.list.mockReturnValueOnce(first.promise).mockResolvedValue(listed([entry("one"), entry("new")]))
    open()
    await act(async () => refreshMemory(client))
    await act(async () => first.resolve(listed([entry("one")])))
    expect(await screen.findByText("fact new")).toBeTruthy()
  })

  it("still reaches the found rows after a longer answer failed", async () => {
    api.list.mockImplementation(async (query: URLSearchParams) => {
      if (query.get("limit") === "100") throw new Error("500")
      return listed([entry("one")], { total: 80 })
    })
    open("/memory?q=fact")
    fireEvent.click(await screen.findByRole("button", { name: "Show more" }))
    await screen.findByRole("alert")
    api.list.mockImplementation(async () => listed([entry("one"), entry("new")], { total: 80 }))
    await act(async () => refreshMemory(client))
    expect(await screen.findByText("2 shown")).toBeTruthy()
    expect(screen.getByRole("alert").textContent).toBe("Could not load more.")
  })

  it("keeps the button through the last step a search can take", async () => {
    const rows = (limit: number) => listed(Array.from({ length: limit }, (_, at) => entry(`e${at}`)), { total: 200 })
    const last = held<MemoryListWire>()
    api.list.mockImplementation((query: URLSearchParams) => (query.get("limit") === "200" ? last.promise : Promise.resolve(rows(Number(query.get("limit"))))))
    const view = open("/memory?q=fact")
    for (const shown of [50, 100]) {
      await screen.findByText(`${shown} shown`)
      fireEvent.click(screen.getByText("Show more"))
    }
    await screen.findByText("150 shown")
    const more = screen.getByText("Show more").closest("button")!
    more.focus()
    fireEvent.click(more)
    expect((await screen.findByText("Loading…")).closest("button")).toBe(more)
    await act(async () => last.resolve(rows(200)))
    await waitFor(() => expect(document.activeElement).toBe(view.container.querySelectorAll(".mem-row__main")[150]))
  })
})

describe("the address", () => {
  it("keeps a store picked and a search asked for before either shows", async () => {
    let hook!: ReturnType<typeof useMemoryAddress>
    function Probe() {
      hook = useMemoryAddress(false)
      return null
    }
    render(<MemoryRouter initialEntries={["/memory"]}><Probe /><Address /></MemoryRouter>)
    await act(async () => { hook.patchFilters({ store: "board:support" }); hook.patchFilters({ q: "export" }) })
    expect(address).toBe("?store=board%3Asupport&q=export")
  })
})

describe("a pushed view in the page's tab", () => {
  it("is told apart from the list, so a phone can give it the bottom bar's place", () => {
    expect(appViewPushed("app:memory", { search: "?add=1" })).toBe(true)
    expect(appViewPushed("app:memory", { search: "?q=a" })).toBe(false)
    expect(appViewPushed("app:memory", undefined)).toBe(false)
    expect(appViewPushed("app:cron", { search: "?add=1" })).toBe(false)
  })
})
