import "@/test/preload-menus"
import "@/test/preload-dialogs"
import type { ReactNode } from "react"
import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, screen, within } from "@testing-library/react"
import userEvent from "@testing-library/user-event"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it, vi } from "vitest"

/* The cron page's Jobs / Week lens is the app's in-page tabs (research R4), not a row of its own. */

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  const job = { id: "nightly", name: "Nightly digest", enabled: true, schedule: "0 2 * * *", timezone: "UTC", employee: "assistant" }
  return {
    ...actual,
    api: { ...actual.api, getCronJobs: vi.fn(async () => [job]), getOrg: vi.fn(async () => ({ employees: [] })) },
  }
})
vi.mock("@/components/page-layout", () => ({ PageLayout: ({ children }: { children: ReactNode }) => <>{children}</> }))
vi.mock("@/components/shell/page-scaffold", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/components/shell/page-scaffold")>()),
  PageScaffold: ({ header, children }: { header?: ReactNode; children: ReactNode }) => <>{header}{children}</>,
}))
vi.mock("@/components/crons/weekly-schedule", () => ({ WeeklySchedule: () => <p>Weekly schedule</p> }))

import CronPage from "../page"

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <CronPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

describe("the cron page's lens", () => {
  it("is the app's tabs: Jobs and Week, each showing its own panel", async () => {
    renderPage()
    const list = screen.getByRole("tablist")
    expect(list.getAttribute("data-slot")).toBe("tabs-list")
    const jobs = within(list).getByRole("tab", { name: /Jobs/ })
    expect(jobs.getAttribute("aria-selected")).toBe("true")
    expect(await within(screen.getByRole("tabpanel")).findByText("Nightly digest")).toBeTruthy()

    await userEvent.click(within(list).getByRole("tab", { name: "Week" }))
    expect(within(list).getByRole("tab", { name: "Week" }).getAttribute("aria-selected")).toBe("true")
    expect(within(screen.getByRole("tabpanel")).getByText("Weekly schedule")).toBeTruthy()
  })
})

describe("a switched-off job's row", () => {
  it("says it is off in ink that still reads at AA, not by fading the text", async () => {
    const { CronRow } = await import("../page")
    const job = { id: "nightly", name: "Nightly digest", enabled: false, schedule: "0 2 * * *", timezone: "UTC", employee: "assistant" }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    render(
      <QueryClientProvider client={client}>
        <MemoryRouter>
          <CronRow job={job as never} now={new Date()} onToggle={vi.fn()} onOpen={vi.fn()} />
        </MemoryRouter>
      </QueryClientProvider>,
    )
    const name = screen.getByText("Nightly digest")
    for (let node: HTMLElement | null = name; node && node.dataset.testid !== "cron-row-nightly"; node = node.parentElement) {
      expect(node.style.opacity, "no faded ancestor").toBe("")
    }
    expect(name.className).toContain("text-[var(--text-tertiary)]")
  })
})
