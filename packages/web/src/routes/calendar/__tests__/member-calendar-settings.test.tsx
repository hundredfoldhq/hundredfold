import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { beforeEach, describe, expect, it, vi } from "vitest"
import type { GoogleStatusWire } from "@/lib/google-calendar-api"
import type { BoardRole } from "@/lib/accounts-api"

/** T080b: a member's own Google connection page: the operator's flow, in the same parts, with only what is theirs. */

let principal: { kind: "member"; user: { id: string; email: string; displayName: string }; boards: { department: string; role: BoardRole }[] }
vi.mock("@/routes/auth-provider", () => ({
  useAuthOptional: () => ({ principal, authState: { accountsEnabled: true, principal } }),
  useAuth: () => ({ principal, logout: vi.fn() }),
}))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }))

const calls = vi.hoisted(() => ({
  getCalendarSettings: vi.fn(),
  enableCalendar: vi.fn(),
  getGoogleStatus: vi.fn(),
  startGoogle: vi.fn(),
  finishGoogle: vi.fn(),
  patchGoogle: vi.fn(),
  syncGoogle: vi.fn(),
  disconnectGoogle: vi.fn(),
  getDepartments: vi.fn(),
}))
vi.mock("@/lib/google-calendar-api", () => calls)
// The operator's list of every board is not a member's to read: this must stay unasked.
vi.mock("@/lib/api", () => ({ api: { getDepartments: calls.getDepartments } }))
vi.mock("@/lib/accounts-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/accounts-api")>()),
  accountsApi: {
    listMemberBoards: vi.fn().mockResolvedValue([
      { department: "ops", role: "collaborator", prefix: "OPS", displayName: "Operations" },
      { department: "design", role: "viewer", prefix: "DES" },
      { department: "home", role: "owner", prefix: "HOM" },
    ]),
  },
}))

import MemberCalendarSettings from "../member-calendar-settings"

const DISCONNECTED: GoogleStatusWire = {
  connected: false, status: null, lastSyncAt: null, lastError: null, readCalendars: [], hideTitles: false, todoRules: {}, clientConfigured: true,
}
const CONNECTED: GoogleStatusWire = {
  connected: true, account: "mia@example.com", status: "ok", lastSyncAt: "2026-01-05T10:00:00.000Z", lastError: null,
  calendars: [{ id: "main", name: "Work", primary: true, owned: true }], readCalendars: [{ id: "main", name: "Work" }],
  hideTitles: false, todoRules: {}, clientConfigured: true,
}

function show(status: GoogleStatusWire) {
  calls.getCalendarSettings.mockResolvedValue({ owner: "user:me", enabled: true })
  calls.getGoogleStatus.mockResolvedValue(status)
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter><MemberCalendarSettings /></MemoryRouter>
    </QueryClientProvider>,
  )
}

beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
  vi.clearAllMocks()
  principal = {
    kind: "member", user: { id: "me", email: "me@example.test", displayName: "Mia" },
    boards: [{ department: "ops", role: "collaborator" }, { department: "design", role: "viewer" }, { department: "home", role: "owner" }],
  }
  for (const call of [calls.finishGoogle, calls.patchGoogle, calls.syncGoogle, calls.disconnectGoogle]) call.mockResolvedValue({})
})

describe("a member's calendar settings", () => {
  it("connects by opening Google and pasting the address back, as the operator does", async () => {
    calls.startGoogle.mockResolvedValue({ authUrl: "https://accounts.example/consent", state: "s-1" })
    show(DISCONNECTED)

    fireEvent.click(await screen.findByRole("button", { name: "Connect Google" }))
    expect((await screen.findByRole("link", { name: "Open Google" })).getAttribute("href")).toBe("https://accounts.example/consent")
    expect(screen.getByText(/app is unverified/).textContent).toMatch(/it is this instance's app, set up by its owner\.$/)
    fireEvent.change(screen.getByRole("textbox", { name: "Address from the browser bar" }), { target: { value: "http://127.0.0.1/cb?code=c&state=s-1" } })
    fireEvent.click(screen.getByRole("button", { name: "Connect" }))

    await waitFor(() => expect(calls.finishGoogle).toHaveBeenCalledWith("s-1", "http://127.0.0.1/cb?code=c&state=s-1"))
  })

  it("says the operator has to set Google up when it is not, and offers no client to enter", async () => {
    show({ ...DISCONNECTED, clientConfigured: false })

    expect((await screen.findByText(/operator of this instance needs to set up Google first/)).textContent).toBeTruthy()
    expect(screen.queryByRole("button", { name: "Connect Google" })).toBeNull()
    expect(screen.queryByText("Google OAuth client")).toBeNull()
    expect(screen.queryByLabelText("Client ID")).toBeNull()
    expect(screen.queryByLabelText("Client secret")).toBeNull()
  })

  it("shows the account and its calendars, syncs on request and disconnects", async () => {
    show(CONNECTED)

    expect(await screen.findByText("mia@example.com")).toBeTruthy()
    expect(screen.getAllByText("Work").length).toBeGreaterThan(0)
    fireEvent.click(screen.getByRole("button", { name: "Sync now" }))
    await waitFor(() => expect(calls.syncGoogle).toHaveBeenCalled())
    fireEvent.click(screen.getByRole("button", { name: "Disconnect" }))
    expect(await screen.findByRole("dialog")).toBeTruthy()
  })

  it("shows a failing sync in the member's own status", async () => {
    show({ ...CONNECTED, status: "error", lastError: "Google is unavailable" })

    expect((await screen.findByRole("alert")).textContent).toContain("Google is unavailable")
    expect(screen.getByText("Sync failing")).toBeTruthy()
  })

  it("offers Todos only the boards the member may write to, by their names, and never asks for every board", async () => {
    show(CONNECTED)

    const choice = await screen.findByRole("combobox", { name: "New Todos go to" })
    const options = within(choice).getAllByRole("option").map((option) => option.textContent)
    expect(options).toEqual(expect.arrayContaining(["My personal board", "Operations", "Home"]))
    // The board they only view is not one their Todos can be put on.
    expect(options).not.toContain("design")
    expect(options).not.toContain("Design")
    expect(calls.getDepartments).not.toHaveBeenCalled()
    fireEvent.change(choice, { target: { value: "ops" } })
    await waitFor(() => expect(calls.patchGoogle).toHaveBeenCalledWith({ todoRules: { calendars: [], titleTag: null, board: "ops" } }))
  })
})
