import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import {
  createGatewaySocket,
  WS_PING_INTERVAL_MS,
  WS_PROBE_TIMEOUT_MS,
  WS_WATCHDOG_TIMEOUT_MS,
} from "../ws"
import { WS_RECONNECT_MAX_MS } from "../ws-backoff"
import { createBrowserGatewayTransport, installGatewayTransport } from "../gateway-transport"
import { createNativeGatewayTransport } from "../native-gateway-transport"
import { GuardedSocket } from "../native-gateway-socket"
import type { HundredfoldNativeBridge, NativeStreamEvent, NativeStreamInput } from "@/platform/native-bridge"

/**
 * The socket the page holds can stop being usable without the page being told:
 * the app is suspended, or the native stream ends and its channel no longer
 * delivers the close. These tests drive the failure the way it shows up (a send
 * that throws, a state that is no longer OPEN, a close that never reports) and
 * check the client replaces the socket without waiting for an event that is not coming.
 */
class FakeWebSocket {
  static instances: FakeWebSocket[] = []
  url: string
  readyState = 0
  sent: string[] = []
  /** Set to make `send` throw, as the native transport does for a socket that is not open. */
  sendError: Error | null = null
  /** Set to make `close` do nothing, as it does on a socket that is already closed or closing. */
  closeIsSilent = false
  onopen: ((e?: unknown) => void) | null = null
  onmessage: ((e: { data: string }) => void) | null = null
  onclose: ((e?: unknown) => void) | null = null
  onerror: ((e?: unknown) => void) | null = null
  constructor(url: string) {
    this.url = url
    FakeWebSocket.instances.push(this)
  }
  send(data: string) {
    if (this.sendError) throw this.sendError
    this.sent.push(data)
  }
  close() {
    if (this.closeIsSilent || this.readyState === 3) return
    this.readyState = 3
    this.onclose?.()
  }
  _open() { this.readyState = 1; this.onopen?.() }
  _emit(obj: unknown) { this.onmessage?.({ data: JSON.stringify(obj) }) }
}

const live = () => FakeWebSocket.instances
const notOpen = () => new DOMException("Socket is not open", "InvalidStateError")
const pings = (socket: FakeWebSocket) => socket.sent.filter((frame) => frame.includes('"ping"')).length

