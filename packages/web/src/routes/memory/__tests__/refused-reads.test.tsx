import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { focusManager, onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { ApiError } from "@/lib/api"

const api = vi.hoisted(() => ({ list: vi.fn(), stores: vi.fn(), entry: vi.fn(), activity: vi.fn(), status: vi.fn() }))
vi.mock("@/lib/memory-api", () => ({ memoryApi: api, MemoryApiError: class extends Error {} }))
vi.mock("@/hooks/use-principal", () => ({ useMember: () => null, usePrincipal: () => null }))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
vi.mock("@/hooks/use-projects", () => ({ useProjectList: () => [] }))
vi.mock("@/routes/todos/board/phone-board", async (original) => ({ ...(await original<object>()), useIsBoardMobile: () => false }))

import { refreshMemory } from "@/lib/memory-refresh"
import MemoryPage from "../page"

let client: QueryClient

function open(at: string) {
  // As the app reads (lib/query-client.ts): again on a return to the window and on a reconnect, and once after a failure.
  client = new QueryClient({
    defaultOptions: { queries: { staleTime: 5 * 60_000, refetchOnWindowFocus: true, refetchOnReconnect: true, refetchOnMount: false, retry: 1, retryDelay: 0 } },
  })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[at]}><MemoryPage /></MemoryRouter>
    </QueryClientProvider>,
  )
}

const settled = () => waitFor(() => expect(client.isFetching()).toBe(0))
const written = async () => { await act(async () => refreshMemory(client)); await settled() }

/** Everything that reads again with nobody asking: a write elsewhere, the window coming back, the network coming back. */
async function byItself() {
  await written()
  await act(async () => { focusManager.setFocused(false); focusManager.setFocused(true) })
  await settled()
  await act(async () => { onlineManager.setOnline(false); onlineManager.setOnline(true) })
  await settled()
}

const gone = () => new ApiError(404, "No such entry.", "not_found")
const closed = () => new ApiError(403, "That store is not available to you.", "store_not_available")

beforeEach(() => {
  vi.clearAllMocks()
  api.list.mockResolvedValue({ entries: [], nextCursor: null, total: 0, degraded: false })
  api.activity.mockResolvedValue({ activity: [], nextCursor: null })
  api.stores.mockResolvedValue([])
  api.status.mockResolvedValue({ enabled: true, backend: { type: "mem0", state: "ok", error: null }, pendingJobs: 0, oldestPendingAt: null })
})
afterEach(() => { focusManager.setFocused(undefined); onlineManager.setOnline(true) })

interface Read {
  name: string
  at: string
  read: () => ReturnType<typeof vi.fn>
  refusal: () => ApiError
  /** Something a person does that asks again. */
  again: (() => Promise<void>) | null
}

const click = async (name: string | RegExp) => { fireEvent.click(await screen.findByRole("button", { name })) }

const READS: Read[] = [
  {
    name: "an entry", at: "/memory?entry=one", read: () => api.entry, refusal: gone,
    // Opening it again takes a row to press: see below.
    again: null,
  },
  { name: "the list", at: "/memory?store=board%3Agone", read: () => api.list, refusal: closed, again: () => click("Show all stores") },
  { name: "a search", at: "/memory?q=export&store=board%3Agone", read: () => api.list, refusal: closed, again: () => click("Show all stores") },
  { name: "Activity", at: "/memory?tab=activity&store=board%3Agone", read: () => api.activity, refusal: closed, again: () => click("Show all stores") },
]

describe.each(READS)("$name that was refused", ({ at, read, refusal, again }) => {
  it("is not asked for again by anything but the person", async () => {
    read().mockRejectedValue(refusal())
    open(at)
    await waitFor(() => expect(read()).toHaveBeenCalled())
    await settled()
    expect(read()).toHaveBeenCalledTimes(1)
    await byItself()
    await byItself()
    expect(read()).toHaveBeenCalledTimes(1)
    if (!again) return
    await again()
    await waitFor(() => expect(read()).toHaveBeenCalledTimes(2))
  })

  it("is not asked for again when something was written while its first answer was on its way", async () => {
    let refuse!: (error: unknown) => void
    read().mockReturnValue(new Promise((_yes, no) => { refuse = no }))
    open(at)
    await waitFor(() => expect(read()).toHaveBeenCalled())
    await act(async () => refreshMemory(client))
    await act(async () => refuse(refusal()))
    await settled()
    expect(read()).toHaveBeenCalledTimes(1)
  })

  it("is asked for once more when who may read a store has changed", async () => {
    read().mockRejectedValue(refusal())
    open(at)
    await waitFor(() => expect(read()).toHaveBeenCalled())
    await settled()
    await act(async () => refreshMemory(client, true))
    await settled()
    expect(read()).toHaveBeenCalledTimes(2)
    await byItself()
    expect(read()).toHaveBeenCalledTimes(2)
  })

  it("is asked for once more when that changed while its first answer was on its way", async () => {
    let refuse!: (error: unknown) => void
    read().mockReturnValueOnce(new Promise((_yes, no) => { refuse = no })).mockRejectedValue(refusal())
    open(at)
    await waitFor(() => expect(read()).toHaveBeenCalled())
    await act(async () => refreshMemory(client, true))
    await act(async () => refreshMemory(client))
    await act(async () => refuse(refusal()))
    await settled()
    expect(read()).toHaveBeenCalledTimes(2)
  })

  it("is still asked for again after any other failure", async () => {
    read().mockRejectedValue(new Error("down"))
    open(at)
    await waitFor(() => expect(read()).toHaveBeenCalledTimes(2))
    await settled()
    await written()
    expect(read().mock.calls.length).toBe(4)
  })
})

