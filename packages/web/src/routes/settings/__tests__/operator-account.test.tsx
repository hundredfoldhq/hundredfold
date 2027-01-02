import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { OperatorAccountWire } from "@/lib/calendar-api"
import { OperatorAccountSection } from "../calendar/operator-account"

const api = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn(), closing: vi.fn() }))
const auth = vi.hoisted(() => ({ value: null as unknown }))
vi.mock("@/routes/auth-provider", () => ({ useAuthOptional: () => auth.value }))
vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()),
  getOperatorAccount: api.get,
  setOperatorAccount: api.set,
  getOperatorClosing: api.closing,
}))

const choices = [{ id: "ada", displayName: "Ada" }, { id: "bo", displayName: "Bo" }]
const view = (patch: Partial<OperatorAccountWire> = {}): OperatorAccountWire => ({
  accountId: null, lapsed: false, state: "unset", keptFor: [], choices,
  choice: "never", chosenBy: null, chosenAt: null, confirmed: false, confirmedAt: null, events: [], secondOwnerBlocked: true, ...patch,
})

function show(client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
  render(<QueryClientProvider client={client}><OperatorAccountSection asked /></QueryClientProvider>)
}

beforeEach(() => {
  vi.clearAllMocks()
  auth.value = null
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} }))
})

