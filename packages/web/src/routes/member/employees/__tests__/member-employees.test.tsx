import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom"
import { queryClient as appQueryClient } from "@/lib/query-client"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { AccountsError } from "@/lib/accounts-api"
import { ALLOWED, chat, listOf, own, standingOf } from "./fixtures"

vi.mock("@/hooks/use-gateway", () => import("./fake-gateway"))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))
const api = vi.hoisted(() => ({ listMemberChats: vi.fn(), startMemberChat: vi.fn(), listMemberEmployees: vi.fn(), getMemberAllowance: vi.fn(), makeMemberEmployee: vi.fn(), changeMemberEmployee: vi.fn(), removeMemberEmployee: vi.fn() }))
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
  api.listMemberEmployees.mockReset().mockResolvedValue(standingOf())
  api.getMemberAllowance.mockReset().mockResolvedValue({ allowed: false })
  api.makeMemberEmployee.mockReset()
  api.changeMemberEmployee.mockReset()
  api.removeMemberEmployee.mockReset()
})

describe("a board member's employees, before an owner has allowed any", () => {
  it("says plainly that an owner has to allow them first, and shows the notice where they would add one, with no button", async () => {
    api.listMemberEmployees.mockResolvedValue(standingOf({ employees: [] }))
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
    api.listMemberEmployees.mockResolvedValue(standingOf({ ...ALLOWED, makeRefusal: undefined }))
    renderPage()
    expect(await screen.findByTestId("add-employee-button")).toBeTruthy()
    expect(screen.queryByTestId("add-employee-why")).toBeNull()
    // The notice stays with it.
    expect(screen.getByTestId("add-employee-notice").textContent).toBe(MACHINE_NOTICE)
  })

  it("keeps the button hidden when the gateway leaves the answer out", async () => {
    const { mayMakeEmployees: _left, makeRefusal: _why, ...without } = standingOf()
    api.listMemberEmployees.mockResolvedValue(without as never)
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

describe("when they may not add one", () => {
  it("says why, in the gateway's own words, for each reason it has", async () => {
    const reasons = [
      ["employees_not_allowed", "Your owners have not allowed assistants for you yet. Ask one of them to turn them on."],
      ["employees_off", "Your owners have turned your assistants off. Ask one of them to turn them on again."],
      ["operator_account_unset", "Several owner accounts still share the operator: say which one is the operator before anyone makes an employee of their own"],
      ["employees_being_checked", "Assistants are not ready on this machine yet: the engines are still being checked. Try again later."],
      ["employees_at_limit", "You have 10 employees, the most you can have. Remove one to add another."],
    ] as const
    for (const [code, message] of reasons) {
      api.listMemberEmployees.mockResolvedValue(standingOf({ makeRefusal: { code, message } }))
      const view = renderPage()
      expect((await screen.findByTestId("add-employee-why")).textContent).toBe(message)
      expect(screen.queryByTestId("add-employee-button")).toBeNull()
      expect(screen.getByTestId("add-employee-notice").textContent).toBe(MACHINE_NOTICE)
      view.unmount()
    }
  })
})

describe("adding one", () => {
  const open = async () => {
    api.listMemberEmployees.mockResolvedValue(standingOf({ ...ALLOWED, makeRefusal: undefined, employees: [] }))
    renderPage()
    fireEvent.click(await screen.findByTestId("add-employee-button"))
    return await screen.findByTestId("own-employee-form")
  }

  it("asks for a name, what it does, and an engine and model from what the gateway offered, and sends all four", async () => {
    api.makeMemberEmployee.mockResolvedValue({ ...standingOf({ ...ALLOWED }), employee: own({ name: "scribe", displayName: "Scribe" }) })
    const form = await open()
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "  Scribe " } })
    // Not ready until it has words for both.
    expect((within(form).getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(within(form).getByLabelText("What it does"), { target: { value: "Writes things down" } })
    expect(within(form).getByRole("combobox", { name: "Engine" }).textContent).toContain("Claude")
    expect(within(form).getByRole("combobox", { name: "Model" }).textContent).toContain("sonnet")
    fireEvent.click(within(form).getByRole("button", { name: "Add" }))
    await waitFor(() => expect(api.makeMemberEmployee).toHaveBeenCalledWith({ displayName: "Scribe", persona: "Writes things down", engine: "claude", model: "sonnet" }))
  })

  it("offers no engine or model but the ones the gateway listed", async () => {
    const form = await open()
    fireEvent.click(within(form).getByRole("combobox", { name: "Model" }))
    const offered = (await screen.findAllByRole("option")).map((option) => option.textContent)
    expect(offered).toEqual(["sonnet", "opus"])
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })
  })

  it("says what the gateway said when it refuses, and keeps what was typed", async () => {
    api.makeMemberEmployee.mockRejectedValue(new AccountsError(400, "claude / sonnet: that model is not one your owners have allowed", undefined, undefined))
    const form = await open()
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Scribe" } })
    fireEvent.change(within(form).getByLabelText("What it does"), { target: { value: "Writes" } })
    fireEvent.click(within(form).getByRole("button", { name: "Add" }))
    expect((await screen.findByTestId("own-employee-error")).textContent).toBe("claude / sonnet: that model is not one your owners have allowed")
    expect((within(form).getByLabelText("Name") as HTMLInputElement).value).toBe("Scribe")
  })

  it("closes the form and puts the focus back on the button once it is made", async () => {
    api.makeMemberEmployee.mockResolvedValue({ ...standingOf({ ...ALLOWED }), employee: own() })
    const form = await open()
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Scribe" } })
    fireEvent.change(within(form).getByLabelText("What it does"), { target: { value: "Writes" } })
    fireEvent.click(within(form).getByRole("button", { name: "Add" }))
    await waitFor(() => expect(screen.queryByTestId("own-employee-form")).toBeNull())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByTestId("add-employee-button")))
  })
})

