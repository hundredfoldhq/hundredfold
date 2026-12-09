import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { renderHook, waitFor } from "@testing-library/react"
import { useGatewayMediaSrc } from "../use-gateway-media-src"
import { installGatewayTransport, type GatewayTransport } from "../gateway-transport"

function nativeTransport(request: GatewayTransport["request"]): GatewayTransport {
  return {
    profile: { id: "native:https://gw.example", origin: "https://gw.example" },
    httpUrl: (path) => `https://gw.example${path}`,
    socketUrl: (path) => `wss://gw.example${path}`,
    openSocket: vi.fn(),
    request,
    navigate: vi.fn(),
  }
}

describe("useGatewayMediaSrc", () => {
  let restore: (() => void) | null = null
  const created: string[] = []
  const revoked: string[] = []

  beforeEach(() => {
    created.length = 0
    revoked.length = 0
    vi.stubGlobal("URL", Object.assign(URL, {
      createObjectURL: vi.fn(() => { const u = `blob:test/${created.length}`; created.push(u); return u }),
      revokeObjectURL: vi.fn((u: string) => { revoked.push(u) }),
    }))
  })

  afterEach(() => {
    restore?.()
    restore = null
    delete (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__
    vi.unstubAllGlobals()
  })

  it("keeps the plain URL in a browser", () => {
    const { result } = renderHook(() => useGatewayMediaSrc("/api/files/a"))
    expect(result.current).toEqual({ src: "/api/files/a", failed: false })
  })

  it("fetches a gateway path through the transport in the native shell and yields a blob URL", async () => {
    ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {}
    const request = vi.fn(async () => new Response(new Blob(["png"], { type: "image/png" }), { status: 200 }))
    restore = installGatewayTransport(nativeTransport(request))

    const { result, unmount } = renderHook(() => useGatewayMediaSrc("/api/files/native-a"))
    expect(result.current.src).toBeUndefined()
    await waitFor(() => expect(result.current.src).toBe("blob:test/0"))
    expect(request).toHaveBeenCalledWith("/api/files/native-a", {})
    unmount()
    expect(revoked).toContain("blob:test/0")
  })

  it("reports failure when the gateway answers an error status", async () => {
    ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {}
    restore = installGatewayTransport(nativeTransport(async () => new Response("nope", { status: 404 })))
    const { result } = renderHook(() => useGatewayMediaSrc("/api/files/native-missing"))
    await waitFor(() => expect(result.current.failed).toBe(true))
    expect(result.current.src).toBeUndefined()
  })

  it("leaves non-gateway URLs alone in the native shell", () => {
    ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {}
    const { result } = renderHook(() => useGatewayMediaSrc("data:image/png;base64,AAAA"))
    expect(result.current).toEqual({ src: "data:image/png;base64,AAAA", failed: false })
  })
})
