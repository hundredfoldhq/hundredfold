import { detectRuntime } from "./runtime"

/** How long to wait for the browser to say what a paste inserts. It normally takes a few milliseconds. */
const PASTE_SETTLES_MS = 1000

/**
 * The images a paste event did not mention, or null when this browser's events can be trusted and nothing needs reading.
 *
 * WebKitGTK, the web view of the Linux desktop app, fires `paste` for a copied image with nothing in it: no `items`, no
 * `files`, and at most the `text/html` a browser put beside the picture. Its async clipboard does list the image, and
 * lets a page read it without asking while the paste is being handled, so call this from the handler, before any await.
 *
 * Only there: Chromium and Firefox describe a pasted image in the event, and would answer this read with a permission
 * prompt.
 *
 * Text wins over a picture of it (spreadsheet cells are copied as both), and resolves to no images. The event cannot
 * say so: WebKitGTK leaves the text out of `types` as well when an image is beside it. What `field` is about to insert can.
 */
export function readUnreportedImages(data: DataTransfer | null | undefined, field: HTMLElement): Promise<File[]> | null {
  if (!data || Array.from(data.types ?? []).includes("text/plain")) return null
  const { os, engine } = detectRuntime()
  if (os !== "linux" || engine !== "webkit") return null
  // Absent on an insecure origin.
  if (typeof navigator.clipboard?.read !== "function") return null
  return imagesUnlessText(navigator.clipboard.read().then(imagesIn), pastesText(field))
}

async function imagesUnlessText(images: Promise<File[]>, text: Promise<boolean>): Promise<File[]> {
  // A read that fails matters only when no text was pasted; until that is known, it is not an unhandled rejection.
  images.catch(() => {})
  return (await text) ? [] : images
}

/** Whether the paste under way puts text in `field`: the browser announces what it will insert, empty for an image. */
function pastesText(field: HTMLElement): Promise<boolean> {
  return new Promise((resolve) => {
    const settle = (text: boolean) => {
      clearTimeout(timer)
      field.removeEventListener("beforeinput", onBeforeInput)
      resolve(text)
    }
    const onBeforeInput = (event: InputEvent) => {
      if (event.inputType !== "insertFromPaste") return
      // Inserting nothing would still delete the selected text.
      if (!event.data) event.preventDefault()
      settle(Boolean(event.data))
    }
    const timer = setTimeout(() => settle(false), PASTE_SETTLES_MS)
    field.addEventListener("beforeinput", onBeforeInput)
  })
}

async function imagesIn(items: ClipboardItems): Promise<File[]> {
  const images: File[] = []
  for (const item of items) {
    // One picture may be offered in several formats: take it once.
    const type = item.types.find((candidate) => candidate.startsWith("image/"))
    if (!type) continue
    const blob = await item.getType(type)
    images.push(new File([blob], `pasted-image.${type.slice("image/".length)}`, { type }))
  }
  return images
}
