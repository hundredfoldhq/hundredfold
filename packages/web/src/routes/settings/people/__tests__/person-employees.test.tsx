import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { EmployeeAllowanceViewWire, EmployeeUseViewWire, PersonWire } from "@/lib/accounts-api"

const api = vi.hoisted(() => ({
  getEmployeeAllowance: vi.fn(), putEmployeeAllowance: vi.fn(), turnOffEmployees: vi.fn(),
  getEmployeeUse: vi.fn(), stopEmployeeChat: vi.fn(), stopAllEmployeeChats: vi.fn(),
}))
vi.mock("@/lib/accounts-api", async (importActual) => {
  const actual = await importActual<typeof import("@/lib/accounts-api")>()
  return { ...actual, accountsApi: { ...actual.accountsApi, ...api } }
})

import { EmployeesPanel } from "../person-employees"

const sam: PersonWire = { id: "usr_sam", email: "sam@example.com", displayName: "Sam Member", initials: "SM", instanceRole: "member", status: "active", boards: [], passwordSet: true }

const month = { hold: null, since: "2026-12-01T00:00:00.000Z", startsAgain: "2027-01-01T00:00:00.000Z", timeZone: "UTC", costUsd: 12.5, runsCostUsd: 2.5, chatsCostUsd: 10, chats: 3, runs: 4, costUnknownTurns: 0 }
const choices = {
  engines: ["claude", "opencode"], models: ["claude-sonnet-5-5", "claude-opus-5-5", "gpt-5.5"],
  modelsByEngine: { claude: ["claude-sonnet-5-5", "claude-opus-5-5", "gpt-5.5"], opencode: [] as string[] }, opencodeCatalogue: true, accounts: ["work"],
}
const never: EmployeeAllowanceViewWire = { person: "user:usr_sam", allowance: null, month: { ...month, costUsd: 0, runsCostUsd: 0, chatsCostUsd: 0 }, choices }
const allowed: EmployeeAllowanceViewWire = {
  ...never, month,
  allowance: { limitUsd: 40, engines: ["claude"], models: ["claude-sonnet-5-5"], account: null, on: true, allowedAt: "2026-12-05T10:00:00.000Z", turnedOffAt: null },
}

/** What the gateway sends an owner of one member's employees: the names, the engines, the use, and nothing of what is said. */
const use: EmployeeUseViewWire = {
  person: "user:usr_sam", since: month.since, startsAgain: month.startsAgain,
  employees: [
    { name: "sams-planner", displayName: "Sam's planner", engine: "claude", model: "sonnet", removed: false, chats: 2, todoWork: 1, lastUsed: "2026-12-10T10:00:00.000Z", running: true, costUsd: 7.25, holdFailures: 0 },
    { name: "sams-scribe", displayName: "Sam's scribe", engine: "opencode", model: null, removed: false, chats: 1, todoWork: 0, lastUsed: null, running: false, costUsd: 0, holdFailures: 1 },
  ],
  chats: [
    { id: "chat-a", kind: "chat", employee: "sams-planner", lastUsed: "2026-12-10T10:00:00.000Z", createdAt: "2026-12-09T10:00:00.000Z", running: true, archived: false, costUsd: 4, hold: null, stopped: null },
    { id: "work-b", kind: "todo-work", employee: "sams-planner", lastUsed: "2026-12-09T10:00:00.000Z", createdAt: "2026-12-09T10:00:00.000Z", running: false, archived: false, costUsd: 3.25, hold: null, stopped: { by: "owner", reason: "stopped", at: "2026-12-09T11:00:00.000Z" } },
    { id: "chat-c", kind: "chat", employee: "sams-scribe", lastUsed: "2026-12-08T10:00:00.000Z", createdAt: "2026-12-08T10:00:00.000Z", running: false, archived: true, costUsd: 0, hold: { failed: true, reason: "the tool list was not the one it was held to", at: "2026-12-08T10:05:00.000Z" }, stopped: null },
  ],
}

