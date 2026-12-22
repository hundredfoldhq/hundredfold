import { act, fireEvent, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const authFetch = vi.hoisted(() => vi.fn())
vi.mock("@/lib/auth", () => ({ authFetch }))

import { LiveStreamWidget } from "../live-stream-widget"
import { SILENCE_MS } from "@/lib/follow-logs"

/** One request the panel made: what it asked for, and the gateway's end of the stream. */
interface Connection {
  path: string
  signal: AbortSignal
  send: (lines: string[], cursor: string) => Promise<void>
  drop: () => Promise<void>
}

let connections: Connection[] = []

function serve(path: string, init: RequestInit): Promise<Response> {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const body = new ReadableStream<Uint8Array>({ start: (c) => { controller = c } })
  const signal = init.signal as AbortSignal
  signal.addEventListener("abort", () => { try { controller.error(new Error("aborted")) } catch { /* already over */ } })
  const settle = () => act(async () => { await vi.advanceTimersByTimeAsync(0) })
  connections.push({
    path,
    signal,
    send: async (lines, cursor) => {
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify({ lines, cursor })}\n\n`))
      await settle()
    },
    drop: async () => {
      controller.error(new Error("connection lost"))
      await settle()
    },
  })
  return Promise.resolve(new Response(body, { status: 200 }))
}

const line = (text: string, level = "INFO") => `2026-12-14T06:33:10.000Z [${level}] ${text}`
const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })

async function openPanel() {
  const view = render(<LiveStreamWidget />)
  act(() => { window.dispatchEvent(new Event("open-live-stream")) })
  await pass(0)
  return view
}

beforeEach(() => {
  vi.useFakeTimers()
  connections = []
  authFetch.mockReset().mockImplementation(serve)
})
afterEach(() => { vi.useRealTimers() })

describe("the live log panel", () => {
  it("adds lines as the gateway writes them", async () => {
    await openPanel()
    expect(connections).toHaveLength(1)
    await connections[0].send([line("the gateway started")], "1.10.a")
    expect(screen.getByText("the gateway started")).toBeTruthy()

    await connections[0].send([line("a job ran")], "1.20.b")
    expect(screen.getByText("a job ran")).toBeTruthy()
    expect(screen.getByText("2 lines")).toBeTruthy()
  })

  it("says it is live and names each line's level in words, not by colour alone", async () => {
    await openPanel()
    await connections[0].send([line("the job failed", "ERROR"), line("the job ran")], "1.10.a")
    expect(screen.getByRole("img", { name: "Live" })).toBeTruthy()
    expect(screen.getByTitle("Error")).toBeTruthy()
    expect(screen.getByTitle("Info")).toBeTruthy()
  })

  it("says so when the connection drops, and carries on from where it was", async () => {
    await openPanel()
    await connections[0].send([line("before")], "7.99.abc")
    await connections[0].drop()
    expect(screen.getByRole("img", { name: "Reconnecting" })).toBeTruthy()

    await pass(1000)
    expect(connections[1].path).toBe("/api/logs/stream?after=7.99.abc")
    await connections[1].send([line("after")], "7.120.def")
    expect(screen.getByRole("img", { name: "Live" })).toBeTruthy()
    expect(screen.getByText("before")).toBeTruthy()
    expect(screen.getByText("after")).toBeTruthy()
  })

  it("gives up on a connection that has gone silent", async () => {
    await openPanel()
    await connections[0].send([line("hello")], "1.10.a")
    await pass(SILENCE_MS + 1000)
    expect(connections[0].signal.aborted).toBe(true)
    expect(connections).toHaveLength(2)
  })

  it("closes the stream with the panel, and keeps it while only minimised", async () => {
    await openPanel()
    await connections[0].send([line("hello")], "1.10.a")
    fireEvent.click(screen.getByTitle("Minimize"))
    expect(connections[0].signal.aborted).toBe(false)

    fireEvent.click(screen.getByRole("button", { name: /Live Stream/ }))
    fireEvent.click(screen.getByTitle("Close"))
    expect(connections[0].signal.aborted).toBe(true)
    await pass(60_000)
    expect(connections).toHaveLength(1)
  })

  it("does not keep asking a gateway that refuses", async () => {
    authFetch.mockReset().mockResolvedValue(new Response("", { status: 404 }))
    await openPanel()
    await pass(60_000)
    expect(authFetch).toHaveBeenCalledTimes(1)
    expect(screen.getByRole("alert").textContent).toMatch(/can't stream logs/)
  })

  describe("the view", () => {
    const ROW = 32
    /** jsdom lays nothing out, so each row is given its place in the list. */
    beforeEach(() => {
      // Rows are numbered in order as they arrive (`log-<n>`), so a row's place is its distance from the first.
      const number = (element: Element) => Number(element.getAttribute("data-row")?.slice("log-".length))
      const at = (element: HTMLElement) => number(element) - number(element.parentElement!.firstElementChild!)
      vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) { return at(this) * ROW })
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(ROW)
    })
    afterEach(() => { vi.restoreAllMocks() })

    function scrollBox() {
      const box = screen.getByTestId("live-stream-log")
      let top = 0
      Object.defineProperties(box, {
        clientHeight: { get: () => 4 * ROW },
        scrollHeight: { get: () => box.querySelectorAll("[data-row]").length * ROW },
        scrollTop: { get: () => top, set: (value: number) => { top = Math.max(0, Math.min(value, box.scrollHeight - box.clientHeight)) } },
      })
      return box
    }
    const many = (from: number, count: number) => Array.from({ length: count }, (_, i) => line(`line ${from + i}`))

    it("stays at the bottom while the reader is there", async () => {
      await openPanel()
      const box = scrollBox()
      await connections[0].send(many(0, 10), "1.1.a")
      expect(box.scrollTop).toBe(6 * ROW)
      await connections[0].send(many(10, 5), "1.2.a")
      expect(box.scrollTop).toBe(11 * ROW)
    })

    it("does not move when the reader has scrolled up, even as old lines are dropped", async () => {
      await openPanel()
      const box = scrollBox()
      await connections[0].send(many(0, 1000), "1.1.a")
      box.scrollTop = 500 * ROW
      fireEvent.scroll(box)

      await connections[0].send(many(1000, 1), "1.2.a")
      // One line fell off the top, so line 500 is one row higher, and still the first in view.
      expect(box.scrollTop).toBe(499 * ROW)
      fireEvent.click(screen.getByText("Scroll to bottom"))
      expect(box.scrollTop).toBe(996 * ROW)
    })
  })
})

describe("the live log panel west of UTC", () => {
  const zone = process.env.TZ
  beforeEach(() => {
    vi.useFakeTimers()
    process.env.TZ = "America/New_York"
    connections = []
    authFetch.mockReset().mockImplementation(serve)
  })
  afterEach(() => {
    process.env.TZ = zone
    vi.useRealTimers()
  })

  it("shows the gateway's UTC lines at the reader's own time, and a zoneless line as written", async () => {
    await openPanel()
    await connections[0].send(["2026-01-01 10:00:00 [INFO] a zoneless line", "2026-12-14T06:33:10.000Z [INFO] the gateway's own line"], "1.1.a")
    expect(screen.getByText("01:33:10")).toBeTruthy()
    expect(screen.getByText("10:00:00")).toBeTruthy()
  })
})
