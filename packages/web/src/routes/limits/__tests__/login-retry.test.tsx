/**
 * Engines page — a login that stopped sessions: what it lists, when the button shows, and what each end of a retry says.
 */
import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"
import { MemoryRouter } from "react-router-dom"
import type { EngineLogin, LoginRetry, StoppedSession } from "@/lib/api"

const retryLogin = vi.hoisted(() => vi.fn())
vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { ...actual.api, retryLogin } }
})

import { LoginsSection } from "../logins-section"

const now = Date.parse("2026-12-15T12:00:00.000Z")
const iso = (minutes: number) => new Date(now + minutes * 60_000).toISOString()
const session = (n: number): StoppedSession => ({ id: `s${n}`, title: `Chat ${n}`, stoppedAt: iso(-30) })
const sessions = (n: number) => Array.from({ length: n }, (_, index) => session(index + 1))
const login = (over: Partial<EngineLogin>): EngineLogin => ({
  key: "claude", engine: "claude", account: "default", host: "gateway", location: "local", auth: "oauth", state: "ok",
  checkedAt: iso(-5), detail: "Signed in.", renew: "run `claude auth login` on gateway", ...over,
})
const done = (over: Partial<LoginRetry>): LoginRetry => ({ phase: "done", startedAt: iso(-2), finishedAt: iso(-1), restarted: [], skipped: [], ...over })

const onRetry = vi.fn()
const view = (over: Partial<EngineLogin>) => <MemoryRouter><LoginsSection logins={[login(over)]} now={now} onRetry={onRetry} /></MemoryRouter>
const button = () => screen.queryByRole("button", { name: /I’ve logged in, try again/ }) as HTMLButtonElement | null

beforeEach(() => {
  onRetry.mockReset()
  retryLogin.mockReset().mockResolvedValue({})
})

describe("a login's stopped sessions", () => {
  it("are counted and linked, the rest behind Show all", () => {
    render(view({ state: "refused", stopped: sessions(6) }))
    const list = screen.getByTestId("login-stopped")
    expect(list.textContent).toContain("stopped 6 sessions")
    expect(within(list).getAllByRole("link")).toHaveLength(4)
    expect(within(list).getByRole("link", { name: "Chat 1" }).getAttribute("href")).toBe("/chat/s1")
    fireEvent.click(within(list).getByRole("button", { name: "Show all 6" }))
    expect(within(list).getAllByRole("link")).toHaveLength(6)
  })

  it("on private boards the reader is not on are mentioned, not named, and can be tried again", () => {
    const { rerender } = render(view({ stoppedHidden: true }))
    expect(screen.getByTestId("login-retry").textContent).toContain("This sign-out stopped sessions on private boards you are not on")
    expect(button()).not.toBeNull()
    rerender(view({ stoppedHidden: true, stopped: sessions(1) }))
    expect(screen.getByTestId("login-retry").textContent).toContain("also stopped sessions on private boards")
  })

  it("put the button on the row, as does a login that is down; a working or unread one has none", () => {
    const { rerender } = render(view({ stopped: sessions(1) }))
    expect(button()).not.toBeNull()
    for (const state of ["expired", "refused"] as const) {
      rerender(view({ state }))
      expect(button()).not.toBeNull()
    }
    for (const state of ["ok", "expiring", "unknown"] as const) {
      rerender(view({ state }))
      expect(button()).toBeNull()
    }
  })
})

describe("pressing it", () => {
  it("asks for that login once, and stays busy until the run it started is done", async () => {
    const { rerender } = render(view({ state: "refused", stopped: sessions(2) }))
    fireEvent.click(button()!)
    fireEvent.click(button()!)
    expect(retryLogin.mock.calls).toEqual([["claude"]])
    await waitFor(() => expect(onRetry).toHaveBeenCalledOnce())
    expect(button()!.disabled).toBe(true)
    rerender(view({ state: "refused", stopped: sessions(2), retry: { ...done({}), phase: "proving", finishedAt: undefined, proof: session(1) } }))
    expect(button()!.disabled).toBe(true)
    expect(screen.getByRole("status").textContent).toContain("Trying “Chat 1” first")
    rerender(view({ state: "refused", stopped: sessions(2), retry: done({ outcome: "refused", proof: session(1) }) }))
    expect(button()!.disabled).toBe(false)
  })

  it("says so when the request fails, and can be pressed again", async () => {
    retryLogin.mockRejectedValue(new Error("offline"))
    render(view({ state: "refused" }))
    fireEvent.click(button()!)
    expect((await screen.findByRole("alert")).textContent).toContain("offline")
    expect(button()!.disabled).toBe(false)
  })
})

describe("what a finished retry says", () => {
  const says = (over: Partial<EngineLogin>) => {
    const { unmount } = render(view(over))
    const text = screen.getByRole("status").textContent ?? ""
    unmount()
    return text
  }

  it("how many restarted, and which did not and why", () => {
    const text = says({ retry: done({ outcome: "restarted", restarted: sessions(3), skipped: [{ ...session(9), reason: "it was archived" }] }) })
    expect(text).toContain("Restarted 3 sessions.")
    expect(text).toContain("Not restarted: Chat 9, it was archived.")
  })

  it("how to sign in when still signed out, once: on the row when it is there, else here", () => {
    expect(says({ state: "unknown", retry: done({ outcome: "signed-out" }) })).toContain("To sign in, run `claude auth login` on gateway.")
    render(view({ state: "expired", retry: done({ outcome: "signed-out" }) }))
    expect(screen.getByTestId("login-row").textContent?.match(/claude auth login/g)).toHaveLength(1)
  })

  it("what is held back when the provider refuses the first one", () => {
    const text = says({ state: "refused", stopped: sessions(3), retry: done({ outcome: "refused", proof: session(1) }) })
    expect(text).toContain("refused this login again when “Chat 1” was restarted. 3 sessions still waiting.")
  })

  it("that the sessions still wait when the host or provider was out of reach, without asking for a sign-in", () => {
    const text = says({ state: "refused", stopped: sessions(3), retry: done({ outcome: "unreachable", proof: session(1) }) })
    expect(text).toContain("could not be reached when “Chat 1” was restarted. 3 sessions still waiting. Try again once it is back.")
    expect(text).not.toContain("Sign in")
  })

  it("that there were sessions on private boards the reader is not on, and nothing that says they were none", () => {
    const text = says({ retry: done({ outcome: "restarted", hidden: true }) })
    expect(text).toContain("The login works.")
    expect(text).toContain("sessions on private boards you are not on")
    expect(says({ stoppedHidden: true, retry: done({ outcome: "unproven", hidden: true }) })).not.toContain("Nothing could be restarted")
  })

  it("nothing, once the login has stopped something since", () => {
    expect(says({ state: "refused", stopped: [{ ...session(1), stoppedAt: iso(0) }], retry: done({ outcome: "restarted", restarted: sessions(2) }) })).toBe("")
  })
})
