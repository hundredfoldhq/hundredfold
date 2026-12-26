import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"
import { MemoryRouter, Route, Routes } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { AccountsError } from "@/lib/accounts-api"
import { chat } from "./fixtures"

vi.mock("@/hooks/use-gateway", () => import("./fake-gateway"))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
vi.mock("@/components/markdown-view", () => ({ MarkdownView: ({ content, underPageTitle }: { content: string; underPageTitle?: boolean }) => <span data-under-title={underPageTitle ? "yes" : "no"}>{content}</span> }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "light" }) }))
const api = vi.hoisted(() => ({ openMemberChat: vi.fn(), writeInMemberChat: vi.fn(), stopMemberChat: vi.fn(), archiveMemberChat: vi.fn() }))
vi.mock("@/lib/accounts-api", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/accounts-api")>()
  return { ...actual, accountsApi: { ...actual.accountsApi, ...api } }
})

import MemberChatPage from "../member-chat-page"

const message = (id: string, role: "user" | "assistant", content: string, queued?: true, cutOff?: true) => ({ id, role, content, timestamp: 1, ...(queued ? { queued } : {}), ...(cutOff ? { cutOff } : {}) })

function renderChat() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/employees/c1"]}><Routes><Route path="/employees/:chatId" element={<MemberChatPage />} /></Routes></MemoryRouter>
    </QueryClientProvider>,
  )
}

const opened = (over: Parameters<typeof chat>[0] extends infer T ? Partial<T> : never = {}, messages = [message("m1", "user", "What is on this week?"), message("m2", "assistant", "Two meetings.")]) => ({
  chat: chat({ id: "c1", ...over }), messages, hasOlder: false,
})

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset())
  api.openMemberChat.mockResolvedValue(opened())
})