function renderPanel() {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <EmployeesPanel person={sam} />
    </QueryClientProvider>,
  )
}

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset())
  api.getEmployeeAllowance.mockResolvedValue(never)
  api.getEmployeeUse.mockResolvedValue({ ...use, employees: [], chats: [] })
})

describe("the owner's page for a member's own employees: the allowance", () => {
  it("starts with no figure in the limit and nothing ticked, and allows nothing until all three are given", async () => {
    renderPanel()
    const form = await screen.findByTestId("allowance-form-usr_sam")
    const limit = within(form).getByLabelText("Monthly limit, in dollars") as HTMLInputElement
    expect(limit.value).toBe("")
    expect(within(form).getAllByRole("checkbox").every((box) => !(box as HTMLInputElement).checked)).toBe(true)
    const allow = within(form).getByRole("button", { name: "Allow their employees" })
    expect((allow as HTMLButtonElement).disabled).toBe(true)
    fireEvent.change(limit, { target: { value: "25" } })
    fireEvent.click(within(form).getByLabelText("Claude"))
    expect((allow as HTMLButtonElement).disabled).toBe(true)
    fireEvent.click(within(form).getByLabelText("claude-sonnet-5-5"))
    expect((allow as HTMLButtonElement).disabled).toBe(false)
  })

  it("sends what was ticked, the limit as a number and the usual account as none", async () => {
    api.putEmployeeAllowance.mockResolvedValue(allowed)
    renderPanel()
    const form = await screen.findByTestId("allowance-form-usr_sam")
    fireEvent.change(within(form).getByLabelText("Monthly limit, in dollars"), { target: { value: "40" } })
    fireEvent.click(within(form).getByLabelText("Claude"))
    fireEvent.click(within(form).getByLabelText("claude-sonnet-5-5"))
    fireEvent.click(within(form).getByRole("button", { name: "Allow their employees" }))
    await waitFor(() => expect(api.putEmployeeAllowance).toHaveBeenCalledWith("usr_sam", { limitUsd: 40, engines: ["claude"], models: ["claude-sonnet-5-5"], account: null }))
  })

  it("lists opencode's models under opencode and sends the ones ticked beside Claude's", async () => {
    const opencode = ["opencode-go/glm-5.3", "opencode/big-pickle"]
    api.getEmployeeAllowance.mockResolvedValue({ ...never, choices: { ...choices, models: [...choices.models, ...opencode], modelsByEngine: { ...choices.modelsByEngine, opencode } } })
    api.putEmployeeAllowance.mockResolvedValue(allowed)
    renderPanel()
    const form = await screen.findByTestId("allowance-form-usr_sam")
    expect(within(within(form).getByTestId("allowance-models-claude")).queryByLabelText("opencode-go/glm-5.3")).toBeNull()
    fireEvent.change(within(form).getByLabelText("Monthly limit, in dollars"), { target: { value: "5" } })
    fireEvent.click(within(form).getByLabelText("opencode"))
    fireEvent.click(within(within(form).getByTestId("allowance-models-opencode")).getByLabelText("opencode-go/glm-5.3"))
    fireEvent.click(within(within(form).getByTestId("allowance-models-opencode")).getByLabelText("opencode/big-pickle"))
    fireEvent.click(within(form).getByRole("button", { name: "Allow their employees" }))
    await waitFor(() => expect(api.putEmployeeAllowance).toHaveBeenCalledWith("usr_sam", { limitUsd: 5, engines: ["opencode"], models: ["opencode-go/glm-5.3", "opencode/big-pickle"], account: null }))
  })

  it("narrows a long list with a filter, and keeps what is ticked in view", async () => {
    const opencode = Array.from({ length: 30 }, (_, i) => `provider/model-${i}`)
    api.getEmployeeAllowance.mockResolvedValue({ ...never, allowance: { ...allowed.allowance!, engines: ["opencode"], models: ["provider/model-7"] }, choices: { ...choices, modelsByEngine: { claude: [], opencode } } })
    renderPanel()
    const group = await screen.findByTestId("allowance-models-opencode")
    fireEvent.change(within(group).getByPlaceholderText("Filter 30 models"), { target: { value: "model-2" } })
    expect(within(group).getByLabelText("provider/model-21")).toBeTruthy()
    expect(within(group).queryByLabelText("provider/model-3")).toBeNull()
    expect((within(group).getByLabelText("provider/model-7") as HTMLInputElement).checked).toBe(true)
  })

  it("says so, and offers none, when the gateway could not read opencode's list; a model ticked before stays on the list to untick", async () => {
    api.getEmployeeAllowance.mockResolvedValue({
      ...never, allowance: { ...allowed.allowance!, engines: ["opencode"], models: ["opencode-go/glm-5.3"] },
      choices: { ...choices, modelsByEngine: { claude: choices.models, opencode: [] }, opencodeCatalogue: false },
    })
    renderPanel()
    const group = await screen.findByTestId("allowance-models-opencode")
    expect(group.textContent).toContain("could not be read")
    expect((within(group).getByLabelText("opencode-go/glm-5.3") as HTMLInputElement).checked).toBe(true)
  })

  it("takes a limit of 0, which stops them, and a named account", async () => {
    api.putEmployeeAllowance.mockResolvedValue(allowed)
    renderPanel()
    const form = await screen.findByTestId("allowance-form-usr_sam")
    fireEvent.change(within(form).getByLabelText("Monthly limit, in dollars"), { target: { value: "0" } })
    fireEvent.click(within(form).getByLabelText("Claude"))
    fireEvent.click(within(form).getByLabelText("gpt-5.5"))
    fireEvent.change(within(form).getByLabelText("Account for Sam Member's employees"), { target: { value: "work" } })
    fireEvent.click(within(form).getByRole("button", { name: "Allow their employees" }))
    await waitFor(() => expect(api.putEmployeeAllowance).toHaveBeenCalledWith("usr_sam", { limitUsd: 0, engines: ["claude"], models: ["gpt-5.5"], account: "work" }))
  })

  it("shows what is allowed, the month's cost against the limit and when it starts again, and turns them off", async () => {
    api.getEmployeeAllowance.mockResolvedValue(allowed)
    api.turnOffEmployees.mockResolvedValue({ ...allowed, allowance: { ...allowed.allowance!, on: false, turnedOffAt: "2026-12-11T10:00:00.000Z" } })
    renderPanel()
    const form = await screen.findByTestId("allowance-form-usr_sam")
    expect((within(form).getByLabelText("Monthly limit, in dollars") as HTMLInputElement).value).toBe("40")
    expect((within(form).getByLabelText("claude-sonnet-5-5") as HTMLInputElement).checked).toBe(true)
    expect((within(form).getByLabelText("claude-opus-5-5") as HTMLInputElement).checked).toBe(false)
    expect(screen.getByTestId("allowance-month").textContent).toContain("$12.50 of $40.00 this month")
    expect(screen.getByText("Allowed")).toBeTruthy()
    fireEvent.click(within(form).getByRole("button", { name: "Turn off" }))
    await waitFor(() => expect(api.turnOffEmployees).toHaveBeenCalledWith("usr_sam"))
  })

  it("says what holds their next turn for money, and the gateway's own refusal when a save is refused", async () => {
    api.getEmployeeAllowance.mockResolvedValue({ ...allowed, month: { ...month, hold: { reason: "limit", message: "Their employees have reached this month's limit." } } })
    api.putEmployeeAllowance.mockRejectedValue(new Error("gpt-9 has no known price"))
    renderPanel()
    expect((await screen.findByTestId("allowance-hold")).textContent).toBe("Their employees have reached this month's limit.")
    fireEvent.click(screen.getByRole("button", { name: "Save" }))
    expect((await screen.findByTestId("allowance-error-usr_sam")).textContent).toBe("gpt-9 has no known price")
  })
})

