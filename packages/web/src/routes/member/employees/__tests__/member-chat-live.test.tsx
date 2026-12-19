import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { act, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { GatewayEvent } from "@hundredfold/gateway-events"
import { chat, listOf, standingOf } from "./fixtures"
import { forgetSocket, hear, reconnect } from "./fake-gateway"
import { ended, joinRead, NO_WORDS, shownText, superseded, withDelta, withoutReadWords } from "../member-chat-live"

vi.mock("@/hooks/use-gateway", () => import("./fake-gateway"))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
vi.mock("@/components/markdown-view", () => ({ MarkdownView: ({ content }: { content: string }) => <span>{content}</span> }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "light" }) }))
const api = vi.hoisted(() => ({ openMemberChat: vi.fn(), listMemberChats: vi.fn(), listMemberEmployees: vi.fn() }))
vi.mock("@/lib/accounts-api", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/accounts-api")>()
  return { ...actual, accountsApi: { ...actual.accountsApi, ...api } }
})

import { AccountsError } from "@/lib/accounts-api"
import MemberChatPage from "../member-chat-page"
import MemberEmployees from "../member-employees"

const stored = (id: string, role: "user" | "assistant", content: string) => ({ id, role, content, timestamp: 1 })
const delta = (payload: { type?: "text" | "text_snapshot" | "error"; content: string; streamBlock?: number; offset?: number; id?: string }): GatewayEvent =>
  ({ event: "chat:delta", payload: { id: "c1", type: "text", ...payload } })
const changed = (over: Record<string, unknown> = {}): GatewayEvent =>
  ({ event: "chat:changed", payload: { id: "c1", action: "updated", title: "Plan the week", status: "running", lastActivity: "2026-12-10T10:05:00.000Z", archived: false, stopped: null, closed: false, ...over } } as GatewayEvent)
const send = (frame: GatewayEvent) => act(() => { hear(frame) })

function renderAt(path: string) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/employees" element={<MemberEmployees />} />
          <Route path="/employees/:chatId" element={<MemberChatPage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}
const running = () => ({ chat: chat({ id: "c1", status: "running" }), messages: [stored("m1", "user", "What is on this week?")], hasOlder: false })

beforeEach(() => {
  forgetSocket()
  api.openMemberChat.mockReset().mockResolvedValue(running())
  api.listMemberChats.mockReset().mockResolvedValue(listOf({ chats: [chat({ id: "c1", status: "running" })] }))
  api.listMemberEmployees.mockReset().mockResolvedValue(standingOf())
})

