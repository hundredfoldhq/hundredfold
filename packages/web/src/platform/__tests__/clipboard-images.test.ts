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

/** A paste into a field, then the browser's word on what it inserts ("" for an image alone), as WebKitGTK orders them. */
function pasteInto(data: DataTransfer, inserts: string | null) {
  const field = document.createElement("textarea")
  const images = readUnreportedImages(data, field)
  const before = new InputEvent("beforeinput", { inputType: "insertFromPaste", data: inserts, cancelable: true })
  if (inserts !== null) field.dispatchEvent(before)
  return { images, before }
}

afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

describe("images a paste event does not report", () => {
  it("reads a copied image WebKitGTK leaves out of the event", async () => {
    browser(WEBKIT_GTK, [{ "image/png": "png-bytes" }])
    const images = await pasteInto(event(), "").images
    expect(images?.map((file) => [file.name, file.type, file.size])).toEqual([["pasted-image.png", "image/png", 9]])
  })

  it("reads the image beside the markup a browser copies with it, once", async () => {
    browser(WEBKIT_GTK, [{ "text/html": "<img>", "image/png": "png", "image/webp": "webp" }])
    const images = await pasteInto(event("text/html"), "").images
    expect(images?.map((file) => file.type)).toEqual(["image/png"])
  })

  // The event does not list the text when an image is beside it, and the async clipboard does not always either.
  it.each([["alone", event()], ["with markup", event("text/html")]])(
    "leaves the picture of copied text behind when the text is pasted (%s)",
    async (_name, data) => {
      browser(WEBKIT_GTK, [{ "image/png": "png" }])
      const { images, before } = pasteInto(data, "Q1\t100")
      expect(await images).toEqual([])
      expect(before.defaultPrevented).toBe(false)
    },
  )

  it("keeps selected text when there is only an image to paste over it", () => {
    browser(WEBKIT_GTK, [{ "image/png": "png" }])
    expect(pasteInto(event(), "").before.defaultPrevented).toBe(true)
  })

  it("reports a failed read only when no text was pasted", async () => {
    const read = browser(WEBKIT_GTK, [])
    read.mockRejectedValue(new DOMException("no", "NotAllowedError"))
    await expect(pasteInto(event("text/uri-list"), "file:///a.png").images).resolves.toEqual([])
    await expect(pasteInto(event(), "").images).rejects.toThrow("no")
  })

  it("waits for the paste itself, not for typing, and not for ever", async () => {
    vi.useFakeTimers()
    browser(WEBKIT_GTK, [{ "image/png": "png" }])
    const field = document.createElement("textarea")
    const images = readUnreportedImages(event(), field)
    field.dispatchEvent(new InputEvent("beforeinput", { inputType: "insertText", data: "x" }))
    await vi.advanceTimersByTimeAsync(1000)
    expect(await images).toHaveLength(1)
  })

  it("finds nothing on a clipboard with no image", async () => {
    browser(WEBKIT_GTK, [{ "text/html": "<b>x</b>" }, {}])
    expect(await pasteInto(event("text/html"), "").images).toEqual([])
  })

  it("does not read the clipboard for a paste the event says is text", () => {
    const read = browser(WEBKIT_GTK, [{ "text/plain": "hi" }])
    expect(pasteInto(event("text/plain"), "hi").images).toBeNull()
    expect(read).not.toHaveBeenCalled()
  })

  it.each([["Chromium", CHROME_LINUX], ["Firefox", FIREFOX_LINUX], ["Safari on macOS", SAFARI_MAC]])(
    "never asks %s, whose events do carry the image",
    (_name, userAgent) => {
      const read = browser(userAgent, [{ "image/png": "png" }])
      expect(pasteInto(event(), "").images).toBeNull()
      expect(read).not.toHaveBeenCalled()
    },
  )

  it("does nothing where the async clipboard is missing", () => {
    browser(WEBKIT_GTK, null)
    expect(pasteInto(event(), "").images).toBeNull()
  })
})
