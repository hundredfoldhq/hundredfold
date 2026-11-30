import { describe, expect, it, vi } from "vitest"
import type { HundredfoldNativeBridge, NativeStreamEvent } from "@/platform/native-bridge"
import { GATEWAY_SOCKET_CLOSED, GATEWAY_SOCKET_OPEN } from "../gateway-transport"
import { createNativeGatewayTransport, pairNativeGateway } from "../native-gateway-transport"

function fakeBridge(): HundredfoldNativeBridge & { request: ReturnType<typeof vi.fn>; stream: ReturnType<typeof vi.fn> } {
  return {
    runtime: "tauri",
    pair: vi.fn(async ({ target }) => ({ origin: target.origin, device: { id: "device-a", name: "Mac app" } })),
    request: vi.fn(async () => ({ status: 200, headers: [{ name: "content-type", value: "application/json" }], bodyBase64: btoa('{"ok":true}') })),
    stream: vi.fn(async (_input: unknown, onEvent: (event: NativeStreamEvent) => void) => {
      queueMicrotask(() => onEvent({ event: "opened", streamId: "stream-1" }))
      return { streamId: "stream-1" }
    }),
    forget: vi.fn(async () => ({ localRemoved: true, remoteRevoked: true })),
  }
}

describe("native gateway transport", () => {
  it("pairs and requests through the bridge without exposing a credential", async () => {
    const bridge = fakeBridge()
    await expect(pairNativeGateway("http://127.0.0.1:7779", "ABCD-EFGH", bridge)).resolves.toEqual({
      origin: "http://127.0.0.1:7779",
      device: { id: "device-a", name: "Mac app" },
    })
    const transport = createNativeGatewayTransport("http://127.0.0.1:7779", bridge)
    await expect((await transport.request("/api/sessions")).json()).resolves.toEqual({ ok: true })
    expect(bridge.request).toHaveBeenCalledWith(expect.objectContaining({
      target: { origin: "http://127.0.0.1:7779" },
      path: "/api/sessions",
    }))
    expect(JSON.stringify(bridge.request.mock.calls)).not.toContain("cookie")
  })

  it("maps native stream events onto the socket contract", async () => {
    const bridge = fakeBridge()
    const socket = createNativeGatewayTransport("http://127.0.0.1:7779", bridge).openSocket("/ws")
    const opened = vi.fn()
    socket.onopen = opened
    await vi.waitFor(() => expect(socket.readyState).toBe(GATEWAY_SOCKET_OPEN))
    expect(opened).toHaveBeenCalledOnce()
    expect(bridge.stream).toHaveBeenCalledWith(
      { action: "open", target: { origin: "http://127.0.0.1:7779" }, path: "/ws" },
      expect.any(Function),
    )
  })

  describe("a shell that spells the stream keys in snake case", () => {
    function legacyBridge() {
      const bridge = fakeBridge()
      bridge.stream.mockImplementation(async (input: { action: string }, onEvent: (event: unknown) => void) => {
        if (input.action === "open") queueMicrotask(() => onEvent({ event: "opened", stream_id: "stream-1" }))
        return { streamId: "stream-1" }
      })
      return { bridge }
    }

    it("keeps the stream id when the opened event carries it as stream_id, so the socket can send", async () => {
      const { bridge } = legacyBridge()
      const socket = createNativeGatewayTransport("http://127.0.0.1:7779", bridge).openSocket("/ws")
      await vi.waitFor(() => expect(socket.readyState).toBe(GATEWAY_SOCKET_OPEN))
      expect(() => socket.send(JSON.stringify({ event: "ping" }))).not.toThrow()
      // Both spellings go out, so a shell of either age reads the one it knows.
      expect(bridge.stream).toHaveBeenCalledWith(
        { action: "send", streamId: "stream-1", stream_id: "stream-1", text: '{"event":"ping"}' },
        expect.any(Function),
      )
    })

    it("does not lose the id when an opened event has none at all", async () => {
      const bridge = fakeBridge()
      bridge.stream.mockImplementation(async (input: { action: string }, onEvent: (event: unknown) => void) => {
        if (input.action === "open") queueMicrotask(() => onEvent({ event: "opened" }))
        return { streamId: "stream-1" }
      })
      const socket = createNativeGatewayTransport("http://127.0.0.1:7779", bridge).openSocket("/ws")
      await vi.waitFor(() => expect(socket.readyState).toBe(GATEWAY_SOCKET_OPEN))
      expect(() => socket.send("x")).not.toThrow()
    })

    it("reads bytes_base64 on a message", async () => {
      const bridge = fakeBridge()
      let emit!: (event: unknown) => void
      bridge.stream.mockImplementation(async (_input: unknown, onEvent: (event: unknown) => void) => {
        emit = onEvent
        queueMicrotask(() => onEvent({ event: "opened", stream_id: "stream-1" }))
        return { streamId: "stream-1" }
      })
      const socket = createNativeGatewayTransport("http://127.0.0.1:7779", bridge).openSocket("/ws")
      socket.binaryType = "arraybuffer"
      const received: unknown[] = []
      socket.onmessage = (event) => received.push(event.data)
      await vi.waitFor(() => expect(socket.readyState).toBe(GATEWAY_SOCKET_OPEN))
      emit({ event: "message", stream_id: "stream-1", bytes_base64: btoa("hi") })
      expect(received).toHaveLength(1)
      expect(new TextDecoder().decode(received[0] as ArrayBuffer)).toBe("hi")
    })
  })

  it("closes a native stream that finishes opening after the socket was closed", async () => {
    let resolveOpen!: (receipt: { streamId: string }) => void
    const bridge = fakeBridge()
    bridge.stream.mockImplementationOnce(() => new Promise((resolve) => { resolveOpen = resolve }))
    const socket = createNativeGatewayTransport("http://127.0.0.1:7779", bridge).openSocket("/ws")

    socket.close()
    resolveOpen({ streamId: "late-stream" })

    await vi.waitFor(() => expect(bridge.stream).toHaveBeenCalledWith(
      { action: "close", streamId: "late-stream", stream_id: "late-stream" },
      expect.any(Function),
    ))
    expect(socket.readyState).toBe(GATEWAY_SOCKET_CLOSED)
  })

  it("constructs fetch-compatible responses for statuses that cannot have a body", async () => {
    const bridge = fakeBridge()
    bridge.request.mockResolvedValueOnce({ status: 204, headers: [], bodyBase64: "" })
    const transport = createNativeGatewayTransport("http://127.0.0.1:7779", bridge)

    const response = await transport.request("/api/no-content")

    expect(response.status).toBe(204)
    await expect(response.text()).resolves.toBe("")
  })

  it("rejects full URLs and unsafe paths before IPC", async () => {
    const bridge = fakeBridge()
    const transport = createNativeGatewayTransport("http://127.0.0.1:7779", bridge)
    await expect(transport.request("http://192.168.1.4/api/sessions")).rejects.toThrow(/root-relative/)
    expect(() => transport.openSocket("//192.168.1.4/ws")).toThrow(/root-relative/)
    expect(bridge.request).not.toHaveBeenCalled()
  })
})