describe("the words of a running turn, as they are written", () => {
  it("joins deltas by block and offset, shows a snapshot whole, and never asks the gateway for one", async () => {
    renderAt("/employees/c1")
    await screen.findByTestId("chat-title")
    await send(delta({ content: "Two ", streamBlock: 1, offset: 0 }))
    await send(delta({ content: "meetings", streamBlock: 1, offset: 4 }))
    // A repeat of what is already shown adds nothing.
    await send(delta({ content: "meetings", streamBlock: 1, offset: 4 }))
    expect((await screen.findByTestId("live-words")).textContent).toBe("Two meetings")
    await send(delta({ type: "text_snapshot", content: "Two meetings today", streamBlock: 1, offset: 0 }))
    expect(screen.getByTestId("live-words").textContent).toBe("Two meetings today")
    for (let i = 0; i < 50; i += 1) await send(delta({ content: ".", streamBlock: 2, offset: i }))
    expect(screen.getAllByTestId("live-words")).toHaveLength(2)
    expect(api.openMemberChat).toHaveBeenCalledTimes(1)
    expect(api.listMemberChats).not.toHaveBeenCalled()
  })

  it("says an error as it is, and ignores another chat's words", async () => {
    renderAt("/employees/c1")
    await screen.findByTestId("chat-title")
    await send(delta({ id: "other", content: "not mine" }))
    expect(screen.queryByTestId("live-words")).toBeNull()
    await send(delta({ type: "error", content: "could not run" }))
    expect((await screen.findByTestId("live-error")).textContent).toBe("could not run")
  })

  it("is replaced by the stored message when the turn ends, with no double and nothing in between", async () => {
    renderAt("/employees/c1")
    await screen.findByTestId("chat-title")
    await send(delta({ content: "Two meetings.", streamBlock: 1, offset: 0 }))
    expect(screen.getByTestId("live-words")).toBeTruthy()
    let release!: () => void
    api.openMemberChat.mockImplementationOnce(() => new Promise((resolve) => {
      release = () => resolve({ chat: chat({ id: "c1" }), messages: [stored("m1", "user", "What is on this week?"), stored("m2", "assistant", "Two meetings.")], hasOlder: false })
    }))
    await send(changed({ action: "completed", status: "idle" }))
    // The turn is over, but the stored words are not here yet: the live ones stay until they are.
    expect(screen.queryByTestId("chat-live")).toBeTruthy()
    expect(screen.queryByText("Two meetings.")).toBeTruthy()
    await waitFor(() => expect(api.openMemberChat).toHaveBeenCalledTimes(2))
    await act(async () => { release() })
    await waitFor(() => expect(screen.queryByTestId("chat-live")).toBeNull())
    expect(screen.getAllByText("Two meetings.")).toHaveLength(1)
    expect(screen.getByTestId("message-m2")).toBeTruthy()
  })

  it("shows a chat that finished while the socket was down as finished once it is back, and reads nothing before", async () => {
    renderAt("/employees/c1")
    await screen.findByTestId("chat-title")
    await send(delta({ content: "Partly", streamBlock: 1, offset: 0 }))
    expect(screen.getByRole("button", { name: /Stop/ })).toBeTruthy()
    // The socket goes, the turn ends meanwhile, and no frame says so.
    api.openMemberChat.mockResolvedValue({ chat: chat({ id: "c1" }), messages: [stored("m1", "user", "What is on this week?"), stored("m2", "assistant", "Partly done.")], hasOlder: false })
    await new Promise((resolve) => setTimeout(resolve, 3500))
    expect(api.openMemberChat).toHaveBeenCalledTimes(1)
    await act(async () => { reconnect() })
    await waitFor(() => expect(screen.queryByRole("button", { name: /Stop/ })).toBeNull())
    expect(screen.getByRole("button", { name: /Archive/ })).toBeTruthy()
    expect(screen.queryByTestId("chat-live")).toBeNull()
    expect(screen.getByText("Partly done.")).toBeTruthy()
  }, 15000)

  it("does not bring a finished turn's words back when the next turn runs and its first frame was missed", async () => {
    renderAt("/employees/c1")
    await screen.findByTestId("chat-title")
    await send(delta({ content: "Old words", streamBlock: 1, offset: 0 }))
    api.openMemberChat.mockResolvedValue({ chat: chat({ id: "c1" }), messages: [stored("m1", "user", "Hi"), stored("m2", "assistant", "Old words and more")], hasOlder: false })
    await act(async () => { reconnect() })
    await waitFor(() => expect(screen.queryByTestId("chat-live")).toBeNull())
    // The next turn runs, and the frame that said it began was never heard.
    await send(delta({ content: "New words", streamBlock: 3, offset: 0 }))
    api.openMemberChat.mockResolvedValue({ chat: chat({ id: "c1", status: "running" }), messages: [stored("m1", "user", "Hi"), stored("m2", "assistant", "Old words and more")], hasOlder: false })
    await send(changed({ action: "queued" }))
    await waitFor(() => expect(api.openMemberChat).toHaveBeenCalledTimes(3))
    expect((await screen.findAllByTestId("live-words")).map((one) => one.textContent)).toEqual(["New words"])
  })

  const earlier = () => ({ chat: chat({ id: "c1", status: "running" }), messages: [stored("m0", "user", "a"), stored("m1", "assistant", "Done."), stored("m2", "user", "b")], hasOlder: false })
  const live = () => screen.queryAllByTestId("live-words").map((one) => one.textContent)

  it("shows a reply that begins with, or is, an earlier reply, all the while it is written", async () => {
    api.openMemberChat.mockResolvedValue(earlier())
    renderAt("/employees/c1")
    await screen.findByTestId("chat-title")
    await send(delta({ content: "Done", streamBlock: 4, offset: 0 }))
    await send(delta({ content: ".", streamBlock: 4, offset: 4 }))
    expect(live()).toEqual(["Done."])
    await send(delta({ content: " I moved the design review to Tuesday.", streamBlock: 4, offset: 5 }))
    expect(live()).toEqual(["Done. I moved the design review to Tuesday."])
  })

  it("keeps the words while a read sent before the turn ended arrives, and when the next turn starts at once", async () => {
    renderAt("/employees/c1")
    await screen.findByTestId("chat-title")
    await send(delta({ content: "Two meetings.", streamBlock: 1, offset: 0 }))
    // A read mid-turn, sent after the last word: it holds no row of the running turn.
    await send(changed({ action: "queued" }))
    await waitFor(() => expect(api.openMemberChat).toHaveBeenCalledTimes(2))
    expect(live()).toEqual(["Two meetings."])
    let release!: (read: unknown) => void
    api.openMemberChat.mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    await send(changed({ action: "completed", status: "idle" }))
    // The queued message's turn begins at once: the answer stays, as does the status the frames patched in.
    await send(changed({ action: "started", status: "running" }))
    expect(live()).toEqual(["Two meetings."])
    await waitFor(() => expect(api.openMemberChat).toHaveBeenCalledTimes(3))
    await act(async () => { release({ chat: chat({ id: "c1", status: "running" }), messages: [stored("m1", "user", "q"), stored("m2", "assistant", "Two meetings.")], hasOlder: false }) })
    await waitFor(() => expect(live()).toEqual([]))
    expect(screen.getAllByText("Two meetings.")).toHaveLength(1)
  })

  it("keeps the words when the read after the end fails, until a read that holds them arrives", async () => {
    renderAt("/employees/c1")
    await screen.findByTestId("chat-title")
    await send(delta({ content: "Two meetings.", streamBlock: 1, offset: 0 }))
    api.openMemberChat.mockRejectedValueOnce(new Error("net"))
    await send(changed({ action: "completed", status: "idle" }))
    await waitFor(() => expect(api.openMemberChat).toHaveBeenCalledTimes(2))
    await act(async () => {})
    expect(live()).toEqual(["Two meetings."])
  })

  it("makes no read of the open chat for an updated frame", async () => {
    renderAt("/employees/c1")
    await screen.findByTestId("chat-title")
    for (let i = 0; i < 5; i += 1) await send(changed({ action: "updated" }))
    await new Promise((resolve) => setTimeout(resolve, 900))
    expect(api.openMemberChat).toHaveBeenCalledTimes(1)
  })

  it("says a deleted chat is gone", async () => {
    renderAt("/employees/c1")
    await screen.findByTestId("chat-title")
    api.openMemberChat.mockRejectedValue(new AccountsError(404, "Not found"))
    await send({ event: "chat:changed", payload: { id: "c1", action: "deleted" } })
    expect((await screen.findByTestId("chat-missing")).textContent).toBe("There is no such chat.")
    expect(screen.queryByTestId("chat-title")).toBeNull()
  })
})

