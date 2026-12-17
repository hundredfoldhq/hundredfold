/**
 * Engines page — client render is sanitary.
 *
 * Even if a snapshot arrives carrying a raw parser diagnostic or sensitive
 * payload fragment in its `error` field, the page must render only fixed,
 * operator-safe copy: no marker, parser position, or exception text in the
 * DOM text OR in any ARIA / title attribute.
 */
import { describe, it, expect, vi } from "vitest"
import { fireEvent, render } from "@testing-library/react"
import type { EngineLimitsResponse } from "@/lib/api"

vi.mock("@/components/page-layout", () => ({
  PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))

let state: {
  data: EngineLimitsResponse | null
  phase: "loading" | "ready"
  refreshing: boolean
  error: string | null
  now: number
  refresh: () => void
  forceRefresh?: () => void
}
vi.mock("../use-engine-limits", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../use-engine-limits")>()
  return { ...actual, useEngineLimits: () => state }
})

import LimitsPage from "../page"

const MARKER = "SENSITIVE-SNAPSHOT-MARKER-a1b2c3"
const DIAGNOSTICS = ["position", "Unexpected", "Expected", "in JSON", "SyntaxError", MARKER]

describe("LimitsPage — no raw diagnostics in DOM/ARIA", () => {
  it("renders fixed copy even when snapshot.error carries raw parser/payload text", () => {
    const now = Date.now()
    state = {
      phase: "ready",
      refreshing: false,
      error: null,
      now,
      refresh: () => {},
      data: {
        generatedAt: new Date(now).toISOString(),
        default: "claude",
        engines: {
          // preserved-degraded: has windows + a raw error string
          claude: {
            name: "claude", available: true, status: "snapshot", source: "x",
            refreshedAt: new Date(now - 60_000).toISOString(), models: [],
            windows: [{ name: "5h", usedPercent: 42 }],
            error: `${MARKER} Unexpected token at position 2 in JSON`,
          },
          // hard error: no windows, raw error string
          codex: {
            name: "codex", available: true, status: "error", source: "x",
            refreshedAt: new Date(now).toISOString(), models: [],
            error: `${MARKER} SyntaxError: Unexpected end of JSON input at position 7`,
          },
        },
      },
    }

    const { container } = render(<LimitsPage />)
    const html = container.innerHTML // includes text AND aria-label/title attributes
    for (const diag of DIAGNOSTICS) {
      expect(html).not.toContain(diag)
    }
    // Sanity: the fixed last-known annotation is actually shown.
    expect(container.textContent).toMatch(/last-known/i)
  })
})

describe("LimitsPage — readings that are late", () => {
  const claude = (over: Record<string, unknown> = {}) => ({
    name: "claude", available: true, status: "live" as const, source: "x",
    refreshedAt: new Date(Date.now() - 10 * 60_000).toISOString(), models: [],
    windows: [{ name: "5h", usedPercent: 42 }], ...over,
  })
  const ready = (data: EngineLimitsResponse, forceRefresh = () => {}) => {
    state = { phase: "ready", refreshing: false, error: null, now: Date.now(), refresh: () => {}, forceRefresh, data }
  }

  it("shows a loading card per unread engine and a loading row per unread host, beside what has been read", () => {
    ready({
      generatedAt: new Date().toISOString(), default: "claude", refreshing: true, loginsPending: ["buildbox"], logins: [],
      engines: { claude: claude(), codex: { ...claude({ name: "codex", windows: undefined }), status: "static" as const, pending: true as const } },
    })
    const view = render(<LimitsPage />)
    expect(view.getAllByTestId("engine-card")).toHaveLength(2)
    expect(view.getByTestId("card-pending")).toBeTruthy()
    expect(view.getByText("42%")).toBeTruthy()
    expect(view.getByTestId("login-pending").textContent).toContain("buildbox")
    expect(view.getByRole("button", { name: "Refresh engine limits" }).getAttribute("aria-busy")).toBe("true")
  })

  it("keeps the figures of a late card and says they are out of date, and why", () => {
    ready({
      generatedAt: new Date().toISOString(), default: "claude",
      engines: { claude: claude({ outOfDate: "Still reading: the engine is slow to answer." }) },
      logins: [{
        key: "codex@buildbox", engine: "codex", account: "codex", host: "buildbox", location: "remote", auth: "oauth",
        state: "ok", checkedAt: new Date().toISOString(), detail: "Signed in.", renew: "",
        outOfDate: "The host did not answer; this is its last reading.",
      }],
    })
    const view = render(<LimitsPage />)
    const card = view.getByTestId("engine-card")
    expect(card.textContent).toContain("42%")
    expect(card.textContent).toContain("Out of date · 10m ago")
    expect(card.textContent).toContain("Still reading: the engine is slow to answer.")
    expect(view.getByTestId("login-row").textContent).toContain("The host did not answer; this is its last reading.")
  })

  it("forces a fresh read from the refresh button", () => {
    const forceRefresh = vi.fn()
    ready({ generatedAt: new Date().toISOString(), default: "claude", engines: { claude: claude() } }, forceRefresh)
    fireEvent.click(render(<LimitsPage />).getByRole("button", { name: "Refresh engine limits" }))
    expect(forceRefresh).toHaveBeenCalledTimes(1)
  })
})
