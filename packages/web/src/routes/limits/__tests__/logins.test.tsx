/**
 * Engines page — the Logins section: every login with its state, its host and, only where
 * the engine states one, its expiry.
 */
import { describe, it, expect, vi } from "vitest"
import { render, screen, within } from "@testing-library/react"
import type { EngineLimitsResponse, EngineLogin } from "@/lib/api"

vi.mock("@/components/page-layout", () => ({
  PageLayout: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
}))

const now = Date.parse("2026-12-12T12:00:00.000Z")
let state: { data: EngineLimitsResponse | null; phase: "loading" | "ready"; refreshing: boolean; error: string | null; now: number; refresh: () => void }
vi.mock("../use-engine-limits", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../use-engine-limits")>()
  return { ...actual, useEngineLimits: () => state }
})

import LimitsPage from "../page"

const HOUR = 3_600_000
const iso = (offset: number) => new Date(now + offset).toISOString()

const login = (over: Partial<EngineLogin>): EngineLogin => ({
  key: "claude", engine: "claude", account: "default", host: "gateway", location: "local", auth: "oauth", state: "ok",
  checkedAt: iso(-5 * 60_000), detail: "Signed in.", renew: "run `claude auth login` on gateway", ...over,
})

function show(logins: EngineLogin[] | undefined) {
  state = {
    phase: "ready", refreshing: false, error: null, now, refresh: () => {},
    data: { generatedAt: iso(0), default: "claude", engines: {}, ...(logins ? { logins } : {}) },
  }
  return render(<LimitsPage />)
}

const row = (key: string) => document.querySelector(`[data-login-key="${key}"]`) as HTMLElement

describe("LimitsPage — logins", () => {
  it("lists every login with its engine, profile, host, state and stated expiry, local and remote", () => {
    show([
      login({ key: "claude", expiresAt: iso(20 * 24 * HOUR) }),
      login({ key: "claude:work", account: "work", state: "expiring", expiresAt: iso(20 * HOUR) }),
      login({ key: "claude@dev@buildbox", host: "buildbox", location: "remote", state: "expired", expiresAt: iso(-3 * HOUR) }),
      login({ key: "codex", engine: "codex", account: "codex", state: "refused", detail: "A request was refused." }),
    ])
    const section = screen.getByTestId("logins-section")
    expect(within(section).getAllByTestId("login-row")).toHaveLength(4)

    expect(within(row("claude")).getByTestId("login-state").textContent).toBe("OK")
    expect(within(row("claude")).getByTestId("login-expiry").textContent).toMatch(/^in 20d · /)
    expect(row("claude:work").textContent).toContain("Claude · work")
    expect(within(row("claude:work")).getByTestId("login-state").textContent).toBe("Expiring soon")
    expect(within(row("claude:work")).getByTestId("login-expiry").textContent).toMatch(/^in 20h · /)
    expect(row("claude:work").textContent).toContain("Renew: run `claude auth login`")
    expect(row("claude@dev@buildbox").textContent).toContain("buildbox · remote host")
    expect(within(row("claude@dev@buildbox")).getByTestId("login-state").textContent).toBe("Expired")
    expect(within(row("claude@dev@buildbox")).getByTestId("login-expiry").textContent).toMatch(/^3h ago · /)
    expect(within(row("codex")).getByTestId("login-state").textContent).toBe("Refused")
  })

  it("says plainly that no expiry is stated, and never shows a date for a login that has none", () => {
    show([
      login({ key: "opencode/openrouter", engine: "opencode", account: "openrouter", auth: "api-key", detail: "API key; no expiry is stated." }),
      login({ key: "grok", engine: "grok", account: "grok", auth: "unknown", state: "unknown", detail: "not read" }),
    ])
    expect(within(row("opencode/openrouter")).getByTestId("login-expiry").textContent).toBe("No expiry stated")
    expect(row("opencode/openrouter").textContent).toContain("API key")
    expect(within(row("grok")).getByTestId("login-expiry").textContent).toBe("—")
    expect(within(row("grok")).getByTestId("login-state").textContent).toBe("Unknown")
  })

  it("shows an unreachable host as unknown, not as ok or expired", () => {
    show([login({ key: "claude@dev@buildbox", host: "buildbox", location: "remote", auth: "unknown", state: "unknown", detail: "The host did not answer, so its login was not read." })])
    expect(within(row("claude@dev@buildbox")).getByTestId("login-state").textContent).toBe("Unknown")
    expect(row("claude@dev@buildbox").textContent).not.toContain("Renew")
  })

  it("lets an unbroken path or host in the detail and Renew line wrap, so a phone never cuts the command off", () => {
    show([login({ key: "claude:work", account: "work", state: "expiring", detail: "Expires soon.", renew: "run `claude auth login` with CLAUDE_CONFIG_DIR=/home/operator/.config/claude/profiles/work" })])
    const detail = within(row("claude:work")).getByText(/Expires soon\./)
    expect(detail.className).toContain("[overflow-wrap:anywhere]")
    expect(detail.textContent).toContain("CLAUDE_CONFIG_DIR=/home/operator/.config/claude/profiles/work")
  })

  it("renders nothing for a gateway that reports no logins", () => {
    show(undefined)
    expect(screen.queryByTestId("logins-section")).toBeNull()
  })
})