describe("a chat opened while its turn runs", () => {
  const midTurn = (liveStream: { block: number; text: string; before?: string[] }, extra: Record<string, unknown> = {}) =>
    ({ chat: chat({ id: "c1", status: "running" }), messages: [stored("m1", "user", "What is on this week?")], hasOlder: false, liveStream, ...extra })
  const live = () => screen.queryAllByTestId("live-words").map((one) => one.textContent)

  it("shows the words so far from the read, then goes on with the frames of the same block by offset", async () => {
    api.openMemberChat.mockResolvedValue(midTurn({ block: 7, text: "Two meetings", before: ["Checking the week. "] }))
    renderAt("/employees/c1")
    await screen.findByTestId("chat-title")
    await waitFor(() => expect(live()).toEqual(["Checking the week. ", "Two meetings"]))
    // What the read already holds is not added again, and what follows it is.
    await send(delta({ content: "meetings", streamBlock: 7, offset: 4 }))
    expect(live()).toEqual(["Checking the week. ", "Two meetings"])
    await send(delta({ content: " today", streamBlock: 7, offset: 12 }))
    expect(live()).toEqual(["Checking the week. ", "Two meetings today"])
    expect(api.openMemberChat).toHaveBeenCalledTimes(1)
  })

  it("supplies the head of a block whose first frames were not heard, in place of its tail marked as such", async () => {
    let release!: (read: unknown) => void
    api.openMemberChat.mockReset().mockResolvedValueOnce(running()).mockImplementationOnce(() => new Promise((resolve) => { release = resolve }))
    renderAt("/employees/c1")
    await screen.findByTestId("chat-title")
    await send(delta({ content: "ings today", streamBlock: 7, offset: 8 }))
    expect(live()).toEqual(["… ings today"])
    await send(changed({ action: "queued" }))
    await waitFor(() => expect(api.openMemberChat).toHaveBeenCalledTimes(2))
    // Frames heard while the read was on its way are in it or after it.
    await send(delta({ content: "!", streamBlock: 7, offset: 18 }))
    await act(async () => { release(midTurn({ block: 7, text: "Two meetings today" })) })
    await waitFor(() => expect(live()).toEqual(["Two meetings today!"]))
  })

  it("does not put the turn's earlier blocks beside ones whose frames were heard", async () => {
    renderAt("/employees/c1")
    await screen.findByTestId("chat-title")
    await send(delta({ content: "Checking the week. ", streamBlock: 5, offset: 0 }))
    await send(delta({ content: "Two", streamBlock: 7, offset: 0 }))
    api.openMemberChat.mockResolvedValue(midTurn({ block: 7, text: "Two meetings", before: ["Checking the week. "] }))
    await send(changed({ action: "queued" }))
    await waitFor(() => expect(live()).toEqual(["Checking the week. ", "Two meetings"]))
  })

  it("keeps one copy of the words when the socket comes back and a read of the same turn is made", async () => {
    renderAt("/employees/c1")
    await screen.findByTestId("chat-title")
    await send(delta({ content: "Two", streamBlock: 7, offset: 0 }))
    api.openMemberChat.mockResolvedValue(midTurn({ block: 7, text: "Two meetings" }))
    await act(async () => { reconnect() })
    await waitFor(() => expect(live()).toEqual(["Two meetings"]))
    await send(delta({ content: " today", streamBlock: 7, offset: 12 }))
    expect(live()).toEqual(["Two meetings today"])
  })

  it("lets go of the words a read put there once a read finds the turn over, which holds them stored", async () => {
    api.openMemberChat.mockResolvedValue(midTurn({ block: 7, text: "Two meetings" }))
    renderAt("/employees/c1")
    await screen.findByTestId("chat-title")
    await waitFor(() => expect(live()).toEqual(["Two meetings"]))
    // The frame that said the turn ended was missed: the next read says so.
    api.openMemberChat.mockResolvedValue({ chat: chat({ id: "c1" }), messages: [stored("m1", "user", "q"), stored("m2", "assistant", "Two meetings.")], hasOlder: false })
    await send(changed({ action: "queued" }))
    await waitFor(() => expect(screen.queryByTestId("chat-live")).toBeNull())
    expect(screen.getAllByText("Two meetings.")).toHaveLength(1)
  })

  it("gives each shown block its own place when the words of a block heard before a reconnect go on being written", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => {})
    renderAt("/employees/c1")
    await screen.findByTestId("chat-title")
    await send(delta({ content: "ab", streamBlock: 5, offset: 0 }))
    api.openMemberChat.mockImplementation(() => new Promise(() => {}))
    await act(async () => { reconnect() })
    await send(delta({ content: "cd", streamBlock: 5, offset: 2 }))
    expect(live()).toEqual(["ab", "… cd"])
    expect(errors.mock.calls.flat().join(" ")).not.toMatch(/same key/)
    errors.mockRestore()
  })

  it("does not take in the words of a read that was sent before the view was listening: one kept from an earlier visit", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const visit = () => render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={["/employees/c1"]}><Routes><Route path="/employees/:chatId" element={<MemberChatPage />} /></Routes></MemoryRouter>
      </QueryClientProvider>,
    )
    api.openMemberChat.mockResolvedValue(midTurn({ block: 7, text: "From the last visit" }))
    const first = visit()
    await waitFor(() => expect(live()).toEqual(["From the last visit"]))
    first.unmount()
    // The turn ended while the page was closed; the read of the new visit is slow, and the one kept from before is shown meanwhile.
    api.openMemberChat.mockImplementation(() => new Promise(() => {}))
    await new Promise((resolve) => setTimeout(resolve, 20))
    visit()
    await screen.findByTestId("chat-title")
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)) })
    expect(live()).toEqual([])
  })

  it("does not take in the words of a read of another chat", async () => {
    api.openMemberChat.mockResolvedValue(midTurn({ block: 7, text: "Not this" }, { chat: chat({ id: "other", status: "running" }) }))
    renderAt("/employees/c1")
    await screen.findByTestId("chat-title")
    await act(async () => {})
    expect(live()).toEqual([])
  })
})

