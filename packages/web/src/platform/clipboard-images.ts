import { detectRuntime } from "./runtime"

/**
 * The images a paste event did not mention, or null when this browser's events can be trusted and nothing needs reading.
 *
 * WebKitGTK, the web view of the Linux desktop app, fires `paste` for a copied image with nothing in it: no `items`, no
 * `files`, and at most the `text/html` a browser put beside the picture. Its async clipboard does list the image, and
 * lets a page read it without asking while the paste is being handled, so call this from the handler, before any await.
 *
 * Only there: Chromium and Firefox describe a pasted image in the event, and would answer this read with a permission
 * prompt. A paste that carries plain text is left alone, as text.
 */
export function readUnreportedImages(data: DataTransfer | null | undefined): Promise<File[]> | null {
  if (!data || Array.from(data.types ?? []).includes("text/plain")) return null
  const { os, engine } = detectRuntime()
  if (os !== "linux" || engine !== "webkit") return null
  // Absent on an insecure origin.
  if (typeof navigator.clipboard?.read !== "function") return null
  return navigator.clipboard.read().then(imagesIn)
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
