import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { renderHook, waitFor } from "@testing-library/react"
import { BLOB_CACHE_MAX_BYTES, BLOB_CACHE_MAX_ENTRY_BYTES, newTabHref, useGatewayMediaSrc } from "../use-gateway-media-src"
import { installGatewayTransport, type GatewayTransport } from "../gateway-transport"
import { mediaResponse } from "@/test/media-response"

function nativeTransport(request: GatewayTransport["request"], profileId = "native:https://gw.example"): GatewayTransport {
  return {
    profile: { id: profileId, origin: "https://gw.example" },
    httpUrl: (path) => `https://gw.example${path}`,
    socketUrl: (path) => `wss://gw.example${path}`,
    openSocket: vi.fn(),
    request,
    navigate: vi.fn(),
  }
}

const png = () => mediaResponse("image/png", "png")
const setNative = () => { (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {} }

describe("useGatewayMediaSrc", () => {
  let restore: (() => void) | null = null
  const created: string[] = []
  const revoked: string[] = []

  beforeEach(() => {
    created.length = 0
    revoked.length = 0
    vi.spyOn(URL, "createObjectURL").mockImplementation(() => {
      const u = `blob:test/${created.length}`
      created.push(u)
      return u
    })
    vi.spyOn(URL, "revokeObjectURL").mockImplementation((u: string) => { revoked.push(u) })
  })

  afterEach(() => {
    restore?.()
    restore = null
    delete (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__
    vi.restoreAllMocks()
  })

  it("keeps the plain URL in a browser", () => {
    const { result } = renderHook(() => useGatewayMediaSrc("/api/files/a"))
    expect(result.current).toEqual({ src: "/api/files/a", failed: false })
  })

  it("points a new tab at the inline picture in a browser, and nowhere in the native shell (which refuses blob: and new windows)", async () => {
    const browser = renderHook(() => useGatewayMediaSrc("/api/files/a"))
    expect(newTabHref("/api/files/a", browser.result.current)).toBe("/api/files/a?inline=1")
    expect(newTabHref("/api/work-items/x/attachments/y", { src: "/api/work-items/x/attachments/y", failed: false })).toBeUndefined()

    setNative()
    restore = installGatewayTransport(nativeTransport(vi.fn(async () => png())))
    const native = renderHook(() => useGatewayMediaSrc("/api/files/native-b"))
    await waitFor(() => expect(native.result.current.src).toBe("blob:test/0"))
    expect(newTabHref("/api/files/native-b", native.result.current)).toBeUndefined()
  })

  it("fetches a gateway path through the transport in the native shell and yields a blob URL", async () => {
    setNative()
    const request = vi.fn(async () => png())
    restore = installGatewayTransport(nativeTransport(request))

    const { result, unmount } = renderHook(() => useGatewayMediaSrc("/api/files/native-a"))
    expect(result.current.src).toBeUndefined()
    await waitFor(() => expect(result.current.src).toBe("blob:test/0"))
    expect(request).toHaveBeenCalledWith("/api/files/native-a", {})
    const [[blob]] = vi.mocked(URL.createObjectURL).mock.calls as [[Blob]]
    expect([blob.size, blob.type]).toEqual([3, "image/png"])
    unmount()
    expect(revoked).toContain("blob:test/0")
  })

  it("takes the absolute form of a gateway file on the active gateway's origin through the transport too, reduced to its path with its query", async () => {
    setNative()
    const request = vi.fn(async () => png())
    restore = installGatewayTransport(nativeTransport(request))
    const { result } = renderHook(() => useGatewayMediaSrc("https://gw.example/api/work-items/TSK-1/attachments/wia_0123456789ab?thumb=1"))
    await waitFor(() => expect(result.current.src).toBe("blob:test/0"))
    expect(request).toHaveBeenCalledWith("/api/work-items/TSK-1/attachments/wia_0123456789ab?thumb=1", {})
  })

  it("leaves an absolute URL on another origin, or one that is not a gateway file, alone in the native shell", () => {
    setNative()
    const request = vi.fn(async () => png())
    restore = installGatewayTransport(nativeTransport(request))
    for (const url of ["https://other.example/api/files/a", "https://gw.example/api/sessions", "https://gw.example/api/files/../x", "//gw.example/api/files/a"]) {
      const { result } = renderHook(() => useGatewayMediaSrc(url))
      expect(result.current).toEqual({ src: url, failed: false })
    }
    expect(request).not.toHaveBeenCalled()
  })

  it("reports failure when the gateway answers an error status", async () => {
    setNative()
    restore = installGatewayTransport(nativeTransport(async () => new Response("nope", { status: 404 })))
    const { result } = renderHook(() => useGatewayMediaSrc("/api/files/native-missing"))
    await waitFor(() => expect(result.current.failed).toBe(true))
    expect(result.current.src).toBeUndefined()
  })

  it("leaves non-gateway URLs alone in the native shell", () => {
    setNative()
    const { result } = renderHook(() => useGatewayMediaSrc("data:image/png;base64,AAAA"))
    expect(result.current).toEqual({ src: "data:image/png;base64,AAAA", failed: false })
  })

  it("serves a second mount from the cache without another request", async () => {
    setNative()
    const request = vi.fn(async () => png())
    restore = installGatewayTransport(nativeTransport(request))

    const first = renderHook(() => useGatewayMediaSrc("/api/files/cache-hit"))
    await waitFor(() => expect(first.result.current.src).toBeDefined())
    first.unmount()
    const second = renderHook(() => useGatewayMediaSrc("/api/files/cache-hit"))
    await waitFor(() => expect(second.result.current.src).toBeDefined())
    expect(request).toHaveBeenCalledTimes(1)
  })

  it("keys the cache by gateway profile", async () => {
    setNative()
    const request = vi.fn(async () => png())
    restore = installGatewayTransport(nativeTransport(request, "native:https://one.example"))
    const one = renderHook(() => useGatewayMediaSrc("/api/files/profile-keyed"))
    await waitFor(() => expect(one.result.current.src).toBeDefined())
    one.unmount()
    restore()

    restore = installGatewayTransport(nativeTransport(request, "native:https://two.example"))
    const two = renderHook(() => useGatewayMediaSrc("/api/files/profile-keyed"))
    await waitFor(() => expect(two.result.current.src).toBeDefined())
    expect(request).toHaveBeenCalledTimes(2)
  })

  it("evicts the oldest blob once the cache holds 32", async () => {
    setNative()
    const request = vi.fn(async () => png())
    restore = installGatewayTransport(nativeTransport(request))
    for (let i = 0; i < 33; i += 1) {
      const view = renderHook(() => useGatewayMediaSrc(`/api/files/evict-${i}`))
      await waitFor(() => expect(view.result.current.src).toBeDefined())
      view.unmount()
    }
    expect(request).toHaveBeenCalledTimes(33)
    const newest = renderHook(() => useGatewayMediaSrc("/api/files/evict-32"))
    await waitFor(() => expect(newest.result.current.src).toBeDefined())
    expect(request).toHaveBeenCalledTimes(33)
    newest.unmount()
    const oldest = renderHook(() => useGatewayMediaSrc("/api/files/evict-0"))
    await waitFor(() => expect(oldest.result.current.src).toBeDefined())
    expect(request).toHaveBeenCalledTimes(34)
  })

  it("holds the cache to a byte budget, dropping the oldest blobs first", async () => {
    setNative()
    const size = BLOB_CACHE_MAX_ENTRY_BYTES - 1024
    const count = Math.floor(BLOB_CACHE_MAX_BYTES / size) + 1
    const request = vi.fn(async () => new Response(new Uint8Array(size), { status: 200 }))
    restore = installGatewayTransport(nativeTransport(request))
    for (let i = 0; i < count; i += 1) {
      const view = renderHook(() => useGatewayMediaSrc(`/api/files/bytes-${i}`))
      await waitFor(() => expect(view.result.current.src).toBeDefined())
      view.unmount()
    }
    expect(request).toHaveBeenCalledTimes(count)
    const newest = renderHook(() => useGatewayMediaSrc(`/api/files/bytes-${count - 1}`))
    await waitFor(() => expect(newest.result.current.src).toBeDefined())
    expect(request).toHaveBeenCalledTimes(count)
    newest.unmount()
    const oldest = renderHook(() => useGatewayMediaSrc("/api/files/bytes-0"))
    await waitFor(() => expect(oldest.result.current.src).toBeDefined())
    expect(request).toHaveBeenCalledTimes(count + 1)
  })

  it("serves a blob over the per-entry limit without remembering it, and keeps the others", async () => {
    setNative()
    const request = vi.fn(async (path: string) => {
      const size = path.includes("huge") ? BLOB_CACHE_MAX_ENTRY_BYTES + 1 : 16
      return new Response(new Uint8Array(size), { status: 200 })
    })
    restore = installGatewayTransport(nativeTransport(request as unknown as GatewayTransport["request"]))
    const small = renderHook(() => useGatewayMediaSrc("/api/files/entry-small"))
    await waitFor(() => expect(small.result.current.src).toBeDefined())
    small.unmount()
    const huge = renderHook(() => useGatewayMediaSrc("/api/files/entry-huge"))
    await waitFor(() => expect(huge.result.current.src).toBeDefined())
    huge.unmount()
    expect(request).toHaveBeenCalledTimes(2)

    const again = renderHook(() => useGatewayMediaSrc("/api/files/entry-huge"))
    await waitFor(() => expect(again.result.current.src).toBeDefined())
    expect(request).toHaveBeenCalledTimes(3)
    again.unmount()
    const smallAgain = renderHook(() => useGatewayMediaSrc("/api/files/entry-small"))
    await waitFor(() => expect(smallAgain.result.current.src).toBeDefined())
    expect(request).toHaveBeenCalledTimes(3)
  })

  it("revokes the object URL and sets no state when unmounted before the fetch resolves", async () => {
    setNative()
    let release: (r: Response) => void = () => {}
    const request = vi.fn(() => new Promise<Response>((resolve) => { release = resolve }))
    restore = installGatewayTransport(nativeTransport(request))
    const { result, unmount } = renderHook(() => useGatewayMediaSrc("/api/files/late"))
    unmount()
    release(png())
    await waitFor(() => expect(created).toHaveLength(1))
    expect(revoked).toContain(created[0])
    expect(result.current.src).toBeUndefined()
  })

  it("never hands back a revoked blob URL when the url goes A, B (in flight), A", async () => {
    setNative()
    const request = vi.fn((path: string) => (path.endsWith("/race-a") ? Promise.resolve(png()) : new Promise<Response>(() => {})))
    restore = installGatewayTransport(nativeTransport(request as GatewayTransport["request"]))
    const seen: Array<string | undefined> = []
    const { result, rerender } = renderHook(({ url }) => {
      const value = useGatewayMediaSrc(url)
      seen.push(value.src)
      return value
    }, { initialProps: { url: "/api/files/race-a" } })

    await waitFor(() => expect(result.current.src).toBe("blob:test/0"))
    rerender({ url: "/api/files/race-b" })
    rerender({ url: "/api/files/race-a" })
    await waitFor(() => expect(result.current.src).toBe("blob:test/1"))

    const live = seen.slice(seen.indexOf("blob:test/0") + 1).filter((s) => s !== undefined)
    for (const src of live) expect(revoked.includes(src!) && src === "blob:test/0").toBe(false)
  })
})