describe("the owner's page for a member's own employees: the use", () => {
  beforeEach(() => {
    api.getEmployeeAllowance.mockResolvedValue(allowed)
    api.getEmployeeUse.mockResolvedValue(use)
  })

  it("shows each employee's name, engine and model, chats and Todo work counted apart, last used, running or not, the month's cost and failed holds", async () => {
    renderPanel()
    const planner = await screen.findByTestId("use-employee-sams-planner")
    expect(planner.textContent).toContain("Sam's planner")
    expect(planner.textContent).toContain("Claude · sonnet")
    expect(planner.textContent).toContain("Running")
    expect(within(planner).getByText("Chats").nextSibling?.textContent).toBe("2")
    expect(within(planner).getByText("Todo work").nextSibling?.textContent).toBe("1")
    expect(within(planner).getByText("This month").nextSibling?.textContent).toBe("$7.25")
    const scribe = screen.getByTestId("use-employee-sams-scribe")
    expect(scribe.textContent).toContain("1 hold failed")
    expect(scribe.textContent).toContain("Follows the default model")
    expect(within(scribe).getByText("Last used").nextSibling?.textContent).toBe("Never")
    // A chat and the work on a Todo are two kinds, and the work does not say which Todo.
    expect(screen.getByTestId("use-chat-chat-a").textContent).toContain("Chat")
    expect(screen.getByTestId("use-chat-work-b").textContent).toContain("Todo work")
    expect(screen.getByTestId("use-chat-work-b").textContent).toContain("Stopped by an owner")
    expect(screen.getByTestId("use-chat-chat-c").textContent).toContain("Hold failed")
  })

  it("stops one, or all that run", async () => {
    api.stopEmployeeChat.mockResolvedValue({ status: "stopped", id: "chat-a", wasStopped: true })
    api.stopAllEmployeeChats.mockResolvedValue({ status: "stopped", stopped: 1 })
    renderPanel()
    fireEvent.click(await screen.findByRole("button", { name: "Stop this chat of Sam's planner" }))
    await waitFor(() => expect(api.stopEmployeeChat).toHaveBeenCalledWith("usr_sam", "chat-a"))
    fireEvent.click(screen.getByRole("button", { name: "Stop all" }))
    await waitFor(() => expect(api.stopAllEmployeeChats).toHaveBeenCalledWith("usr_sam"))
    // Only what runs has a stop.
    expect(screen.queryByRole("button", { name: "Stop this todo work of Sam's planner" })).toBeNull()
  })

  it("renders none of a chat's words, its title or its Todo, whatever else the gateway were to send, and asks for none of them", async () => {
    // A seeded chat, with the things an owner must never see. The gateway sends none of them; if it ever did, this page would still not draw them.
    const seeded = { ...use, chats: use.chats.map((one) => ({ ...one, title: "Quarterly tax return", words: "My salary is forty thousand", todo: "TST-4242", persona: "Always keep the diary secret" })) }
    api.getEmployeeUse.mockResolvedValue(seeded)
    const { container } = renderPanel()
    await screen.findByTestId("use-employee-sams-planner")
    for (const secret of ["Quarterly tax return", "My salary is forty thousand", "TST-4242", "Always keep the diary secret"]) {
      expect(container.textContent).not.toContain(secret)
      expect(container.innerHTML).not.toContain(secret)
    }
    // It reads the allowance and the use, and nothing else: no chat is opened and no session is read.
    expect(api.getEmployeeAllowance.mock.calls.length + api.getEmployeeUse.mock.calls.length).toBe(2)
  })

  it("says so when none of their employees has been used", async () => {
    api.getEmployeeUse.mockResolvedValue({ ...use, employees: [], chats: [] })
    renderPanel()
    expect(await screen.findByText("No employee of theirs has been used.")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Stop all" })).toBeNull()
  })
})