describe("one chat of a member's with their own agent", () => {
  it("shows the words, who it is with, and a place to write", async () => {
    renderChat()
    expect((await screen.findByTestId("chat-title")).textContent).toBe("Plan the week")
    expect(screen.getByText("Two meetings.")).toBeTruthy()
    // The chat's title is the page's level-1 heading, so a message's `#` sits under it.
    expect(screen.getByText("Two meetings.").getAttribute("data-under-title")).toBe("yes")
    expect(screen.getByTestId("chat-composer")).toBeTruthy()
    expect(screen.queryByTestId("chat-stopped")).toBeNull()
  })

  it("marks an answer its turn did not finish, and only that one", async () => {
    api.openMemberChat.mockResolvedValue(opened({ closed: true, employeeRemoved: true }, [message("m1", "user", "What is on this week?"), message("m2", "assistant", "Two meet", undefined, true)]))
    renderChat()
    expect((await screen.findByTestId("cut-off-m2")).textContent).toBe("Cut off")
    expect(screen.getByText("Two meet")).toBeTruthy()
    expect(screen.queryByTestId("cut-off-m1")).toBeNull()
  })

  it("writes into it, and says what the gateway said when the limit is reached, as it worded it", async () => {
    api.writeInMemberChat.mockRejectedValue(new AccountsError(409, "Your agents have reached this month's limit. They start again on 1 January.", undefined, "limit"))
    renderChat()
    const box = await screen.findByPlaceholderText("Write to Sam's planner")
    fireEvent.change(box, { target: { value: " And next week? " } })
    fireEvent.click(screen.getByRole("button", { name: "Send" }))
    await waitFor(() => expect(api.writeInMemberChat).toHaveBeenCalledWith("c1", "And next week?"))
    expect((await screen.findByTestId("chat-refusal")).textContent).toBe("Your agents have reached this month's limit. They start again on 1 January.")
    // What they wrote is kept, so a refusal loses nothing.
    expect((box as HTMLTextAreaElement).value).toBe(" And next week? ")
  })

  it("says an owner stopped it, and why, and keeps the place to write so a message starts it again", async () => {
    api.openMemberChat.mockResolvedValue(opened({ stopped: { by: "owner", reason: "turned-off", at: "2026-12-10T10:00:00Z" } }))
    renderChat()
    expect((await screen.findByTestId("chat-stopped")).textContent).toBe("An owner turned your agents off, so this stopped. Send a message to start it again.")
    expect(screen.getByTestId("chat-composer")).toBeTruthy()
  })

  it("offers Stop while it runs and Archive when it rests, and a waiting word says it waits for its turn", async () => {
    api.openMemberChat.mockResolvedValue(opened({ status: "running" }, [message("m1", "user", "Go", true)]))
    api.stopMemberChat.mockResolvedValue({ status: "stopped", wasRunning: true, cancelledMessages: 0 })
    renderChat()
    fireEvent.click(await screen.findByRole("button", { name: /Stop/ }))
    await waitFor(() => expect(api.stopMemberChat).toHaveBeenCalledWith("c1"))
    expect(screen.getByText("Waiting for its turn")).toBeTruthy()
    expect(screen.queryByRole("button", { name: /Archive/ })).toBeNull()
  })

  it("archives a chat at rest, and an archived or closed one takes no more words", async () => {
    api.archiveMemberChat.mockResolvedValue({ chat: chat({ id: "c1", archived: true }) })
    renderChat()
    fireEvent.click(await screen.findByRole("button", { name: /Archive/ }))
    await waitFor(() => expect(api.archiveMemberChat).toHaveBeenCalledWith("c1"))
  })

  it.each([
    ["archived", { archived: true }, "chat-archived"],
    ["closed", { closed: true }, "chat-closed"],
  ])("says so when it is %s, and has no place to write", async (_name, over, notice) => {
    api.openMemberChat.mockResolvedValue(opened(over))
    renderChat()
    expect(await screen.findByTestId(notice)).toBeTruthy()
    expect(screen.queryByTestId("chat-composer")).toBeNull()
  })

  it.each([
    ["one that was stopped when it was removed", { closed: true, employeeRemoved: true, stopped: { by: "you" as const, reason: "removed" as const, at: "2026-01-01T00:00:00Z" }, status: "interrupted" as const }],
    ["one that was idle when it was removed", { closed: true, employeeRemoved: true }],
  ])("says the agent was removed, and offers no composer and no 'send a message', for %s", async (_name, over) => {
    api.openMemberChat.mockResolvedValue(opened(over))
    renderChat()
    expect((await screen.findByTestId("chat-employee-removed")).textContent).toContain("You removed this agent")
    expect(screen.queryByTestId("chat-composer")).toBeNull()
    expect(screen.queryByTestId("chat-closed")).toBeNull()
    expect(screen.queryByText(/Send a message to start it again/)).toBeNull()
  })

  it("says plainly that the agent can no longer be read, not that they removed it, and offers no composer", async () => {
    api.openMemberChat.mockResolvedValue(opened({ closed: true, employeeUnreadable: true, employeeName: "An agent that can no longer be read" }))
    renderChat()
    expect((await screen.findByTestId("chat-employee-unreadable")).textContent).toContain("can no longer be read")
    expect(screen.queryByTestId("chat-employee-removed")).toBeNull()
    expect(screen.queryByTestId("chat-closed")).toBeNull()
    expect(screen.queryByTestId("chat-composer")).toBeNull()
  })

  it("names the Todo of Todo work, and its title only where they may read the Todo", async () => {
    api.openMemberChat.mockResolvedValue(opened({ kind: "todo-work", title: null, todo: { id: "TST-7", title: null } }))
    renderChat()
    expect((await screen.findByTestId("chat-title")).textContent).toBe("Work on a Todo you cannot open")
    expect(screen.getByTestId("chat-todo").textContent).toBe("Work on Todo TST-7")
  })

  it("answers a chat that is not theirs as one that does not exist", async () => {
    api.openMemberChat.mockRejectedValue(new AccountsError(404, "Not found"))
    renderChat()
    expect((await screen.findByTestId("chat-missing")).textContent).toBe("There is no such chat.")
  })

  it("loads the words before the ones shown when there are earlier ones", async () => {
    api.openMemberChat
      .mockResolvedValueOnce({ ...opened(), hasOlder: true })
      .mockResolvedValueOnce({ chat: chat({ id: "c1" }), messages: [message("m0", "user", "Earlier words")], hasOlder: false })
    renderChat()
    fireEvent.click(await screen.findByRole("button", { name: "Show earlier messages" }))
    expect(await screen.findByText("Earlier words")).toBeTruthy()
    expect(api.openMemberChat).toHaveBeenLastCalledWith("c1", "m1")
    expect(screen.queryByRole("button", { name: "Show earlier messages" })).toBeNull()
  })
})