describe("changing and removing one", () => {
  it("changes only what was changed", async () => {
    api.listMemberEmployees.mockResolvedValue(standingOf({ ...ALLOWED, makeRefusal: undefined }))
    api.changeMemberEmployee.mockResolvedValue({ employee: own({ displayName: "Sam's helper" }) })
    renderPage()
    fireEvent.click(await screen.findByRole("button", { name: "Change Sam's planner" }))
    const form = await screen.findByTestId("own-employee-form")
    fireEvent.change(within(form).getByLabelText("Name"), { target: { value: "Sam's helper" } })
    fireEvent.click(within(form).getByRole("button", { name: "Save" }))
    await waitFor(() => expect(api.changeMemberEmployee).toHaveBeenCalledWith("sams-planner", { displayName: "Sam's helper" }))
  })

  it("asks before it removes, says its chats are kept, and then removes", async () => {
    api.removeMemberEmployee.mockResolvedValue({ deleted: "sams-planner", todos: [], chatsKept: true })
    renderPage()
    fireEvent.click(await screen.findByRole("button", { name: "Remove Sam's planner" }))
    const asking = await screen.findByRole("group")
    expect(asking.textContent).toContain("Its chats are kept")
    expect(api.removeMemberEmployee).not.toHaveBeenCalled()
    fireEvent.click(within(asking).getByRole("button", { name: "Remove" }))
    await waitFor(() => expect(api.removeMemberEmployee).toHaveBeenCalledWith("sams-planner"))
  })

  it("does not remove when they cancel", async () => {
    renderPage()
    fireEvent.click(await screen.findByRole("button", { name: "Remove Sam's planner" }))
    fireEvent.click(within(await screen.findByRole("group")).getByRole("button", { name: "Cancel" }))
    expect(api.removeMemberEmployee).not.toHaveBeenCalled()
  })

  it("says why when one is working and cannot be removed yet", async () => {
    api.removeMemberEmployee.mockRejectedValue(new AccountsError(409, "Sam's planner is working on TST-4 now. Stop that chat or wait for it to finish, then remove it.", undefined, "employee_working"))
    renderPage()
    fireEvent.click(await screen.findByRole("button", { name: "Remove Sam's planner" }))
    fireEvent.click(within(await screen.findByRole("group")).getByRole("button", { name: "Remove" }))
    expect((await screen.findByTestId("remove-employee-error")).textContent).toContain("is working on TST-4 now")
  })

  it("shows a file changed outside the app", async () => {
    api.listMemberEmployees.mockResolvedValue(standingOf({ employees: [own({ changedOutside: true, file: { persona: "Somebody else's words", engine: "claude", model: null } })] }))
    renderPage()
    expect((await screen.findByText("Changed outside the app")).closest("details")?.textContent).toContain("Somebody else's words")
  })
})

