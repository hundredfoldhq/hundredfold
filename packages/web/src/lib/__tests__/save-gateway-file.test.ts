import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { canSaveFiles, saveGatewayFile, saveGatewayFileReport } from "../save-gateway-file"
import { installGatewayTransport, type GatewayTransport } from "../gateway-transport"

const file = { url: "/api/files/doc-1", name: "spec.pdf" }
let restore: (() => void) | null = null
const requests: string[] = []

function transport(): GatewayTransport {
  return {
    profile: { id: "browser:http://localhost", origin: "http://localhost" },
    httpUrl: (path) => `http://localhost${path}`,
    socketUrl: (path) => `ws://localhost${path}`,
    openSocket: () => { throw new Error("unused") },
    request: async (path) => { requests.push(path); return new Response("pdf", { status: 200, headers: { "content-type": "application/pdf" } }) },
    navigate: () => {},
  }
}

/** The share API on the real navigator (an object made from it loses jsdom's getters), removed again after the test. */
function stubShare(share: (data: ShareData) => Promise<void>, canShare: (data: ShareData) => boolean = () => true) {
  Object.defineProperty(navigator, "share", { value: share, configurable: true })
  Object.defineProperty(navigator, "canShare", { value: canShare, configurable: true })
}

function matchMedia(matches: Record<string, boolean>) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: Object.entries(matches).some(([key, on]) => on && query.includes(key)), media: query, addEventListener() {}, removeEventListener() {} }))
}

