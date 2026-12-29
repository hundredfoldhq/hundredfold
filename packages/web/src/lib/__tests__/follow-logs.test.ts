import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { followLogs, POLL_MS } from "@/lib/follow-logs"
import { installGatewayTransport } from "@/lib/gateway-transport"
import { createNativeGatewayTransport } from "@/lib/native-gateway-transport"
import type { HundredfoldNativeBridge } from "@/platform/native-bridge"

/** The native shell's client gives up on a request whose body is not complete within this. */
const SHELL_TIMEOUT_MS = 15_000

const written: string[] = []

/** The shell's bridge over a gateway: a response crosses it only once it is whole. */
const bridge = {
  request: ({ path }: { path: string }) => {
    const url = new URL(path, "https://gateway.example.test")
    const whole = url.pathname === "/api/logs/tail"
    return new Promise((resolve, reject) => {
      if (!whole) {
        setTimeout(() => reject(new Error("timed out")), SHELL_TIMEOUT_MS)
        return
      }
      const after = Number(url.searchParams.get("after") ?? 0)
      const body = JSON.stringify({ lines: written.slice(after), cursor: String(written.length) })
      resolve({ status: 200, headers: [{ name: "content-type", value: "application/json" }], bodyBase64: btoa(body) })
    })
  },
} as unknown as HundredfoldNativeBridge

let uninstall: () => void

beforeEach(() => {
  vi.useFakeTimers()
  written.length = 0
  uninstall = installGatewayTransport(createNativeGatewayTransport("https://gateway.example.test", bridge))
})
afterEach(() => {
  uninstall()
  vi.useRealTimers()
})

describe("following the log in a native app", () => {
  it("shows the lines there are at once, and new ones as they are written", async () => {
    written.push("one", "two")
    const lines: string[] = []
    const stop = followLogs({ onLines: (l) => lines.push(...l), onState: () => {}, onRefused: () => {} })

    await vi.advanceTimersByTimeAsync(0)
    expect(lines).toEqual(["one", "two"])

    written.push("three")
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(lines).toEqual(["one", "two", "three"])

    written.push("four")
    await vi.advanceTimersByTimeAsync(POLL_MS)
    expect(lines).toEqual(["one", "two", "three", "four"])
    stop()
  })
})
