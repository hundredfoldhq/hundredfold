import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"
import { isDesktopShell, prefersShareSheet } from "../app-shell"
import { canSaveFiles, saveGatewayFile, saveGatewayFileReport, shellSavesFiles } from "../save-gateway-file"
import { installGatewayTransport, type GatewayTransport } from "../gateway-transport"
import type { HundredfoldNativeBridge } from "@/platform/native-bridge"

const file = { url: "/api/files/doc-1", name: "spec.docx" }
let restore: (() => void) | null = null
const requests: string[] = []

function transport(): GatewayTransport {
  return {
    profile: { id: "native:http://127.0.0.1:7779", origin: "http://127.0.0.1:7779" },
    httpUrl: (path) => `http://127.0.0.1:7779${path}`,
    socketUrl: (path) => `ws://127.0.0.1:7779${path}`,
    openSocket: () => { throw new Error("unused") },
    request: async (path) => { requests.push(path); return new Response("docx", { status: 200, headers: { "content-type": "application/octet-stream" } }) },
    navigate: () => {},
  }
}

function matchMedia(matches: Record<string, boolean>) {
  vi.stubGlobal("matchMedia", (query: string) => ({ matches: Object.entries(matches).some(([key, on]) => on && query.includes(key)), media: query, addEventListener() {}, removeEventListener() {} }))
}

/** The share API as a macOS WKWebView offers it: present, and willing to take a file. */
function stubShare(share: (data: ShareData) => Promise<void>) {
  Object.defineProperty(navigator, "share", { value: share, configurable: true })
  Object.defineProperty(navigator, "canShare", { value: () => true, configurable: true })
}