describe("which account is the operator", () => {
  it("asks an instance with several owner accounts, and says what waiting means", async () => {
    api.get.mockResolvedValue(view())
    show()
    expect(await screen.findByRole("combobox", { name: "The operator's account" })).toBeTruthy()
    expect(screen.getByText(/each owner account keeps its own calendar/)).toBeTruthy()
  })

  it("says before the choice that it turns the Operator's calendar on, and shows for a lone owner who needs it", async () => {
    api.get.mockResolvedValue(view({ choices: [{ id: "ada", displayName: "Ada", turnsOnOperator: true }] }))
    show()
    expect(await screen.findByRole("combobox", { name: "The operator's account" })).toBeTruthy()
    expect(screen.getByText(/Ada plans on an own calendar while the Operator's is off/)).toBeTruthy()
    expect(screen.getByText(/turns on the Operator's calendar, which is shared and which agents can read/)).toBeTruthy()
  })

  it("says before the press that ending the choice will not bring an own calendar back, when the choice did not turn it off", async () => {
    api.get.mockResolvedValue(view({ accountId: "ada", state: "merged", ownCalendarStaysOff: true, choices: [choices[0]!, choices[1]!] }))
    show()
    expect(await screen.findByText(/If you choose nobody or another account, the Todos assigned to it are not planned/)).toBeTruthy()
    expect(screen.getByText(/planned on the Operator's calendar\.$/)).toBeTruthy()
    expect(screen.queryByText(/Choosing nobody turns its own calendar back on, and the Operator's calendar stays on/)).toBeNull()
  })

  it("says that choosing nobody brings it back and leaves the Operator's on, only when the choice turned the calendar off", async () => {
    api.get.mockResolvedValue(view({ accountId: "ada", state: "merged", choices: [choices[0]!, choices[1]!] }))
    show()
    expect(await screen.findByText(/Choosing nobody turns its own calendar back on, and the Operator's calendar stays on/)).toBeTruthy()
    expect(screen.queryByText(/If you choose nobody or another account/)).toBeNull()
  })

  it("says the Todos are not planned while the choice has lapsed and its calendar is off", async () => {
    api.get.mockResolvedValue(view({ lapsed: true, ownCalendarStaysOff: true }))
    show()
    expect(await screen.findByText(/not planned until its owner turns that calendar on/)).toBeTruthy()
  })

  it("says what a kept calendar that is turned off still holds, and how to get back to it", async () => {
    api.get.mockResolvedValue(view({ accountId: "ada", state: "kept", keptFor: ["busy time"], ownCalendarOn: false, choices: [choices[0]!] }))
    show()
    expect(await screen.findByText(/still holds busy time but is turned off, so it is not planning. Its owner can turn it on from the Calendar page, by picking their name there/)).toBeTruthy()
  })

  it("says nothing of it when no choice does", async () => {
    api.get.mockResolvedValue(view())
    show()
    await screen.findByRole("combobox", { name: "The operator's account" })
    expect(screen.queryByText(/turns on the Operator's calendar/)).toBeNull()
  })

  it("sets the account that is picked, and none for 'Nobody yet'", async () => {
    api.get.mockResolvedValue(view())
    // What the gateway holds once it has taken the choice, which the page reads again.
    api.set.mockImplementation(async (id: string | null) => {
      const held = id ? view({ accountId: id, state: "merged" }) : view()
      api.get.mockResolvedValue(held)
      return held
    })
    const user = userEvent.setup()
    show()
    await user.click(await screen.findByRole("combobox", { name: "The operator's account" }))
    await user.click(await screen.findByRole("option", { name: "Ada" }))
    await waitFor(() => expect(api.set).toHaveBeenCalledWith("ada"))
    expect(await screen.findByText(/part of the Operator's/)).toBeTruthy()
    await user.click(screen.getByRole("combobox", { name: "The operator's account" }))
    await user.click(await screen.findByRole("option", { name: /Nobody yet/ }))
    await waitFor(() => expect(api.set).toHaveBeenLastCalledWith(null))
  })

  it("asks again when the account that was chosen is no longer an owner", async () => {
    api.get.mockResolvedValue(view({ lapsed: true }))
    show()
    expect(await screen.findByText(/no longer an owner. Choose again/)).toBeTruthy()
  })

  it("says what keeps the own-name calendar on", async () => {
    api.get.mockResolvedValue(view({ accountId: "ada", state: "kept", keptFor: ["busy time", "days off"], choices: [choices[0]!] }))
    show()
    expect(await screen.findByText(/still holds busy time, days off/)).toBeTruthy()
  })

  it("says nothing when there is one owner account and nothing to explain", async () => {
    api.get.mockResolvedValue(view({ accountId: "ada", state: "merged", choices: [choices[0]!] }))
    show()
    await waitFor(() => expect(api.get).toHaveBeenCalled())
    expect(screen.queryByRole("combobox")).toBeNull()
  })

  it("shows the gateway's refusal", async () => {
    api.get.mockResolvedValue(view())
    api.set.mockRejectedValue(new Error("Only an active owner account can be the operator's"))
    const user = userEvent.setup()
    show()
    await user.click(await screen.findByRole("combobox", { name: "The operator's account" }))
    await user.click(await screen.findByRole("option", { name: "Bo" }))
    expect((await screen.findByRole("alert")).textContent).toContain("Only an active owner")
  })
})

describe("confirming which account is the operator's (call C79)", () => {
  const closing = {
    accountId: "ada", otherOwners: [{ id: "bo", displayName: "Bo" }],
    boards: [{ department: "personal", kind: "personal" as const, closesTo: "other-owners" as const }, { department: "design", kind: "private" as const, closesTo: "operator" as const }],
    browsers: [{ id: "d1", name: "Kitchen tablet", kind: "remote", lastSeenAt: "2026-12-10T10:00:00.000Z" }],
    connectors: [{ email: "phone@example.test" }],
    messaging: [{ id: "telegram", type: "telegram", answers: "42" }],
    chatsActingForNobody: 3, resetLinks: 1, ownBrowsers: [{ id: "d2", name: "Laptop", lastSeenAt: "2026-12-11T10:00:00.000Z" }],
    cannotStop: "This keeps things private between people who trust each other.",
  }
  const asAccount = (id: string) => ({ principal: { kind: "operator", user: { id, displayName: id } } })

  it("offers the button only to the account being confirmed, and lists what closes and to whom before it", async () => {
    auth.value = asAccount("ada")
    api.get.mockResolvedValue(view({ accountId: "ada", choice: "chosen", state: "merged", choices }))
    api.closing.mockResolvedValue(closing)
    const user = userEvent.setup()
    // What was read of who is kept from the operator's notes, which confirming changes.
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    client.setQueryData(["instruction-authors"], [])
    api.set.mockResolvedValue(view({ accountId: "ada", choice: "confirmed", state: "merged", confirmed: true, choices }))
    show(client)
    await user.click(await screen.findByRole("button", { name: /Confirm this is my account/ }))
    const list = await screen.findByTestId("closing-list")
    expect(list.textContent).toContain("Closes to Bo")
    expect(list.textContent).toContain("Kitchen tablet")
    expect(list.textContent).toContain("sign in on it with this account")
    expect(list.textContent).toContain("phone@example.test")
    expect(list.textContent).toContain("telegram (telegram) answers 42")
    expect(list.textContent).toContain("3 chats begun from a browser with no account")
    expect(list.textContent).toContain("The private board design, which another owner made private")
    expect(list.textContent).toContain("trust each other")
    expect(list.textContent).toContain("hundredfold operator-account recover")
    expect(api.set).not.toHaveBeenCalled()
    await user.click(screen.getByRole("button", { name: "Confirm: this is my account" }))
    await waitFor(() => expect(api.set).toHaveBeenCalledWith("ada", { confirm: true, signOutOthers: false }))
    await waitFor(() => expect(client.getQueryState(["instruction-authors"])?.isInvalidated).toBe(true))
  })

  it("has no confirm button for another owner account, whose own account is the only one it may choose", async () => {
    auth.value = asAccount("bo")
    api.get.mockResolvedValue(view({ accountId: "ada", choice: "chosen", state: "merged", choices }))
    show()
    await screen.findByRole("combobox", { name: "The operator's account" })
    expect(screen.queryByRole("button", { name: /Confirm this is my account/ })).toBeNull()
  })

  it("once confirmed says who the operator is, who chose it and when, and offers the other owner nothing to change", async () => {
    auth.value = asAccount("bo")
    api.get.mockResolvedValue(view({
      accountId: "ada", choice: "chosen", state: "merged", confirmed: true, confirmedAt: "2026-12-16T10:00:00.000Z", chosenBy: "user:ada", chosenAt: "2026-12-16T10:00:00.000Z", choices,
      events: [{ id: 1, at: "2026-12-16T10:00:00.000Z", kind: "confirmed", by: "user:ada", accountId: "ada", detail: null }],
    }))
    show()
    expect(await screen.findByText(/Ada is the operator\. You run the company as an owner/)).toBeTruthy()
    expect(screen.getByText(/Chosen by Ada/)).toBeTruthy()
    expect(screen.queryByRole("combobox")).toBeNull()
    expect(screen.queryByRole("button", { name: /Hand over|Share everything/ })).toBeNull()
    expect(screen.getByText(/Ada confirmed Ada/)).toBeTruthy()
  })

  it("lets the operator's own account hand over and share again, after a list or a sentence", async () => {
    auth.value = asAccount("ada")
    api.get.mockResolvedValue(view({ accountId: "ada", choice: "chosen", state: "merged", confirmed: true, confirmedAt: "2026-12-16T10:00:00.000Z", chosenBy: "user:ada", choices }))
    const user = userEvent.setup()
    show()
    await user.click(await screen.findByRole("button", { name: "Share everything again" }))
    expect(await screen.findByText(/Every owner account will read everything personal to you again/)).toBeTruthy()
    await user.click(screen.getByRole("button", { name: "Share everything" }))
    await waitFor(() => expect(api.set).toHaveBeenCalledWith(null, { share: true }))
  })

  it("says plainly when the confirmed account is no longer an owner and what to do", async () => {
    auth.value = asAccount("bo")
    api.get.mockResolvedValue(view({ accountId: null, choice: "lapsed", lapsed: true, confirmed: true, confirmedAt: "2026-12-16T10:00:00.000Z", choices }))
    show()
    expect(await screen.findByText(/stays closed to every owner account until someone on the gateway's machine runs/)).toBeTruthy()
  })
})
