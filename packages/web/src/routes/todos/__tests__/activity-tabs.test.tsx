import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { fireEvent, render, screen, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it, vi } from "vitest"
import type { LinkedSessionWire, WorkItemDetailWire, WorkItemFullWire } from "@/lib/api"
import type { SessionDirectoryEntryWire } from "@/lib/session-tree-api"
import { comment, event, run } from "./fixtures/task-wire"

/* The Activity tab as rendered: the four filters, the day headings, and a
 * group opening and closing. */

vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { operatorEmoji: null, employeeOverrides: {} } }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))

import { HistorySection, useHistory } from "../task-page/history"
import { SessionDirectoryProvider } from "../task-page/session-ref"

const directory: Record<string, SessionDirectoryEntryWire> = {
  s1: { id: "s1", employee: "mason", status: "idle", title: "Checkout work", archived: false, missing: false },
}
const today = (minute: number) => new Date(new Date().setHours(0, minute, 0, 0)).toISOString()

const detail = {
  workItem: { id: "TSK-12", createdAt: today(0), createdBy: "operator" } as WorkItemFullWire,
  spendUsd: 0,
  events: [
    event("e1", "created", today(1)),
    event("e2", "label_changed", today(2)),
    event("e3", "session_linked", today(3), { detail: { sessionId: "s1" } }),
  ],
  runs: [run("r1", { sessionId: "s1", endedAt: today(4), summary: "Guest checkout shipped" })],
  comments: { comments: [comment("c1", "First", today(5)), comment("c2", "Second", today(6), { author: "ada" })], total: 2 },
} as unknown as WorkItemDetailWire

const byName = new Map([["mason", { name: "mason", displayName: "Mason" } as never]])

function Tab({ of = detail }: { of?: WorkItemDetailWire }) {
  const feed = useHistory(of, [{ id: "s1" } as LinkedSessionWire])
  return <HistorySection feed={feed} byName={byName} isDark />
}

function renderTab(of?: WorkItemDetailWire) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SessionDirectoryProvider directory={directory}><Tab of={of} /></SessionDirectoryProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return screen.getByTestId("task-activity")
}

const choose = (name: string) => fireEvent.click(within(screen.getByRole("group", { name: "Filter activity" })).getByRole("button", { name }))
const has = (testId: string) => screen.queryByTestId(testId) !== null
const present = () => ["feed-group-e1", "whisper-e3", "run-r1", "feed-group-c1"].filter(has)

describe("the Activity filters", () => {
  it("opens on All, under a day heading, with everything", () => {
    const tab = renderTab()
    expect(within(tab).getByRole("button", { name: "All" }).getAttribute("aria-pressed")).toBe("true")
    expect(within(tab).getByRole("heading", { name: "Today" })).toBeTruthy()
    expect(present()).toEqual(["feed-group-e1", "whisper-e3", "run-r1", "feed-group-c1"])
  })

  it("History shows the field changes, open, and the links", () => {
    renderTab()
    choose("History")
    expect(present()).toEqual(["feed-group-e1", "whisper-e3"])
    expect(has("whisper-e1") && has("whisper-e2")).toBe(true)
    expect(within(screen.getByTestId("whisper-e3")).getByTestId("session-link-s1").textContent).toBe("Mason")
  })

  it("Runs shows each run as a card", () => {
    renderTab()
    choose("Runs")
    expect(present()).toEqual(["run-r1"])
    const card = screen.getByTestId("run-r1")
    expect(card.textContent).toMatch(/Mason worked on this.*Completed/)
    expect(card.textContent).toContain("Guest checkout shipped")
    expect(within(card).getByTestId("session-chip-s1")).toBeTruthy()
  })

  it("Sessions shows the linked sessions", () => {
    renderTab()
    choose("Sessions")
    expect(present()).toEqual(["whisper-e3"])
  })
})

describe("a group", () => {
  it("expands to flat rows and collapses again", () => {
    renderTab()
    const toggle = within(screen.getByTestId("feed-group-e1")).getByRole("button", { name: /2 field changes/ })
    expect(toggle.textContent).toContain("created, labels")
    expect(toggle.getAttribute("aria-expanded")).toBe("false")
    expect(has("whisper-e1")).toBe(false)
    fireEvent.click(toggle)
    expect(toggle.getAttribute("aria-expanded")).toBe("true")
    expect(has("whisper-e1") && has("whisper-e2")).toBe(true)
    fireEvent.click(toggle)
    expect(has("whisper-e1")).toBe(false)
  })

  it("names who commented, and opens to each comment", () => {
    renderTab()
    const toggle = within(screen.getByTestId("feed-group-c1")).getByRole("button", { name: /2 comments/ })
    expect(toggle.textContent).toContain("Mason")
    expect(toggle.textContent).toContain("ada")
    fireEvent.click(toggle)
    expect(screen.getByTestId("feed-comment-c1").textContent).toContain("First")
    expect(screen.getByTestId("feed-comment-c2").textContent).toContain("Second")
  })

  it("names a session author as text, so the toggle holds no second button", () => {
    renderTab({ ...detail, comments: { comments: [comment("c1", "```ts\n```\n## **Pass.** see [the PR](https://x.test/1)", today(5), { author: "session:s1" }), comment("c2", "Second", today(6))], total: 2 } })
    const toggle = within(screen.getByTestId("feed-group-c1")).getByRole("button", { name: /2 comments/ })
    expect(toggle.textContent).toContain("Mason")
    expect(toggle.querySelector("button")).toBeNull()
    fireEvent.click(toggle)
    expect(screen.getByTestId("feed-comment-c1").textContent).toContain("Pass. see the PR")
    expect(screen.getByTestId("feed-comment-c1").textContent).not.toMatch(/[#*`\]]/)
  })
})
