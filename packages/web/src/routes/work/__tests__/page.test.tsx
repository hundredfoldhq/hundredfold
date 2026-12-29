import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { MemoryRouter } from "react-router-dom"
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest"
import type { ReactNode } from "react"
import { sessionPath } from "@/components/chat/chat-route-helpers"
import type { WorkGrants } from "@/lib/api-work-grants"
import { sampleHistory, sampleWorkGrants } from "./sample"

/** The Work page over sample replies in the contract's shape. */

const reads = vi.hoisted(() => ({ getWorkGrants: vi.fn(), getWorkHistory: vi.fn(), cancelGrant: vi.fn() }))

vi.mock("@/lib/api-work-grants", async (importOriginal) => ({ ...(await importOriginal<typeof import("@/lib/api-work-grants")>()), ...reads }))
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: ReactNode }) => <>{children}</> }))
const org = vi.hoisted(() => ({ data: { employees: [{ name: "kavya", displayName: "Kavya" }, { name: "bram", displayName: "Bram" }, { name: "lena", displayName: "Lena" }, { name: "elio", displayName: "Elio" }, { name: "tomas", displayName: "Tomas" }] } }))
vi.mock("@/hooks/use-employees", () => ({ useOrg: () => org }))
vi.mock("@/components/ui/employee-avatar", () => ({ EmployeeAvatar: () => null }))

import WorkPage from "../page"

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {}
})

const NOW = Date.now()

function serve(change: (data: WorkGrants) => void = () => {}) {
  const data = sampleWorkGrants(NOW)
  change(data)
  reads.getWorkGrants.mockResolvedValue(data)
  reads.getWorkHistory.mockImplementation((range: "1h" | "24h" | "7d") => Promise.resolve(sampleHistory(range, NOW)))
}

async function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  const view = render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <WorkPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  await screen.findByRole("region", { name: "atlas-1" })
  await waitFor(() => expect(view.container.querySelector("[data-testid='counts-chart']")).not.toBeNull())
  return view
}

const host = (name: string) => screen.getByRole("region", { name })
/** The row in the line: the same grant is a bar on the chart too. */
const inLine = (name: string) => within(host("atlas-1")).getByRole("list", { name: "Waiting grants, in line" }).querySelector<HTMLElement>(`[data-grant='atlas-1/${name}']`)!

beforeEach(() => {
  vi.clearAllMocks()
  reads.cancelGrant.mockResolvedValue({ ok: true })
  serve()
})