describe("one refused removal, and an owner who turns them on meanwhile", () => {
  it("shows the refusal on the card it is about and on no other", async () => {
    api.listMemberEmployees.mockResolvedValue(standingOf({ employees: [own({ name: "a-one", displayName: "Alpha" }), own({ name: "b-two", displayName: "Beta" }), own({ name: "c-three", displayName: "Gamma" })] }))
    api.removeMemberEmployee.mockRejectedValue(new AccountsError(409, "Beta is working on TST-4 now.", undefined, "employee_working"))
    renderPage()
    fireEvent.click(await screen.findByRole("button", { name: "Remove Beta" }))
    fireEvent.click(within(await screen.findByRole("group")).getByRole("button", { name: "Remove" }))
    await screen.findAllByTestId("remove-employee-error")
    expect(screen.getAllByTestId("remove-employee-error")).toHaveLength(1)
    expect(within(screen.getByTestId("employee-b-two")).getByTestId("remove-employee-error")).toBeTruthy()
    expect(within(screen.getByTestId("employee-a-one")).queryByTestId("remove-employee-error")).toBeNull()
  })

  it("reads the answer again on opening, with the app's own query client: the app keeps queries fresh for minutes, and the owners' yes is not made on this page", async () => {
    api.listMemberEmployees.mockResolvedValueOnce(standingOf({ employees: [] }))
    const page = (key: string) => (
      <QueryClientProvider client={appQueryClient}>
        <MemoryRouter initialEntries={["/employees"]}><Routes><Route path="/employees" element={<MemberEmployees key={key} />} /></Routes></MemoryRouter>
      </QueryClientProvider>
    )
    const first = render(page("one"))
    expect((await screen.findByTestId("employees-none")).textContent).toContain("An owner has to allow them first")
    first.unmount()
    // An owner turns employees on; the member comes back to the page.
    api.listMemberEmployees.mockResolvedValue(standingOf({ ...ALLOWED, makeRefusal: undefined, employees: [] }))
    render(page("two"))
    expect(await screen.findByTestId("add-employee-button")).toBeTruthy()
    appQueryClient.clear()
  })
})

