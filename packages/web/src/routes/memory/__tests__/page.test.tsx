import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter, useLocation } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"
import type { MemoryEntryWire, MemoryListWire, MemoryStoreWire } from "@/lib/memory-api"

const api = vi.hoisted(() => ({ list: vi.fn(), stores: vi.fn(), add: vi.fn(), status: vi.fn() }))
vi.mock("@/lib/memory-api", () => ({ memoryApi: api }))
const who = vi.hoisted(() => ({ member: null as null | { user: { id: string } } }))
vi.mock("@/hooks/use-principal", () => ({ useMember: () => who.member }))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
vi.mock("@/hooks/use-projects", () => ({ useProjectList: () => [] }))

import { appViewPushed } from "@/components/shell/tabs/app-tabs"
import MemoryPage from "../page"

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
function Address() {
  address = useLocation().search
  return null
}

function open(at = "/memory") {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[at]}><MemoryPage /><Address /></MemoryRouter>
    </QueryClientProvider>,
  )
}

const asked = () => api.list.mock.calls.map(([query]) => Object.fromEntries(query as URLSearchParams))
const textBox = () => screen.getByRole("textbox", { name: "Text" }) as HTMLTextAreaElement

beforeEach(() => {
  who.member = null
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
    fireEvent.click(screen.getByRole("button", { name: "Load more" }))
    await screen.findByText("fact two")
    expect(asked()[1]!.cursor).toBe("after-one")
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText("fact two").closest("li")))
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

describe("a pushed view in the page's tab", () => {
  it("is told apart from the list, so a phone can give it the bottom bar's place", () => {
    expect(appViewPushed("app:memory", { search: "?add=1" })).toBe(true)
    expect(appViewPushed("app:memory", { search: "?q=a" })).toBe(false)
    expect(appViewPushed("app:memory", undefined)).toBe(false)
    expect(appViewPushed("app:cron", { search: "?add=1" })).toBe(false)
  })
})