describe("the Work page", () => {
  it("draws each machine's CPU split four ways with running and waiting grants on the same hour", async () => {
    await renderPage()
    const atlas = host("atlas-1")
    const parts = new Set([...atlas.querySelectorAll("path[data-part]")].map((path) => path.getAttribute("data-part")))
    expect([...parts]).toEqual(["grants", "sessions", "containers", "other"])
    expect(atlas.querySelector("path[data-count='running']")).not.toBeNull()
    expect(atlas.querySelector("path[data-count='waiting']")).not.toBeNull()
    expect(within(atlas).getByRole("list", { name: "Running grants" }).children).toHaveLength(4)
    expect(within(atlas).getByRole("list", { name: "Waiting grants, in line" }).children).toHaveLength(4)
    expect(within(atlas).getByText("32 of 32 grant CPUs are held")).toBeTruthy()
    expect(screen.getByTestId("work-summary").textContent).toContain("5 running5 waitingAgent sessions use 12.8 of 15 CPUs")
  })

  it("shows a stretch with no reading as a gap, never as a line at zero", async () => {
    await renderPage()
    const chart = within(host("atlas-1")).getByRole("slider", { name: /atlas-1 CPU/ })
    expect(chart.querySelectorAll("[data-gap]")).toHaveLength(1)
    expect(chart.getAttribute("aria-label")).toMatch(/No reading from .+ to .+/)
    // Two runs of samples, so two shapes per part, with nothing joining them.
    expect(chart.querySelectorAll("path[data-part='grants']")).toHaveLength(2)
  })

  it("reads a sample out from the keyboard", async () => {
    await renderPage()
    const chart = within(host("atlas-1")).getByRole("slider", { name: /atlas-1 CPU/ })
    fireEvent.focus(chart)
    const latest = chart.getAttribute("aria-valuetext")
    expect(latest).toMatch(/Grants [\d.]+, Agent sessions [\d.]+, Containers [\d.]+, Everything else [\d.]+ CPUs/)
    fireEvent.keyDown(chart, { key: "Home" })
    expect(chart.getAttribute("aria-valuenow")).toBe("0")
    expect(chart.getAttribute("aria-valuetext")).not.toBe(latest)
  })

  it("makes the grant bars one tab stop that the arrows move along", async () => {
    await renderPage()
    const bars = [...host("atlas-1").querySelectorAll<HTMLElement>("[data-bar]")]
    expect(bars.filter((bar) => bar.tabIndex === 0)).toHaveLength(1)
    const last = bars[bars.length - 1]!
    last.focus()
    fireEvent.keyDown(last, { key: "ArrowLeft" })
    expect(document.activeElement).toBe(bars[bars.length - 2])
  })

  it("says a command host is asked, not enforced, and draws no CPU for it", async () => {
    await renderPage()
    const pool = host("remote-pool")
    expect(within(pool).getByText("Asked, not enforced")).toBeTruthy()
    expect(within(pool).getByTestId("not-measured")).toBeTruthy()
    expect(pool.querySelector("[data-testid='cpu-chart']")).toBeNull()
    expect(within(pool).queryByText("Enforced")).toBeNull()
  })

  it("says how much work waits for a CPU, and nothing where the machine does not report it", async () => {
    serve((data) => Object.assign(data.hosts[1]!.now!, { waiting: null }))
    await renderPage()
    expect(within(host("atlas-1")).getByText("Low \u00b7 1%")).toBeTruthy()
    expect(within(host("atlas-2")).queryByText("Waiting for CPU")).toBeNull()
  })

  it("says why a grant typed by hand may not be here yet", async () => {
    await renderPage()
    expect(screen.getByText("A grant typed by hand on an idle machine shows once an agent session next runs there.")).toBeTruthy()
  })

  it("says whether containers are limited", async () => {
    await renderPage()
    expect(within(host("atlas-1")).getByText("Containers share 12 CPUs")).toBeTruthy()
    expect(within(host("atlas-2")).getByText(/^Not limited/)).toBeTruthy()
  })

  it("never shows a host that is not working as enforced, and says why", async () => {
    serve((data) => Object.assign(data.hosts[1]!, { state: "not-working", reason: "Lingering is off for this user." }))
    await renderPage()
    const small = host("atlas-2")
    expect(within(small).queryByText("Enforced")).toBeNull()
    expect(within(small).getByText("Not working")).toBeTruthy()
    expect(within(small).getAllByText(/Lingering is off for this user\./).length).toBeGreaterThan(0)
  })

  it("gives no current figure for a host that cannot be reached", async () => {
    serve((data) => Object.assign(data.hosts[0]!, { state: "unreachable", reason: "The machine did not answer." }))
    await renderPage()
    const atlas = host("atlas-1")
    expect(within(atlas).getByText("No reading", { selector: "dd" })).toBeTruthy()
    expect(within(atlas).queryByText("CPU now")).toBeNull()
  })

  it("labels another gateway's grant and a person's", async () => {
    await renderPage()
    const waiting = within(host("atlas-1")).getByRole("list", { name: "Waiting grants, in line" })
    expect(within(waiting).getByRole("button", { name: /cargo build -p web.*Another gateway/s })).toBeTruthy()
    // The gateway marks a person's grant as not its own too; no gateway asked for it.
    expect(within(waiting).getByRole("button", { name: /pnpm build.*A person/s }).textContent).not.toContain("Another gateway")
  })

  it("opens a grant with its agent, Todo, CPUs, state, times and session", async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.click(within(host("atlas-1")).getByRole("button", { name: /pnpm test --filter api.*Running 12m/s }))
    const detail = screen.getByRole("region", { name: "Grant details" })
    expect(within(detail).getByRole("heading", { name: "pnpm test --filter api" })).toBe(document.activeElement)
    expect(within(detail).getByText("Kavya")).toBeTruthy()
    expect(within(detail).getByRole("link", { name: "PLT-214" }).getAttribute("href")).toBe("/todos/PLT-214")
    expect(within(detail).getByText("8 of 32 set aside, held by the machine")).toBeTruthy()
    expect(within(detail).getByText("Running")).toBeTruthy()
    expect(within(detail).getByText(/after 6m/)).toBeTruthy()
    expect(within(detail).getByRole("link", { name: "Open the session" }).getAttribute("href")).toBe(sessionPath("session-4821"))
    await user.keyboard("{Escape}")
    expect(screen.queryByRole("region", { name: "Grant details" })).toBeNull()
  })

  it("offers no session link for a grant that is not this gateway's", async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.click(inLine("4827aa08"))
    const detail = screen.getByRole("region", { name: "Grant details" })
    expect(within(detail).queryByRole("link", { name: "Open the session" })).toBeNull()
    expect(within(detail).queryByRole("link", { name: "SUP-79" })).toBeNull()
    expect(within(detail).queryByText("Session")).toBeNull()
  })

  it("cancels only after being asked twice, and says when the gateway refuses", async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.click(inLine("4824aa06"))
    const detail = screen.getByRole("region", { name: "Grant details" })
    await user.click(within(detail).getByRole("button", { name: "Withdraw request" }))
    expect(reads.cancelGrant).not.toHaveBeenCalled()
    reads.cancelGrant.mockRejectedValueOnce(new Error("that grant has already ended"))
    await user.click(within(detail).getByRole("button", { name: "Withdraw request" }))
    expect(reads.cancelGrant).toHaveBeenCalledWith("atlas-1", "4824aa06")
    expect((await within(detail).findByRole("alert")).textContent).toContain("that grant has already ended")
    await user.click(within(detail).getByRole("button", { name: "Withdraw request" }))
    expect((await within(detail).findByRole("status")).textContent).toContain("Cancel sent")
  })

  it("lists over an hour only what has ended, since the rest is listed above", async () => {
    await renderPage()
    const ended = within(host("atlas-1")).getByRole("region", { name: "Ended in the last hour" })
    expect(ended.textContent).toContain("Finished")
    expect(ended.textContent).not.toContain("Running")
  })

  it("names what held the most CPU time over the day, so the busy host can be traced to its cause", async () => {
    const user = userEvent.setup()
    await renderPage()
    await user.click(screen.getByRole("radio", { name: "24 h" }))
    const atlas = await screen.findByRole("region", { name: "atlas-1" })
    const heavy = await within(atlas).findByRole("region", { name: "Most CPU time, last 24 hours" })
    expect(within(heavy).getAllByRole("button")[0]!.textContent).toContain("cargo test --workspace")
    expect(within(heavy).getAllByRole("button")[0]!.textContent).toContain("Bram")
    expect(within(atlas).getByText("Average, last 24 hours")).toBeTruthy()
    expect(reads.getWorkHistory).toHaveBeenCalledWith("24h", expect.anything())
  })

  it("says the feature is off and where to turn it on", async () => {
    serve((data) => Object.assign(data, { enabled: false, hosts: [] }))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><MemoryRouter><WorkPage /></MemoryRouter></QueryClientProvider>)
    expect(await screen.findByText(/Work grants are off/)).toBeTruthy()
    expect(screen.getByRole("link", { name: "Open Work settings" }).getAttribute("href")).toBe("/settings/work")
  })

  it("says when the gateway could not be read", async () => {
    reads.getWorkGrants.mockRejectedValue(new Error("gateway said no"))
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(<QueryClientProvider client={client}><MemoryRouter><WorkPage /></MemoryRouter></QueryClientProvider>)
    expect((await screen.findAllByRole("alert"))[0]!.textContent).toContain("gateway said no")
  })
})