describe("an employee whose file can no longer be read", () => {
  it("is shown without a name, with Remove as its only action, and asked once more before it goes", async () => {
    api.listMemberEmployees.mockResolvedValue(standingOf({ employees: [own(), { name: "assistant-ab12cd", unreadable: true }] }))
    api.removeMemberEmployee.mockResolvedValue({ deleted: "assistant-ab12cd", todos: [], chatsKept: true })
    renderPage()
    const card = await screen.findByTestId("employee-assistant-ab12cd")
    expect(within(card).getByTestId("employee-unreadable").textContent).toBe("An employee that can no longer be read")
    expect(card.textContent).not.toContain("assistant-ab12cd")
    expect(within(card).queryByRole("button", { name: /Change|New chat|Start a chat/ })).toBeNull()
    fireEvent.click(within(card).getByRole("button", { name: /^Remove/ }))
    expect(within(card).getByRole("group").textContent).toContain("Its chats are kept")
    fireEvent.click(within(within(card).getByRole("group")).getByRole("button", { name: "Remove" }))
    await waitFor(() => expect(api.removeMemberEmployee).toHaveBeenCalledWith("assistant-ab12cd"))
  })

  it("says why a refusal happened on its own card", async () => {
    api.listMemberEmployees.mockResolvedValue(standingOf({ employees: [own(), { name: "assistant-ab12cd", unreadable: true }] }))
    api.removeMemberEmployee.mockRejectedValue(new AccountsError(409, "This employee is working on TST-4 now.", undefined, "employee_working"))
    renderPage()
    const card = await screen.findByTestId("employee-assistant-ab12cd")
    fireEvent.click(within(card).getByRole("button", { name: /^Remove/ }))
    fireEvent.click(within(within(card).getByRole("group")).getByRole("button", { name: "Remove" }))
    expect((await within(card).findByTestId("remove-employee-error")).textContent).toContain("is working on TST-4")
    expect(within(screen.getByTestId("employee-sams-planner")).queryByTestId("remove-employee-error")).toBeNull()
  })
})

describe("a board member's own use against their limit", () => {
  const base = { allowed: true as const, on: true, limitUsd: 20, costUsd: 4.5, since: "2026-12-01", startsAgain: "2027-01-01", timeZone: "UTC", hold: null }

  it("says nothing for a member who was never allowed", async () => {
    renderPage()
    await screen.findByTestId("add-employee")
    expect(screen.queryByTestId("own-allowance")).toBeNull()
  })

  it("is one plain line while under the limit", async () => {
    api.getMemberAllowance.mockResolvedValue(base)
    renderPage()
    const line = await screen.findByTestId("own-allowance")
    expect(line.textContent).toBe("$4.50 of $20.00 used this month, starts again Fri 1 Jan.")
    expect(line.getAttribute("data-state")).toBe("under")
  })

  it("says it is used up at the limit, with the refusal's words", async () => {
    api.getMemberAllowance.mockResolvedValue({ ...base, costUsd: 20, hold: { reason: "limit", message: "Your assistants have used this month's allowance, so nothing of theirs starts until Fri 1 Jan. Only an owner can raise it." } })
    renderPage()
    const line = await screen.findByTestId("own-allowance")
    expect(line.getAttribute("data-state")).toBe("limit")
    expect(line.textContent).toBe("$20.00 of $20.00 used this month. Your assistants have used this month's allowance, so nothing of theirs starts until Fri 1 Jan. Only an owner can raise it.")
  })

  it("says what holds them when a turn's cost is not known", async () => {
    api.getMemberAllowance.mockResolvedValue({ ...base, hold: { reason: "cost-unknown", message: "What a turn of your assistants cost this month is not known, so nothing of theirs starts until an owner saves your allowance, or until Fri 1 Jan. The owners have been told." } })
    renderPage()
    const line = await screen.findByTestId("own-allowance")
    expect(line.getAttribute("data-state")).toBe("held")
    expect(line.textContent).toContain("is not known")
  })

  it("says they are off, and not the figure, once an owner has turned them off", async () => {
    api.getMemberAllowance.mockResolvedValue({ ...base, on: false })
    renderPage()
    const line = await screen.findByTestId("own-allowance")
    expect(line.getAttribute("data-state")).toBe("off")
    expect(line.textContent).toBe("Your assistants are turned off. An owner can turn them on.")
  })

  it("does not stop the page when the figure cannot be read", async () => {
    api.getMemberAllowance.mockRejectedValue(new Error("down"))
    renderPage()
    expect(await screen.findByTestId("add-employee")).toBeTruthy()
    expect(screen.queryByTestId("own-allowance")).toBeNull()
  })
})
