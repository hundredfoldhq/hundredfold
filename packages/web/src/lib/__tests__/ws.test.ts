import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import {
  createGatewaySocket,
  WS_PING_INTERVAL_MS,
  WS_WATCHDOG_TIMEOUT_MS,
} from '../ws'
import { WS_RECONNECT_MAX_MS } from '../ws-backoff'
import { createBrowserGatewayTransport, installGatewayTransport } from '../gateway-transport'

/**
 * Minimal controllable WebSocket stand-in. jsdom doesn't implement WebSocket,
 * so we install this on globalThis and drive its lifecycle by hand.
 */
class FakeWebSocket {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  static instances: FakeWebSocket[] = []

  url: string
  readyState = FakeWebSocket.CONNECTING
  sent: string[] = []
  /** When set, send() throws it, the way a native socket does when its stream is gone. */
  sendError: Error | null = null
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
    if (this.readyState === FakeWebSocket.CLOSED) return
    this.readyState = FakeWebSocket.CLOSED
    this.onclose?.()
  }

  // --- test driver helpers ---
  _open() {
    this.readyState = FakeWebSocket.OPEN
    this.onopen?.()
  }
  _emit(obj: unknown) {
    this.onmessage?.({ data: JSON.stringify(obj) })
  }
}

const live = () => FakeWebSocket.instances

