import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { AccountsError } from "@/lib/accounts-api"
import { chat, listOf } from "./fixtures"

vi.mock("@/hooks/use-gateway", () => import("./fake-gateway"))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
const api = vi.hoisted(() => ({ listMemberChats: vi.fn(), startMemberChat: vi.fn() }))
vi.mock("@/lib/accounts-api", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/accounts-api")>()
  return { ...actual, accountsApi: { ...actual.accountsApi, ...api } }
})

import MemberEmployees from "../member-employees"
import { MACHINE_NOTICE } from "../employee-words"

function Where() {
  return <span data-testid="where">{useLocation().pathname}</span>
}

function renderPage() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={["/employees"]}>
        <Routes><Route path="/employees" element={<MemberEmployees />} /><Route path="*" element={<Where />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  api.listMemberChats.mockReset().mockResolvedValue(listOf())
  api.startMemberChat.mockReset()
})

describe("a board member's employees, before an owner has allowed any", () => {
  it("says plainly that an owner has to allow them first, and shows the notice where they would add one, with no button", async () => {
    api.listMemberChats.mockResolvedValue(listOf({ employees: [] }))
    renderPage()
    expect((await screen.findByTestId("employees-none")).textContent).toBe("You have no employees yet. An owner has to allow them first.")
    expect(screen.getByTestId("add-employee-notice").textContent).toBe(MACHINE_NOTICE)
    expect(MACHINE_NOTICE).toBe(
      "The people who run this machine pay for this and can see how much you use it. The app doesn't show them what you say. It is stored on their machine, and they could read it there.",
    )
    expect(screen.queryByTestId("add-employee-button")).toBeNull()
    expect(screen.getByText("No chats yet.")).toBeTruthy()
    expect(screen.getByText("No Todo work yet.")).toBeTruthy()
  })

  it("shows the button only when the gateway answers that they may make one, and on nothing else", async () => {
    api.listMemberChats.mockResolvedValue(listOf({ mayMakeEmployees: true }))
    renderPage()
    expect(await screen.findByTestId("add-employee-button")).toBeTruthy()
    // The notice stays with it.
    expect(screen.getByTestId("add-employee-notice").textContent).toBe(MACHINE_NOTICE)
  })

  it("keeps the button hidden when the gateway leaves the answer out", async () => {
    const { mayMakeEmployees: _left, ...without } = listOf()
    api.listMemberChats.mockResolvedValue(without)
    renderPage()
    await screen.findByTestId("add-employee")
    expect(screen.queryByTestId("add-employee-button")).toBeNull()
  })
})

describe("their chats and their employees' Todo work", () => {
  it("are shown apart, and the work names the Todo and its title where they may read it", async () => {
    api.listMemberChats.mockResolvedValue(listOf({
      chats: [
        chat({ id: "c1", title: "Plan the week" }),
        chat({ id: "w1", kind: "todo-work", title: "ignored", todo: { id: "TST-7", title: "Book the dentist" } }),
        chat({ id: "w2", kind: "todo-work", title: null, todo: { id: "TST-8", title: null } }),
      ],
    }))
    renderPage()
    const chats = await screen.findByTestId("chats")
    const work = screen.getByTestId("todo-work")
    expect(within(chats).getByText("Plan the week")).toBeTruthy()
    expect(within(chats).queryByText("Book the dentist")).toBeNull()
    expect(within(work).getByText("Book the dentist")).toBeTruthy()
    expect(within(work).getByText(/Todo TST-7/)).toBeTruthy()
    // A Todo they may not read has an id and no title.
    expect(within(work).getByText("Work on a Todo you cannot open")).toBeTruthy()
    expect(within(work).getByText(/Todo TST-8/)).toBeTruthy()
  })

  it("say when an owner stopped one, and why, and that it is theirs to start again", async () => {
    api.listMemberChats.mockResolvedValue(listOf({
      chats: [
        chat({ id: "a", stopped: { by: "owner", reason: "turned-off", at: "2026-12-10T10:00:00Z" } }),
        chat({ id: "b", stopped: { by: "owner", reason: "stopped", at: "2026-12-10T10:00:00Z" } }),
        chat({ id: "c", stopped: { by: "you", reason: "stopped", at: "2026-12-10T10:00:00Z" } }),
      ],
    }))
    renderPage()
    expect((await screen.findByTestId("chat-a")).textContent).toContain("An owner turned your employees off, so this stopped.")
    expect(screen.getByTestId("chat-b").textContent).toContain("An owner stopped this.")
    expect(screen.getByTestId("chat-c").textContent).toContain("You stopped this.")
    expect(screen.getAllByText("Stopped").length).toBe(3)
  })

  it("show what runs, and a chat whose hold failed as closed", async () => {
    api.listMemberChats.mockResolvedValue(listOf({ chats: [chat({ id: "r", status: "running" }), chat({ id: "x", closed: true })] }))
    renderPage()
    expect((await screen.findByTestId("chat-phase-r")).textContent).toBe("Working")
    expect(screen.getByTestId("chat-phase-x").textContent).toBe("Closed")
  })

  it("start a chat with one of their employees and open it", async () => {
    api.startMemberChat.mockResolvedValue({ chat: chat({ id: "new-one" }) })
    renderPage()
    fireEvent.click(await screen.findByRole("button", { name: "Start a chat with Sam's planner" }))
    const form = screen.getByTestId("start-chat-sams-planner")
    fireEvent.change(within(form).getByRole("textbox"), { target: { value: "  What is on this week?  " } })
    fireEvent.click(within(form).getByRole("button", { name: "Start chat" }))
    await waitFor(() => expect(api.startMemberChat).toHaveBeenCalledWith("sams-planner", "What is on this week?"))
    expect((await screen.findByTestId("where")).textContent).toBe("/employees/new-one")
  })

  it("say what the gateway said when a chat cannot start, as it worded it", async () => {
    api.startMemberChat.mockRejectedValue(new AccountsError(409, "Your employees have reached this month's limit. They start again on 1 January.", undefined, "limit"))
    renderPage()
    fireEvent.click(await screen.findByRole("button", { name: "Start a chat with Sam's planner" }))
    const form = screen.getByTestId("start-chat-sams-planner")
    fireEvent.change(within(form).getByRole("textbox"), { target: { value: "Hello" } })
    fireEvent.click(within(form).getByRole("button", { name: "Start chat" }))
    expect((await screen.findByTestId("start-chat-error")).textContent).toBe("Your employees have reached this month's limit. They start again on 1 January.")
  })

  it("page on from where the gateway says the list continues, and read the archived ones when asked", async () => {
    api.listMemberChats
      .mockResolvedValueOnce(listOf({ chats: [chat({ id: "one", title: "First" })], hasMore: true, next: { before: "2026-12-10T10:00:00.000Z", beforeId: "one" } }))
      .mockResolvedValueOnce(listOf({ chats: [chat({ id: "two", title: "Second" })] }))
    renderPage()
    fireEvent.click(await screen.findByRole("button", { name: "Show more" }))
    expect(await screen.findByText("Second")).toBeTruthy()
    expect(api.listMemberChats).toHaveBeenLastCalledWith({ archived: false, before: { before: "2026-12-10T10:00:00.000Z", beforeId: "one" } })
    api.listMemberChats.mockResolvedValue(listOf({ chats: [chat({ id: "old", title: "Old one", archived: true })] }))
    fireEvent.click(screen.getByRole("button", { name: "Show archived" }))
    expect(await screen.findByText("Old one")).toBeTruthy()
    expect(api.listMemberChats).toHaveBeenLastCalledWith({ archived: true, before: undefined })
  })
})