const listed = {
  id: "one", store: "company", storeName: "Company", private: false, text: "fact one", kind: "fact", writer: { kind: "employee", id: "ada", name: "Ada" },
  sessionId: null, sessionTitle: null, todoId: null, project: null, deposited: false, createdAt: "2026-01-05T10:00:00.000Z",
  updatedAt: "2026-01-05T10:00:00.000Z", version: 1, strength: 0.9, recallCount: 0, lastUsedAt: null, pinned: false, archivedAt: null,
  archivedReason: null, movedFrom: null, indexed: true,
}

describe("an entry deleted while it is open", () => {
  it("is asked for once however much is written after, and again when opened again", async () => {
    api.list.mockResolvedValue({ entries: [listed], nextCursor: null, total: 1, degraded: false })
    api.entry.mockResolvedValue({ entry: listed, history: [], can: { edit: false, move: [], archive: false, restore: false, pin: false, delete: false } })
    open("/memory?entry=one")
    await screen.findByRole("complementary")
    await waitFor(() => expect(api.entry).toHaveBeenCalledTimes(1))
    await settled()
    api.entry.mockRejectedValue(gone())
    for (let write = 0; write < 10; write += 1) await written()
    expect(api.entry).toHaveBeenCalledTimes(2)
    fireEvent.click(within(screen.getByRole("complementary")).getByRole("button", { name: "Close details" }))
    fireEvent.click(await screen.findByRole("button", { name: /fact one/ }))
    await waitFor(() => expect(api.entry).toHaveBeenCalledTimes(3))
  })
})

describe("an entry written under while it is opened again after a refusal", () => {
  it("is read once more when that answer is in", async () => {
    const detail = (text: string) => ({ entry: { ...listed, text }, history: [], can: { edit: false, move: [], archive: false, restore: false, pin: false, delete: false } })
    api.list.mockResolvedValue({ entries: [listed], nextCursor: null, total: 1, degraded: false })
    api.entry.mockResolvedValue(detail("old words"))
    open("/memory?entry=one")
    const panel = () => screen.getByRole("complementary")
    await screen.findByText("old words")
    api.entry.mockRejectedValue(gone())
    await written()
    expect(api.entry).toHaveBeenCalledTimes(2)
    fireEvent.click(within(panel()).getByRole("button", { name: "Close details" }))
    let answer!: (value: unknown) => void
    api.entry.mockReturnValueOnce(new Promise((yes) => { answer = yes })).mockResolvedValue(detail("new words"))
    fireEvent.click(await screen.findByRole("button", { name: /fact one/ }))
    await waitFor(() => expect(api.entry).toHaveBeenCalledTimes(3))
    await act(async () => refreshMemory(client))
    expect(api.entry).toHaveBeenCalledTimes(3)
    await act(async () => answer(detail("old words")))
    await settled()
    expect(api.entry).toHaveBeenCalledTimes(4)
    expect(await within(panel()).findByText("new words")).toBeTruthy()
  })
})

describe("memory turned off and on again", () => {
  // Every route answers 404 while it is off, with no code: nothing that is recorded.
  const off = () => new ApiError(404, "Not found")

  it("is still polled for the search server's state after a poll that found it off", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      api.status.mockResolvedValue({ enabled: true, backend: { type: "mem0", state: "down", error: null }, pendingJobs: 0, oldestPendingAt: null })
      open("/memory")
      await screen.findByText(/The search server is not answering/)
      api.status.mockRejectedValue(off())
      await act(() => vi.advanceTimersByTimeAsync(31_000))
      const asked = api.status.mock.calls.length
      await act(() => vi.advanceTimersByTimeAsync(31_000))
      expect(api.status.mock.calls.length).toBeGreaterThan(asked)
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([["the status", () => api.status], ["the stores", () => api.stores], ["the list", () => api.list]])("has %s read again", async (_name, read) => {
    read().mockRejectedValue(off())
    open("/memory")
    await waitFor(() => expect(read()).toHaveBeenCalledTimes(2))
    await settled()
    await written()
    expect(read().mock.calls.length).toBeGreaterThan(2)
  })
})