type Platform = NonNullable<HundredfoldNativeBridge["platform"]>
function shell(platform: Platform | undefined, saveToDownloads?: HundredfoldNativeBridge["saveToDownloads"]) {
  ;(window as { __HUNDREDFOLD_NATIVE__?: unknown }).__HUNDREDFOLD_NATIVE__ = { runtime: "tauri", platform, saveToDownloads }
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

describe.each(["macos", "windows", "linux"] as const)("saving a gateway file in the %s desktop shell", (platform) => {
  it("writes it to Downloads through the shell, with no share sheet, no download link and no fetch by the page", async () => {
    matchMedia({})
    const share = vi.fn(async () => {})
    stubShare(share)
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    const open = vi.spyOn(window, "open").mockReturnValue(null)
    const save = vi.fn(async () => ({ fileName: "spec (1).docx", directory: "/home/u/Downloads" }))
    shell(platform, save)
    expect(isDesktopShell()).toBe(true)
    expect(prefersShareSheet()).toBe(false)
    expect(canSaveFiles()).toBe(true)
    const report = await saveGatewayFileReport(file)
    expect(report).toEqual({ outcome: "saved", message: "Saved spec (1).docx to Downloads" })
    expect(save).toHaveBeenCalledWith({ target: { origin: "http://127.0.0.1:7779" }, path: "/api/files/doc-1", fileName: "spec.docx" })
    expect(share).not.toHaveBeenCalled()
    expect(click).not.toHaveBeenCalled()
    expect(open).not.toHaveBeenCalled()
    expect(requests).toEqual([])
  })

  it("hands the shell an address and a name only: no bytes, no credential, no query", async () => {
    matchMedia({})
    const save = vi.fn(async () => ({ fileName: "spec.docx", directory: "/d" }))
    shell(platform, save)
    await saveGatewayFile(file, new Blob(["already held"]))
    const [input] = save.mock.calls[0] as unknown as [Record<string, unknown>]
    expect(Object.keys(input).sort()).toEqual(["fileName", "path", "target"])
    expect(JSON.stringify(input)).not.toMatch(/token|cookie|authorization|\?/i)
    expect(requests).toEqual([])
  })

  it("reports each way the shell can fail, in words, as a failed save", async () => {
    matchMedia({})
    shell(platform, vi.fn()
      .mockRejectedValueOnce({ code: "downloads-unavailable", message: "x" })
      .mockRejectedValueOnce({ code: "download-refused", message: "x" })
      .mockRejectedValueOnce({ code: "transport-failed", message: "x" })
      .mockRejectedValueOnce({ code: "download-failed", message: "x" })
      .mockRejectedValueOnce(new Error("boom")))
    const messages: Array<string | undefined> = []
    for (let i = 0; i < 5; i += 1) {
      const report = await saveGatewayFileReport(file)
      expect(report.outcome).toBe("failed")
      messages.push(report.message)
    }
    expect(messages).toEqual([
      "Couldn't find your Downloads folder",
      "The gateway didn't serve this file",
      "The download was interrupted",
      "Couldn't write to your Downloads folder",
      "Couldn't save this file",
    ])
  })

  it("is the same through the outcome-only entry point", async () => {
    matchMedia({})
    shell(platform, vi.fn(async () => ({ fileName: "spec.docx", directory: "/d" })))
    expect(await saveGatewayFile(file)).toBe("saved")
  })

  it("a shell that predates the Downloads command keeps the share sheet it had, and its old labels", async () => {
    matchMedia({})
    const share = vi.fn(async () => {})
    stubShare(share)
    shell(platform)
    expect(isDesktopShell()).toBe(true)
    expect(shellSavesFiles()).toBe(false)
    expect(prefersShareSheet()).toBe(true)
    expect(canSaveFiles()).toBe(true)
    expect(await saveGatewayFile(file)).toBe("shared")
    expect(share).toHaveBeenCalledTimes(1)
  })

  it("an older shell with no share sheet either says saving is unavailable and offers no Save, as before", async () => {
    matchMedia({})
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    shell(platform)
    expect(canSaveFiles()).toBe(false)
    expect(await saveGatewayFile(file)).toBe("unavailable")
    expect(click).not.toHaveBeenCalled()
  })

  it("names the two ways a pairing or a redirect can fail", async () => {
    matchMedia({})
    shell(platform, vi.fn().mockRejectedValueOnce({ code: "not-paired" }).mockRejectedValueOnce({ code: "redirect-denied" }))
    expect((await saveGatewayFileReport(file)).message).toBe("This workspace isn't paired any more: pair it again to save files")
    expect((await saveGatewayFileReport(file)).message).toBe("The gateway didn't serve this file")
  })
})

describe("saving a gateway file where the share sheet or a download is still the way", () => {
  it.each(["ios", "android"] as const)("the %s shell shares the fetched File, even if its bridge somehow had a Downloads command", async (platform) => {
    matchMedia({})
    const share = vi.fn(async () => {})
    stubShare(share)
    const save = vi.fn(async () => ({ fileName: "x", directory: "/d" }))
    shell(platform, save)
    expect(isDesktopShell()).toBe(false)
    expect(prefersShareSheet()).toBe(true)
    expect(await saveGatewayFile(file)).toBe("shared")
    expect(share).toHaveBeenCalledTimes(1)
    expect(save).not.toHaveBeenCalled()
    expect(requests).toEqual(["/api/files/doc-1"])
  })

  it.each(["ios", "android"] as const)("the %s shell still holds the bytes for one more tap when its share sheet says the activation lapsed", async (platform) => {
    matchMedia({})
    stubShare(vi.fn().mockRejectedValueOnce(new DOMException("lapsed", "NotAllowedError")).mockResolvedValueOnce(undefined))
    shell(platform)
    expect(await saveGatewayFile(file)).toBe("retry")
    expect(await saveGatewayFile(file)).toBe("shared")
    expect(requests).toEqual(["/api/files/doc-1"])
  })

  it("a shell that does not say which OS it runs on keeps the share-sheet model", async () => {
    matchMedia({})
    stubShare(vi.fn(async () => {}))
    shell(undefined)
    expect(isDesktopShell()).toBe(false)
    expect(await saveGatewayFile(file)).toBe("shared")
  })

  it("a home-screen PWA shares, as it did", async () => {
    matchMedia({ standalone: true })
    const share = vi.fn(async () => {})
    stubShare(share)
    expect(prefersShareSheet()).toBe(true)
    expect(await saveGatewayFile(file)).toBe("shared")
    expect(share).toHaveBeenCalledTimes(1)
  })

  it("a desktop browser tab downloads a blob even when it can share files", async () => {
    matchMedia({})
    const share = vi.fn(async () => {})
    stubShare(share)
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {})
    expect(prefersShareSheet()).toBe(false)
    expect(await saveGatewayFileReport(file)).toEqual({ outcome: "saved" })
    expect(click).toHaveBeenCalledTimes(1)
    expect(share).not.toHaveBeenCalled()
  })

  it("a phone browser tab shares", async () => {
    matchMedia({ "pointer: coarse": true })
    const share = vi.fn(async () => {})
    stubShare(share)
    expect(prefersShareSheet()).toBe(true)
    expect(await saveGatewayFile(file)).toBe("shared")
  })
})
