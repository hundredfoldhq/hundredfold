import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, waitFor } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { OperatorAccountWire } from "@/lib/calendar-api"
import { OperatorAccountSection } from "../calendar/operator-account"

const api = vi.hoisted(() => ({ get: vi.fn(), set: vi.fn() }))
vi.mock("@/lib/calendar-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/calendar-api")>()),
  getOperatorAccount: api.get,
  setOperatorAccount: api.set,
}))

const choices = [{ id: "ada", displayName: "Ada" }, { id: "bo", displayName: "Bo" }]
const view = (patch: Partial<OperatorAccountWire> = {}): OperatorAccountWire => ({ accountId: null, lapsed: false, state: "unset", keptFor: [], choices, ...patch })

function show() {
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><OperatorAccountSection asked /></QueryClientProvider>)
}

beforeEach(() => vi.clearAllMocks())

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
    expect(screen.getByText(/turns on the Operator's calendar, which is shared and which employees can read/)).toBeTruthy()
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
    await user.click(await screen.findByRole("option", { name: "Nobody yet" }))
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
