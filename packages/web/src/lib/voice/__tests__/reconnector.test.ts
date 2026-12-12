import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { VOICE_READY_TIMEOUT_MS, VOICE_RECONNECT_BACKOFF_MS, VOICE_RECONNECT_GIVE_UP_MS } from "@hundredfold/gateway-events"
import { Reconnector, browserNetworkSource, isLostClose, watchNetwork, type ReconnectHost } from "../reconnect"

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => { vi.useRealTimers() })

function host(over: Partial<ReconnectHost> = {}) {
  const calls: string[] = []
  const h: ReconnectHost = {
    openAttempt: () => { calls.push("open") },
    dropAttempt: () => { calls.push("drop") },
    giveUp: () => { calls.push("giveUp") },
    ...over,
  }
  return { h, calls }
}

describe("Reconnector", () => {
  it("is idle until started, and active from start to success or cancel", () => {
    const { h } = host()
    const r = new Reconnector(h)
    expect(r.active).toBe(false)
    r.start(1_000)
    expect(r.active).toBe(true)
    expect(r.succeeded()).toBe(1_000)
    expect(r.active).toBe(false)
    r.start(2_000)
    r.cancel()
    expect(r.active).toBe(false)
  })

  it("a failure reported twice for one attempt schedules one next attempt", () => {
    const { h, calls } = host()
    const r = new Reconnector(h)
    r.start(0)
    vi.advanceTimersByTime(VOICE_RECONNECT_BACKOFF_MS[0])
    r.attemptFailed()
    r.attemptFailed()
    vi.advanceTimersByTime(VOICE_RECONNECT_BACKOFF_MS[1])
    expect(calls).toEqual(["open", "open"])
    vi.advanceTimersByTime(60_000 - VOICE_RECONNECT_BACKOFF_MS[1])
    // The second attempt never reports back: only its ready timeout moves things on.
    expect(calls.filter((c) => c === "open").length).toBeGreaterThanOrEqual(3)
  })

  it("a failure reported while waiting (no attempt under way) does nothing", () => {
    const { h, calls } = host()
    const r = new Reconnector(h)
    r.start(0)
    r.attemptFailed()
    vi.advanceTimersByTime(VOICE_RECONNECT_BACKOFF_MS[0] + 1)
    expect(calls).toEqual(["open"])
  })

  it("skipping the wait opens the attempt now, once, and only while waiting", () => {
    const { h, calls } = host()
    const r = new Reconnector(h)
    r.skipWait()
    expect(calls).toEqual([]) // idle
    r.start(0)
    r.skipWait()
    expect(calls).toEqual(["open"])
    r.skipWait() // an attempt is under way
    expect(calls).toEqual(["open"])
    vi.advanceTimersByTime(VOICE_RECONNECT_BACKOFF_MS[0] * 4)
    expect(calls).toEqual(["open"]) // the timer that was waiting is gone
  })

  it("an attempt that cannot even be opened counts as failed, and the next one is tried", () => {
    let n = 0
    const { h, calls } = host({ openAttempt: () => { n += 1; calls.push("open"); if (n === 1) throw new Error("no transport") } })
    const r = new Reconnector(h)
    r.start(0)
    vi.advanceTimersByTime(VOICE_RECONNECT_BACKOFF_MS[0])
    expect(calls).toEqual(["open"])
    vi.advanceTimersByTime(VOICE_RECONNECT_BACKOFF_MS[1])
    expect(calls).toEqual(["open", "open"])
  })

  it("an attempt with no answer is dropped after the ready timeout and the next waits its turn", () => {
    const { h, calls } = host()
    const r = new Reconnector(h)
    r.start(0)
    vi.advanceTimersByTime(VOICE_RECONNECT_BACKOFF_MS[0])
    vi.advanceTimersByTime(VOICE_READY_TIMEOUT_MS - 1)
    expect(calls).toEqual(["open"])
    vi.advanceTimersByTime(1)
    expect(calls).toEqual(["open", "drop"])
    vi.advanceTimersByTime(VOICE_RECONNECT_BACKOFF_MS[1])
    expect(calls).toEqual(["open", "drop", "open"])
  })

  it("gives up once, exactly at the give-up time, and is idle afterwards", () => {
    const { h, calls } = host()
    const r = new Reconnector(h)
    r.start(0)
    vi.advanceTimersByTime(VOICE_RECONNECT_GIVE_UP_MS - 1)
    expect(calls.includes("giveUp")).toBe(false)
    vi.advanceTimersByTime(1)
    expect(calls.filter((c) => c === "giveUp")).toHaveLength(1)
    expect(r.active).toBe(false)
    const opened = calls.length
    vi.advanceTimersByTime(10 * 60_000)
    expect(calls).toHaveLength(opened)
  })

  it("a success or a cancel leaves no timer", () => {
    const { h } = host()
    const r = new Reconnector(h)
    r.start(0)
    vi.advanceTimersByTime(VOICE_RECONNECT_BACKOFF_MS[0])
    r.succeeded()
    expect(vi.getTimerCount()).toBe(0)
    r.start(0)
    r.cancel()
    expect(vi.getTimerCount()).toBe(0)
  })

  it("starting again while running restarts cleanly, with one set of timers", () => {
    const { h, calls } = host()
    const r = new Reconnector(h)
    r.start(0)
    r.start(5)
    expect(vi.getTimerCount()).toBe(2) // the wait and the give-up
    vi.advanceTimersByTime(VOICE_RECONNECT_BACKOFF_MS[0])
    expect(calls).toEqual(["open"])
  })
})

describe("close codes", () => {
  it.each([0, 1001, 1006, 1011, 1012, 1013, 1014])("%i is a lost connection", (code) => { expect(isLostClose(code)).toBe(true) })
  it.each([1000, 1002, 1003, 1005, 1007, 1008, 1009, 1010, 1015, 4000, 4001, 4400, 4401, 4404, 4409, 4429])("%i is an ending", (code) => { expect(isLostClose(code)).toBe(false) })
})

describe("network hints", () => {
  function target() {
    const listeners = new Map<string, Set<() => void>>()
    return {
      addEventListener: (type: string, l: () => void) => { (listeners.get(type) ?? listeners.set(type, new Set()).get(type)!).add(l) },
      removeEventListener: (type: string, l: () => void) => { listeners.get(type)?.delete(l) },
      emit: (type: string) => { for (const l of [...(listeners.get(type) ?? [])]) l() },
      count: () => [...listeners.values()].reduce((n, s) => n + s.size, 0),
    }
  }

  it("routes offline, online and change, and removes every listener", () => {
    const win = target()
    const connection = target()
    const hints = { offline: vi.fn(), online: vi.fn(), change: vi.fn() }
    const stop = watchNetwork({ window: win, connection }, hints)
    win.emit("offline"); win.emit("online"); connection.emit("change")
    expect([hints.offline, hints.online, hints.change].map((f) => f.mock.calls.length)).toEqual([1, 1, 1])
    stop()
    expect(win.count() + connection.count()).toBe(0)
    win.emit("offline")
    expect(hints.offline).toHaveBeenCalledTimes(1)
  })

  it("works without navigator.connection, and without any source", () => {
    const win = target()
    const hints = { offline: vi.fn(), online: vi.fn(), change: vi.fn() }
    watchNetwork({ window: win, connection: null }, hints)()
    expect(win.count()).toBe(0)
    expect(() => watchNetwork(undefined, hints)()).not.toThrow()
  })

  it("the browser source is the window and navigator.connection where there is one", () => {
    const source = browserNetworkSource()
    expect(source?.window).toBe(window)
  })
})
