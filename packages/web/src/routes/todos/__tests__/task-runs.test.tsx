import { QueryClient, QueryClientProvider } from "@tanstack/react-query"
import { render, renderHook, screen } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import { describe, expect, it, vi } from "vitest"
import type { WorkItemDetailWire, WorkItemFullWire, WorkItemRunWire } from "@/lib/api"
import type { SessionDirectoryEntryWire } from "@/lib/session-tree-api"
import { event, run } from "./fixtures/task-wire"

/* The run ledger's read surface, inside Activity (the Todo's history): each
 * attempt is ONE card naming who worked on it and how it ended ("Mason
 * worked on this", a Completed pill), with the handoff a reviewer reads under it, and
 * never a number ("Run 2"). An OPEN attempt reads as in flight instead of
 * borrowing an outcome it never reported, a Todo nobody has attempted shows no
 * run lines, and the lines sort oldest first among the field changes. */

vi.mock("@/routes/settings-provider", () => ({ useSettings: () => ({ settings: { operatorEmoji: null, employeeOverrides: {} } }) }))
vi.mock("@/routes/providers", () => ({ useTheme: () => ({ theme: "dark" }) }))

import { HistorySection, useHistory } from "../task-page/history"
import { SessionDirectoryProvider } from "../task-page/session-ref"

const SETTLED_LABELS = ["Completed", "Blocked", "Failed", "Timed out", "Abandoned", "Rate limited"]

const item = { id: "TSK-12", createdAt: "2026-07-20T08:00:00.000Z", createdBy: "operator" } as WorkItemFullWire

const mason = { name: "mason", displayName: "Mason" } as never
const directory: Record<string, SessionDirectoryEntryWire> = {
  "session-wir_1": { id: "session-wir_1", employee: "mason", status: "idle", title: null, archived: false, missing: false },
}

function renderHistory(runs: WorkItemRunWire[], extra: Partial<WorkItemDetailWire> = {}) {
  const detail = { workItem: item, spendUsd: 0, events: [], runs, ...extra } as unknown as WorkItemDetailWire
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } })
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <SessionDirectoryProvider directory={directory}>{children}</SessionDirectoryProvider>
      </MemoryRouter>
    </QueryClientProvider>
  )
  const { result } = renderHook(() => useHistory(detail), { wrapper })
  render(<HistorySection feed={result.current} byName={new Map([["mason", mason]])} isDark />, { wrapper })
  return screen.getByTestId("task-activity")
}

describe("run attempts in the history", () => {
  it("reads each settled attempt as one card, who worked on it and the outcome, with its handoff", () => {
    const activity = renderHistory([
      run("wir_000000000001", {
        outcome: "crashed",
        summary: "Fell over installing the toolchain",
        error: "The session running this attempt is gone.",
        handoff: { retryNotes: "Pin the toolchain before installing." },
      }),
      run("wir_1", {
        startedAt: "2026-07-22T09:00:00.000Z",
        endedAt: "2026-07-22T09:40:00.000Z",
        summary: "Guest checkout shipped",
        handoff: {
          changedFiles: ["src/checkout/session.ts", "src/checkout/session.test.ts"],
          verification: "Unit suite green",
          residualRisk: "The refund path is still untested.",
        },
      }),
    ])

    // A session the directory does not name is "A session", never a raw id.
    const crashed = screen.getByTestId("run-wir_000000000001")
    expect(crashed.textContent).toContain("A session worked on this")
    expect(crashed.textContent).toContain("Failed")
    const crashedHandoff = screen.getByTestId("run-handoff-wir_000000000001")
    expect(crashedHandoff.textContent).toContain("Fell over installing the toolchain")
    expect(crashedHandoff.textContent).toContain("Pin the toolchain before installing.")
    expect(crashedHandoff.textContent).toContain("The session running this attempt is gone.")

    expect(screen.getByTestId("run-wir_1").textContent).toMatch(/Mason worked on this.*Completed/)
    const handoff = screen.getByTestId("run-handoff-wir_1")
    expect(handoff.textContent).toContain("Guest checkout shipped")
    expect(handoff.textContent).toContain("src/checkout/session.ts")
    expect(handoff.textContent).toContain("src/checkout/session.test.ts")
    expect(handoff.textContent).toContain("Unit suite green")
    expect(handoff.textContent).toContain("The refund path is still untested.")
    // Nothing was reported for retry notes, so the line stays silent about it.
    expect(handoff.textContent).not.toContain("Retry notes")

    // One line per attempt, oldest first, and never numbered.
    const lines = [...activity.querySelectorAll('[data-testid^="run-wir"]')].map((line) => line.getAttribute("data-testid"))
    expect(lines).toEqual(["run-wir_000000000001", "run-wir_1"])
    expect(activity.textContent).not.toMatch(/Run \d|Run started/)
  })

  it("reads a run closed by a detach as the operator's choice, not a failure", () => {
    renderHistory([run("wir_000000000009", { outcome: "abandoned", error: "detached" })])
    const line = screen.getByTestId("run-wir_000000000009")
    expect(line.textContent).toContain("Detached")
    expect(line.textContent).not.toContain("Abandoned")
    expect(screen.queryByTestId("run-handoff-wir_000000000009")).toBeNull()
  })

  it("keeps no heading of its own: the tab names it", () => {
    const activity = renderHistory([run("wir_1")])
    expect([...activity.querySelectorAll("h2,h3,h4")].map((node) => node.textContent)).not.toContain("Runs")
    expect([...activity.querySelectorAll("div")].some((node) => node.textContent === "Activity")).toBe(false)
  })

  it("reads an open attempt as one in-flight card and never gives it a settled outcome", () => {
    renderHistory([run("wir_1", { endedAt: null, outcome: null })])

    const line = screen.getByTestId("run-wir_1")
    expect(line.textContent).toMatch(/Mason is working on this.*Running/)
    for (const label of SETTLED_LABELS) expect(line.textContent).not.toContain(label)
    // Nothing was handed off yet either: an open attempt has reported nothing.
    expect(screen.queryByTestId("run-handoff-wir_1")).toBeNull()
  })

  it("shows the history with no run lines when nothing has been attempted", () => {
    const activity = renderHistory([], { events: [event("e1", "created", "2026-07-20T08:00:00.000Z", { actor: "human" })] })

    expect(activity.querySelectorAll('[data-testid^="run-"]').length).toBe(0)
    expect(activity.textContent).toContain("You created this Todo")
    expect(activity.textContent).not.toContain("No runs")
  })

  it("places an attempt among the field changes by when it settled", () => {
    renderHistory([run("wir_1", { startedAt: "2026-07-22T08:00:00.000Z", endedAt: "2026-07-22T08:40:00.000Z" })], {
      events: [
        event("e1", "label_changed", "2026-07-22T08:20:00.000Z"),
        event("e2", "label_changed", "2026-07-22T09:00:00.000Z"),
      ],
    })

    const during = screen.getByTestId("whisper-e1")
    const line = screen.getByTestId("run-wir_1")
    const after = screen.getByTestId("whisper-e2")
    expect(during.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(line.compareDocumentPosition(after) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})