describe("the words of a running turn, joined to a read", () => {
  const head = { block: 7, text: "Two meetings", before: ["Early. "] }

  it("adds the live block and the earlier ones once, earlier first, and never again", () => {
    const first = joinRead(NO_WORDS, head, 100)
    expect(first.blocks.map((one) => one.text)).toEqual(["Early. ", "Two meetings"])
    expect(first.blocks[0]!.block).toBeGreaterThan(6)
    expect(first.blocks[0]!.block).toBeLessThan(7)
    expect(joinRead(first, head, 100).blocks.map((one) => one.text)).toEqual(["Early. ", "Two meetings"])
  })

  it("leaves a block of a turn that is over as it is", () => {
    const words = ended(withDelta(NO_WORDS, { id: "c1", type: "text", content: "Two", streamBlock: 7, offset: 0 }), 50)
    expect(joinRead(words, head, 40)).toBe(words)
  })

  it("does not join a read that stops short of the head the view is missing", () => {
    const words = withDelta(NO_WORDS, { id: "c1", type: "text", content: "x", streamBlock: 7, offset: 30 })
    expect(joinRead(words, head, 1).blocks.map((one) => one.text)).toEqual(["Early. ", "x"])
  })

  it("lets go only of the words a read before this one put there", () => {
    const words = withDelta(joinRead(NO_WORDS, head, 100), { id: "c1", type: "text", content: "new", streamBlock: 9, offset: 0 })
    expect(withoutReadWords(words, 100).blocks).toHaveLength(3)
    expect(withoutReadWords(words, 101).blocks.map((one) => one.text)).toEqual(["new"])
  })
})

