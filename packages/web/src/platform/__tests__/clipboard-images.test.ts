// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest"
import { readUnreportedImages } from "../clipboard-images"

const WEBKIT_GTK = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/60.5 Safari/605.1.15"
const CHROME_LINUX = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36"
const FIREFOX_LINUX = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0"
const SAFARI_MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15"

function browser(userAgent: string, items: Record<string, string>[] | null) {
  const read = vi.fn(async () => (items ?? []).map((item) => ({
    types: Object.keys(item),
    getType: async (type: string) => new Blob([item[type]], { type }),
  })))
  vi.stubGlobal("navigator", { userAgent, clipboard: items ? { read } : undefined })
  return read
}

const event = (...types: string[]) => ({ types, items: [], files: [] }) as unknown as DataTransfer

afterEach(() => vi.unstubAllGlobals())

describe("images a paste event does not report", () => {
  it("reads a copied image WebKitGTK leaves out of the event", async () => {
    browser(WEBKIT_GTK, [{ "image/png": "png-bytes" }])
    const images = await readUnreportedImages(event())
    expect(images?.map((file) => [file.name, file.type, file.size])).toEqual([["pasted-image.png", "image/png", 9]])
  })

  it("reads the image beside the markup a browser copies with it, once", async () => {
    browser(WEBKIT_GTK, [{ "text/html": "<img>", "image/png": "png", "image/webp": "webp" }])
    const images = await readUnreportedImages(event("text/html"))
    expect(images?.map((file) => file.type)).toEqual(["image/png"])
  })

  it("finds nothing on a clipboard with no image", async () => {
    browser(WEBKIT_GTK, [{ "text/html": "<b>x</b>" }, {}])
    expect(await readUnreportedImages(event("text/html"))).toEqual([])
  })

  it("leaves a paste with plain text alone", () => {
    const read = browser(WEBKIT_GTK, [{ "text/plain": "hi", "image/png": "png" }])
    expect(readUnreportedImages(event("text/plain"))).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })

  it.each([["Chromium", CHROME_LINUX], ["Firefox", FIREFOX_LINUX], ["Safari on macOS", SAFARI_MAC]])(
    "never asks %s, whose events do carry the image",
    (_name, userAgent) => {
      const read = browser(userAgent, [{ "image/png": "png" }])
      expect(readUnreportedImages(event())).toBeNull()
      expect(read).not.toHaveBeenCalled()
    },
  )

  it("does nothing where the async clipboard is missing", () => {
    browser(WEBKIT_GTK, null)
    expect(readUnreportedImages(event())).toBeNull()
  })
})