describe("gateway socket recovery", () => {
  let restoreTransport: (() => void) | null = null
  beforeEach(() => {
    FakeWebSocket.instances = []
    vi.stubGlobal("WebSocket", FakeWebSocket)
    vi.useFakeTimers()
    restoreTransport = installGatewayTransport(createBrowserGatewayTransport({
      origin: "https://qa-a.example:7779",
      request: vi.fn(),
      navigate: vi.fn(),
    }))
  })
  afterEach(() => {
    restoreTransport?.()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  function opened(onClose = vi.fn()) {
    const onOpen = vi.fn()
    const gateway = createGatewaySocket(() => {}, { onOpen, onClose })
    live()[0]._open()
    return { gateway, onOpen, onClose }
  }

  describe("a send that fails", () => {
    it("replaces the socket at the first failed ping, not minutes later", () => {
      const { gateway, onClose } = opened()
      live()[0].sendError = notOpen()
      vi.advanceTimersByTime(WS_PING_INTERVAL_MS)
      expect(live()).toHaveLength(2)
      expect(live()[0].readyState).toBe(3)
      expect(live()[1].readyState).toBe(0) // connecting now, with no backoff wait
      expect(onClose).toHaveBeenCalled()
      gateway.close()
    })

    it("keeps pinging on the replacement once it opens", () => {
      const { gateway, onOpen } = opened()
      live()[0].sendError = notOpen()
      vi.advanceTimersByTime(WS_PING_INTERVAL_MS)
      live()[1]._open()
      expect(onOpen).toHaveBeenCalledTimes(2)
      vi.advanceTimersByTime(WS_PING_INTERVAL_MS)
      expect(pings(live()[1])).toBe(1)
      expect(live()).toHaveLength(2)
      gateway.close()
    })

    it("does not reconnect in a tight loop when the gateway is unreachable", () => {
      const { gateway } = opened()
      live()[0].sendError = notOpen()
      vi.advanceTimersByTime(WS_PING_INTERVAL_MS)
      // The replacement cannot connect either: every retry backs off.
      for (let round = 0; round < 3; round++) {
        live()[live().length - 1].onerror?.()
        vi.advanceTimersByTime(WS_RECONNECT_MAX_MS)
      }
      expect(live().length).toBeLessThanOrEqual(5)
      gateway.close()
    })
  })

  describe("a socket that is closed and never said so", () => {
    it.each([
      ["CLOSED", 3],
      ["CLOSING", 2],
    ])("is replaced at the next ping when it is %s", (_name, state) => {
      const { gateway } = opened()
      live()[0].readyState = state // no close event follows
      vi.advanceTimersByTime(WS_PING_INTERVAL_MS)
      expect(live()).toHaveLength(2)
      expect(live()[1].readyState).toBe(0)
      gateway.close()
    })

    it("is replaced by the watchdog even when closing it reports nothing", () => {
      const { gateway } = opened()
      live()[0].closeIsSilent = true
      vi.advanceTimersByTime(WS_WATCHDOG_TIMEOUT_MS)
      expect(live()).toHaveLength(2)
      gateway.close()
    })

    it("does not touch a socket that is open and answering", () => {
      const { gateway } = opened()
      for (let tick = 0; tick < 4; tick++) {
        vi.advanceTimersByTime(WS_PING_INTERVAL_MS)
        live()[0]._emit({ event: "pong", payload: {} })
      }
      expect(live()).toHaveLength(1)
      expect(pings(live()[0])).toBe(4)
      gateway.close()
    })
  })

  describe("check() when the app comes back to the foreground", () => {
    it("reconnects at once when the socket is not open", () => {
      const { gateway } = opened()
      live()[0].readyState = 3
      gateway.check()
      expect(live()).toHaveLength(2)
      gateway.close()
    })

    it("reconnects at once, bypassing the backoff, after a drop", () => {
      const { gateway } = opened()
      live()[0].close() // schedules a backoff reconnect
      gateway.check()
      expect(live()).toHaveLength(2)
      gateway.close()
    })

    it("pings an open socket and leaves it when something answers", () => {
      const { gateway } = opened()
      gateway.check()
      expect(pings(live()[0])).toBe(1)
      live()[0]._emit({ event: "pong", payload: {} })
      vi.advanceTimersByTime(WS_PROBE_TIMEOUT_MS + 1)
      expect(live()).toHaveLength(1)
      gateway.close()
    })

    it("replaces an open socket that does not answer the probe", () => {
      const { gateway } = opened()
      gateway.check()
      vi.advanceTimersByTime(WS_PROBE_TIMEOUT_MS - 1)
      expect(live()).toHaveLength(1)
      vi.advanceTimersByTime(2)
      expect(live()).toHaveLength(2)
      gateway.close()
    })

    it("replaces an open socket whose probe cannot be sent", () => {
      const { gateway } = opened()
      live()[0].sendError = notOpen()
      gateway.check()
      expect(live()).toHaveLength(2)
      gateway.close()
    })

    it("sends one probe however often the app is foregrounded", () => {
      const { gateway } = opened()
      gateway.check()
      gateway.check()
      gateway.check()
      expect(pings(live()[0])).toBe(1)
      gateway.close()
    })

    it("does nothing after close()", () => {
      const { gateway } = opened()
      gateway.close()
      gateway.check()
      expect(live()).toHaveLength(1)
    })
  })
})

describe("gateway socket recovery over the native transport", () => {
  let restoreTransport: (() => void) | null = null
  beforeEach(() => { vi.useFakeTimers() })
  afterEach(() => {
    restoreTransport?.()
    vi.useRealTimers()
  })

  function install(bridge: HundredfoldNativeBridge) {
    restoreTransport = installGatewayTransport(createNativeGatewayTransport("https://gw.example.test", bridge))
  }
  const opens = (stream: ReturnType<typeof vi.fn>) => stream.mock.calls.filter(([input]) => (input as NativeStreamInput).action === "open").length

  it("replaces a stream whose close the shell never answers when the watchdog fires", async () => {
    const stream = vi.fn(async (input: NativeStreamInput, onEvent: (event: NativeStreamEvent) => void) => {
      if (input.action === "open") {
        queueMicrotask(() => onEvent({ event: "opened", streamId: "s" }))
        return { streamId: "s" }
      }
      if (input.action === "close") return new Promise<{ streamId: string }>(() => {}) // never settles
      return { streamId: input.streamId }
    })
    install({ runtime: "tauri", stream } as unknown as HundredfoldNativeBridge)
    const gateway = createGatewaySocket(() => {})
    await vi.advanceTimersByTimeAsync(10)
    expect(gateway.isOpen()).toBe(true)
    // Nothing arrives; each ping is answered with silence.
    await vi.advanceTimersByTimeAsync(WS_WATCHDOG_TIMEOUT_MS)
    expect(opens(stream)).toBe(2)
    gateway.close()
  })

  it("replaces an open socket that has no stream to send on (the logged \"Socket is not open\" ping)", async () => {
    // The open call answered without an id after the stream had already opened, so the
    // page holds an OPEN socket that receives frames but cannot send.
    const stream = vi.fn(async (input: NativeStreamInput, onEvent: (event: NativeStreamEvent) => void) => {
      if (input.action === "open") {
        queueMicrotask(() => onEvent({ event: "opened", streamId: "s" }))
        return {} as { streamId: string }
      }
      return { streamId: (input as { streamId: string }).streamId }
    })
    install({ runtime: "tauri", stream } as unknown as HundredfoldNativeBridge)
    const gateway = createGatewaySocket(() => {})
    await vi.advanceTimersByTimeAsync(10)
    expect(gateway.isOpen()).toBe(true)
    await vi.advanceTimersByTimeAsync(WS_PING_INTERVAL_MS)
    expect(opens(stream)).toBe(2) // before: logged "ping send failed" and nothing else
    gateway.close()
  })

  it("replaces a stream the shell dropped when the guarded socket was closed without a report", async () => {
    const stream = vi.fn(async (input: NativeStreamInput, onEvent: (event: NativeStreamEvent) => void) => {
      if (input.action === "open") {
        queueMicrotask(() => onEvent({ event: "opened", streamId: "s" }))
        return { streamId: "s" }
      }
      if (input.action === "send") throw { code: "unknown-stream" }
      return { streamId: input.streamId }
    })
    install({ runtime: "tauri", stream } as unknown as HundredfoldNativeBridge)
    const gateway = createGatewaySocket(() => {})
    await vi.advanceTimersByTimeAsync(10)
    await vi.advanceTimersByTimeAsync(WS_PING_INTERVAL_MS)
    await vi.advanceTimersByTimeAsync(WS_RECONNECT_MAX_MS)
    expect(opens(stream)).toBeGreaterThanOrEqual(2)
    gateway.close()
  })

  it("a guarded socket reports its inner socket's state", () => {
    const inner = { readyState: 1, binaryType: "blob", onopen: null, onmessage: null, onclose: null, onerror: null, addEventListener() {}, send() {}, close() {} }
    const guarded = new GuardedSocket(inner as never, () => true, () => {})
    expect(guarded.readyState).toBe(1)
  })
})