describe("the list, told as it changes", () => {
  it("follows a chat's status from the socket with no read, reads once when it ends, and takes no interval", async () => {
    api.listMemberChats.mockResolvedValue(listOf({ chats: [chat({ id: "c1", status: "idle" })] }))
    renderAt("/employees")
    await screen.findByTestId("chat-c1")
    await send(changed({ action: "started", status: "running" }))
    expect((await screen.findByTestId("chat-phase-c1")).textContent).toBe("Working")
    for (let i = 0; i < 20; i += 1) await send(changed({ action: "updated", status: "running" }))
    await new Promise((resolve) => setTimeout(resolve, 3500))
    expect(api.listMemberChats).toHaveBeenCalledTimes(1)
    api.listMemberChats.mockResolvedValue(listOf({ chats: [chat({ id: "c1", status: "idle" }), chat({ id: "c2", title: "Second" })] }))
    await send(changed({ action: "completed", status: "idle" }))
    await screen.findByTestId("chat-c2")
    expect(api.listMemberChats).toHaveBeenCalledTimes(2)
    expect(screen.queryByTestId("chat-phase-c1")).toBeNull()
  }, 15000)

  it("reads the lists again for a chat archived elsewhere, whatever the frame is named", async () => {
    api.listMemberChats.mockResolvedValue(listOf({ chats: [chat({ id: "c1", status: "idle" })] }))
    renderAt("/employees")
    await screen.findByTestId("chat-c1")
    api.listMemberChats.mockResolvedValue(listOf({ chats: [] }))
    // The member's archive route sends an `updated` frame that says the chat is archived.
    await send(changed({ action: "updated", status: "idle", archived: true }))
    await waitFor(() => expect(screen.queryByTestId("chat-c1")).toBeNull())
    expect(api.listMemberChats).toHaveBeenCalledTimes(2)
  })

  it("takes a deleted chat out, and does no harm with a frame for one it does not list", async () => {
    api.listMemberChats.mockResolvedValue(listOf({ chats: [chat({ id: "c1", status: "idle" })] }))
    renderAt("/employees")
    await screen.findByTestId("chat-c1")
    await send({ event: "chat:delta", payload: { id: "nobody", type: "text", content: "x" } })
    await send(changed({ id: "unlisted", action: "message", status: "running" }))
    expect(screen.getByTestId("chat-c1")).toBeTruthy()
    await send({ event: "chat:changed", payload: { id: "c1", action: "deleted" } })
    await waitFor(() => expect(screen.queryByTestId("chat-c1")).toBeNull())
  })
})