beforeEach(() => {
  requests.length = 0
  restore = installGatewayTransport(transport())
  vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:test/1")
  vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {})
})
afterEach(() => {
  restore?.()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  Reflect.deleteProperty(navigator, "share")
  Reflect.deleteProperty(navigator, "canShare")
  delete (window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__
})

describe("saving a gateway file", () => {
  it("downloads a blob on a desktop browser, with the file's name, without navigating or opening a window", async () => {
    matchMedia({})
    const open = vi.spyOn(window, "open").mockReturnValue(null)
    const clicked: HTMLAnchorElement[] = []
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) { clicked.push(this) })
    expect(await saveGatewayFile(file)).toBe("saved")
    expect(requests).toEqual(["/api/files/doc-1"])
    expect(clicked).toHaveLength(1)
    expect(clicked[0].getAttribute("download")).toBe("spec.pdf")
    expect(clicked[0].getAttribute("href")).toBe("blob:test/1")
    expect(clicked[0].getAttribute("target")).toBeNull()
    expect(open).not.toHaveBeenCalled()
    expect(document.querySelector("a[download]")).toBeNull()
  })

  it("shares the fetched File through the share sheet where the platform has one and the app is installed", async () => {
    matchMedia({ standalone: true })
    const share = vi.fn(async () => {})
    stubShare(share)
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    expect(await saveGatewayFile(file)).toBe("shared")
    const [data] = share.mock.calls[0] as unknown as [{ files: File[]; title?: string }]
    expect(data.files).toHaveLength(1)
    expect(data.files[0].name).toBe("spec.pdf")
    expect(data.files[0].type).toBe("application/pdf")
    expect(click).not.toHaveBeenCalled()
  })

  it("uses bytes the caller already holds, without another request (the share sheet must be asked inside the tap)", async () => {
    matchMedia({ standalone: true })
    const share = vi.fn(async () => {})
    stubShare(share)
    expect(await saveGatewayFile(file, new Blob(["pdf"], { type: "application/pdf" }))).toBe("shared")
    expect(requests).toEqual([])
  })

  it("keeps a desktop browser that can share files downloading, as a person at a desk expects", async () => {
    matchMedia({})
    const share = vi.fn(async () => {})
    stubShare(share)
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    expect(await saveGatewayFile(file)).toBe("saved")
    expect(share).not.toHaveBeenCalled()
  })

  it("reports a cancelled share as cancelled, not as an error", async () => {
    matchMedia({ standalone: true })
    const share = vi.fn(async () => { throw new DOMException("cancelled", "AbortError") })
    stubShare(share)
    expect(await saveGatewayFile(file)).toBe("cancelled")
  })

  it("in an installed app never falls back to a blob download when the share sheet refuses: it holds the bytes and shares inside the next tap", async () => {
    matchMedia({ standalone: true })
    const share = vi.fn()
      .mockRejectedValueOnce(new DOMException("activation lapsed", "NotAllowedError"))
      .mockResolvedValueOnce(undefined)
    stubShare(share)
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    expect(await saveGatewayFile(file)).toBe("retry")
    expect(click).not.toHaveBeenCalled()
    expect(requests).toEqual(["/api/files/doc-1"])
    expect(await saveGatewayFile(file)).toBe("shared")
    expect(requests).toEqual(["/api/files/doc-1"])
    expect(click).not.toHaveBeenCalled()
  })

  it("asks the share sheet again only once: a second refusal is a failed Save, and the next tap starts over", async () => {
    matchMedia({ standalone: true })
    const denied = () => new DOMException("activation lapsed", "NotAllowedError")
    const share = vi.fn().mockRejectedValueOnce(denied()).mockRejectedValueOnce(denied()).mockRejectedValueOnce(denied()).mockResolvedValue(undefined)
    stubShare(share)
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    expect(await saveGatewayFile(file)).toBe("retry")
    expect(await saveGatewayFile(file)).toBe("failed")
    expect(share).toHaveBeenCalledTimes(2)
    expect(requests).toEqual(["/api/files/doc-1"])
    expect(await saveGatewayFile(file)).toBe("retry")
    expect(requests).toEqual(["/api/files/doc-1", "/api/files/doc-1"])
    expect(await saveGatewayFile(file)).toBe("shared")
    expect(click).not.toHaveBeenCalled()
  })

  it("in an installed app says Save failed, and does not ask for a retry, when the share sheet fails for any other reason", async () => {
    matchMedia({ standalone: true })
    const share = vi.fn().mockRejectedValue(new DOMException("no space", "DataError"))
    stubShare(share)
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    expect(await saveGatewayFile(file)).toBe("failed")
    expect(await saveGatewayFile(file)).toBe("failed")
    expect(share).toHaveBeenCalledTimes(2)
    expect(requests).toEqual(["/api/files/doc-1", "/api/files/doc-1"])
    expect(click).not.toHaveBeenCalled()
  })

  it("in an installed app says Save failed when the share sheet reports the files unsupported", async () => {
    matchMedia({ standalone: true })
    // canShare is true for the capability probe and false once the real file is offered, which the platform reports as unsupported.
    let probed = false
    stubShare(vi.fn(), () => { const answer = !probed; probed = true; return answer })
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    const outcome = await saveGatewayFile(file)
    expect(outcome).toBe("failed")
    expect(click).not.toHaveBeenCalled()
  })

  it("keeps a cancelled share cancelled, and forgets the held bytes", async () => {
    matchMedia({ standalone: true })
    const share = vi.fn()
      .mockRejectedValueOnce(new DOMException("activation lapsed", "NotAllowedError"))
      .mockRejectedValueOnce(new DOMException("cancelled", "AbortError"))
      .mockRejectedValueOnce(new DOMException("activation lapsed", "NotAllowedError"))
      .mockResolvedValue(undefined)
    stubShare(share)
    expect(await saveGatewayFile(file)).toBe("retry")
    expect(await saveGatewayFile(file)).toBe("cancelled")
    expect(await saveGatewayFile(file)).toBe("retry")
    expect(await saveGatewayFile(file)).toBe("shared")
  })

  it("keeps a phone browser tab downloading when the share sheet refuses, as a tab has a download that stays put", async () => {
    matchMedia({ "pointer: coarse": true })
    stubShare(vi.fn(async () => { throw new DOMException("activation lapsed", "NotAllowedError") }))
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    expect(await saveGatewayFile(file)).toBe("saved")
    expect(click).toHaveBeenCalledTimes(1)
  })

  it("in a home-screen app with no file share sheet says saving is unavailable, and offers no control", async () => {
    matchMedia({ standalone: true })
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    expect(canSaveFiles()).toBe(false)
    expect(await saveGatewayFile(file)).toBe("unavailable")
    expect(click).not.toHaveBeenCalled()
  })

  it("in the native shell never downloads: with no share sheet it says so, and the control is not offered", async () => {
    matchMedia({})
    ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = {}
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    expect(canSaveFiles()).toBe(false)
    expect(await saveGatewayFile(file)).toBe("unavailable")
    expect(click).not.toHaveBeenCalled()
  })

  it("holds the bytes of a file that changes only for the same state of it, and not for long", async () => {
    matchMedia({ standalone: true })
    const denied = () => new DOMException("activation lapsed", "NotAllowedError")
    stubShare(vi.fn().mockRejectedValueOnce(denied()).mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(denied()).mockRejectedValueOnce(denied()).mockRejectedValueOnce(denied()).mockResolvedValue(undefined))
    const url = "/api/human-notes/n1/export"
    const first = { url, name: "note.zip", version: "1" }
    vi.useFakeTimers()
    try {
      // The second tap, soon after, has the bytes already.
      expect(await saveGatewayFile(first)).toBe("retry")
      expect(await saveGatewayFile(first)).toBe("shared")
      expect(requests).toEqual([url])
      // Another state of it is asked for afresh.
      expect(await saveGatewayFile(first)).toBe("retry")
      expect(await saveGatewayFile({ ...first, version: "2" })).toBe("retry")
      expect(requests).toEqual([url, url, url])
      // And so is the same state, later on.
      vi.advanceTimersByTime(30_000)
      expect(await saveGatewayFile({ ...first, version: "2" })).toBe("retry")
      expect(requests).toEqual([url, url, url, url])
    } finally {
      vi.useRealTimers()
    }
  })

  it("asks about the type of file it is to save, which a share sheet may not take", () => {
    matchMedia({ standalone: true })
    stubShare(vi.fn(async () => {}), ({ files }) => files?.[0]?.type !== "application/zip")
    expect(canSaveFiles()).toBe(true)
    expect(canSaveFiles("note.zip", "application/zip")).toBe(false)
  })

  it("says so where the answer is more than the shell fetches", async () => {
    matchMedia({})
    restore?.()
    restore = installGatewayTransport({ ...transport(), request: async () => { throw { code: "response-too-large" } } })
    expect(await saveGatewayFileReport(file)).toEqual({ outcome: "failed", message: "This is too large to save here", tooLarge: true })
  })

  it("fails without side effects when the gateway refuses the file", async () => {
    matchMedia({})
    restore?.()
    restore = installGatewayTransport({ ...transport(), request: async () => new Response("no", { status: 403 }) })
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    expect(await saveGatewayFile(file)).toBe("failed")
    expect(click).not.toHaveBeenCalled()
  })
})