describe('createGatewaySocket', () => {
  let restoreTransport: (() => void) | null = null

  beforeEach(() => {
    FakeWebSocket.instances = []
    vi.stubGlobal('WebSocket', FakeWebSocket)
    vi.useFakeTimers()
    restoreTransport = installGatewayTransport(createBrowserGatewayTransport({
      origin: 'https://qa-a.example:7779',
      request: vi.fn(),
      navigate: vi.fn(),
    }))
  })
  afterEach(() => {
    restoreTransport?.()
    restoreTransport = null
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('opens a socket and reports isOpen + fires onOpen', () => {
    const onOpen = vi.fn()
    const sock = createGatewaySocket(() => {}, { onOpen })
    expect(live()).toHaveLength(1)
    expect(live()[0].url).toBe('wss://qa-a.example:7779/ws')
    expect(sock.isOpen()).toBe(false)
    live()[0]._open()
    expect(onOpen).toHaveBeenCalledTimes(1)
    expect(sock.isOpen()).toBe(true)
    sock.close()
  })

  it('dispatches real events but swallows pong frames', () => {
    const onEvent = vi.fn()
    const sock = createGatewaySocket(onEvent)
    live()[0]._open()
    const frame = {
      event: 'session:delta',
      payload: { sessionId: 'session-1', type: 'text', content: 'hello' },
    }
    live()[0]._emit(frame)
    live()[0]._emit({ event: 'pong', payload: {} })
    expect(onEvent).toHaveBeenCalledTimes(1)
    expect(onEvent).toHaveBeenCalledWith(frame)
    sock.close()
  })

  it('drops known event names whose payload does not match the wire contract', () => {
    const onEvent = vi.fn()
    const sock = createGatewaySocket(onEvent)
    live()[0]._open()
    live()[0]._emit({ event: 'session:delta', payload: { a: 1 } })
    live()[0]._emit({ event: 'cron:run-finished', payload: { jobId: 'job-1', status: 'pending' } })
    expect(onEvent).not.toHaveBeenCalled()
    sock.close()
  })

  it('sends a heartbeat ping on the ping interval', () => {
    const sock = createGatewaySocket(() => {})
    live()[0]._open()
    vi.advanceTimersByTime(WS_PING_INTERVAL_MS + 5)
    const pings = live()[0].sent.filter((s) => s.includes('"ping"'))
    expect(pings.length).toBeGreaterThanOrEqual(1)
    sock.close()
  })

  it('reaps a silent (half-open) socket via the watchdog and reconnects', () => {
    const sock = createGatewaySocket(() => {})
    live()[0]._open()
    expect(live()).toHaveLength(1)
    // No inbound frames for the whole watchdog window -> force close.
    vi.advanceTimersByTime(WS_WATCHDOG_TIMEOUT_MS + 5)
    expect(live()[0].readyState).toBe(FakeWebSocket.CLOSED)
    // Backoff reconnect fires within the max cap regardless of jitter.
    vi.advanceTimersByTime(WS_RECONNECT_MAX_MS + 5)
    expect(live().length).toBeGreaterThanOrEqual(2)
    sock.close()
  })

  it('does NOT reap a socket that keeps receiving frames', () => {
    const sock = createGatewaySocket(() => {})
    live()[0]._open()
    // Inbound traffic just before each watchdog deadline keeps it alive.
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(WS_WATCHDOG_TIMEOUT_MS - 1000)
      live()[0]._emit({ event: 'tick', payload: {} })
    }
    expect(live()).toHaveLength(1)
    expect(live()[0].readyState).toBe(FakeWebSocket.OPEN)
    sock.close()
  })

  it('reconnect() reopens a dead socket and is a no-op when open', () => {
    const sock = createGatewaySocket(() => {})
    live()[0]._open()

    // No-op while open.
    sock.reconnect()
    expect(live()).toHaveLength(1)

    // Simulate a drop the client never noticed, then reconnect().
    live()[0].close()
    // onclose schedules a backoff reconnect; reconnect() should pre-empt it now.
    const beforeManual = live().length
    sock.reconnect()
    expect(live().length).toBe(beforeManual + 1)
    sock.close()
  })

  it('a ping that fails to send forces an immediate reconnect and stops pinging the dead socket', () => {
    const onClose = vi.fn()
    const onOpen = vi.fn()
    const sock = createGatewaySocket(() => {}, { onClose, onOpen })
    const dead = live()[0]
    dead._open()
    // Reports OPEN but refuses to send: the native transport's "Socket is not open".
    dead.sendError = new DOMException('Socket is not open', 'InvalidStateError')
    vi.advanceTimersByTime(WS_PING_INTERVAL_MS + 5)
    // Reconnected at once, not after a backoff delay.
    expect(live()).toHaveLength(2)
    expect(onClose).toHaveBeenCalledTimes(1)
    live()[1]._open()
    expect(onOpen).toHaveBeenCalledTimes(2)
    // The dead socket is never pinged again, and the late events of it are ignored.
    dead.sendError = null
    vi.advanceTimersByTime(WS_PING_INTERVAL_MS * 2) // still inside the watchdog window
    expect(dead.sent).toHaveLength(0)
    expect(live()[1].sent.filter((s) => s.includes('"ping"')).length).toBeGreaterThanOrEqual(1)
    expect(live()).toHaveLength(2)
    sock.close()
  })

  it('a ping tick on a socket that is no longer OPEN reconnects instead of waiting for the watchdog', () => {
    const sock = createGatewaySocket(() => {})
    const stuck = live()[0]
    stuck._open()
    // Closing for good with no close event ever delivered: nothing else would notice.
    stuck.readyState = FakeWebSocket.CLOSING
    vi.advanceTimersByTime(WS_PING_INTERVAL_MS + 5)
    expect(live()).toHaveLength(2)
    sock.close()
  })

  it('keeps retrying with the normal backoff when the replacement socket never opens', () => {
    const sock = createGatewaySocket(() => {})
    live()[0]._open()
    live()[0].sendError = new DOMException('Socket is not open', 'InvalidStateError')
    vi.advanceTimersByTime(WS_PING_INTERVAL_MS + 5)
    expect(live()).toHaveLength(2)
    // The replacement fails to connect: that goes through the ordinary backoff, not a tight loop.
    live()[1].close()
    expect(live()).toHaveLength(2)
    vi.advanceTimersByTime(WS_RECONNECT_MAX_MS + 5)
    expect(live()).toHaveLength(3)
    sock.close()
  })

  it('close() stops all reconnects', () => {
    const sock = createGatewaySocket(() => {})
    live()[0]._open()
    sock.close()
    const n = live().length
    vi.advanceTimersByTime(WS_WATCHDOG_TIMEOUT_MS + WS_RECONNECT_MAX_MS + 1000)
    expect(live().length).toBe(n)
  })

  it('reconnects after an unexpected close (server restart)', () => {
    const sock = createGatewaySocket(() => {})
    live()[0]._open()
    live()[0].close() // server went away
    vi.advanceTimersByTime(WS_RECONNECT_MAX_MS + 5)
    expect(live().length).toBeGreaterThanOrEqual(2)
    // New socket opens cleanly and resumes pinging.
    live()[live().length - 1]._open()
    vi.advanceTimersByTime(WS_PING_INTERVAL_MS + 5)
    expect(live()[live().length - 1].sent.some((s) => s.includes('"ping"'))).toBe(true)
    sock.close()
  })
})