describe("joining the words", () => {
  const d = (content: string, streamBlock?: number, offset?: number, type: "text" | "text_snapshot" = "text") => ({ id: "c1", type, content, streamBlock, offset })
  it("shows a block opened mid-way as its tail, marked as one, until a snapshot gives it whole", () => {
    let words = withDelta(NO_WORDS, d("lo there", 1, 3))
    expect(shownText(words.blocks[0]!)).toBe("… lo there")
    words = withDelta(words, d("Hello there!", 1, 0, "text_snapshot"))
    expect(shownText(words.blocks[0]!)).toBe("Hello there!")
  })

  it("appends words that were not placed to one block", () => {
    expect(withDelta(withDelta(NO_WORDS, d("a ")), d("b")).blocks.map((block) => block.text)).toEqual(["a b"])
  })

  it("lets words of a turn that is over go only for a read sent after it ended, and starts a new block for a later turn", () => {
    const first = ended(withDelta(NO_WORDS, d("One", 1, 0)), 100)
    const both = withDelta(first, d("Two", 1, 0))
    expect(both.blocks.map((block) => block.text)).toEqual(["One", "Two"])
    expect(superseded(both, { readStartedAt: 99 })).toBe(both)
    expect(superseded(both, { readStartedAt: 150 }).blocks.map((block) => block.text)).toEqual(["Two"])
  })
})

describe("a chat that closes while it is open", () => {
  it("gives the right reason when its employee is removed in another tab: closed at once, and read again for why, with no place to write between", async () => {
    api.openMemberChat.mockReset().mockResolvedValueOnce({ chat: chat({ id: "c1", status: "idle" }), messages: [stored("m1", "user", "What is on this week?")], hasOlder: false })
    renderAt("/employees/c1")
    expect(await screen.findByTestId("chat-composer")).toBeTruthy()
    // The gateway's frame says how the chat stands now, and its field guard has no `employeeRemoved`: closed is all it says.
    api.openMemberChat.mockResolvedValue({ chat: chat({ id: "c1", status: "idle", closed: true, employeeRemoved: true }), messages: [stored("m1", "user", "What is on this week?")], hasOlder: false })
    await send(changed({ status: "idle", closed: true }))
    await waitFor(() => expect(screen.queryByTestId("chat-composer")).toBeNull())
    expect((await screen.findByTestId("chat-employee-removed")).textContent).toContain("You removed this employee")
    expect(screen.queryByTestId("chat-closed")).toBeNull()
    expect(api.openMemberChat).toHaveBeenCalledTimes(2)
  })

  it("is read again for why when a check closes it, and says what it read", async () => {
    api.openMemberChat.mockReset().mockResolvedValueOnce({ chat: chat({ id: "c1", status: "idle" }), messages: [], hasOlder: false })
    renderAt("/employees/c1")
    await screen.findByTestId("chat-composer")
    api.openMemberChat.mockResolvedValue({ chat: chat({ id: "c1", status: "idle", closed: true }), messages: [], hasOlder: false })
    await send(changed({ status: "idle", closed: true }))
    expect((await screen.findByTestId("chat-closed")).textContent).toContain("closed")
    expect(screen.queryByTestId("chat-composer")).toBeNull()
    expect(screen.queryByTestId("chat-employee-removed")).toBeNull()
  })
})
