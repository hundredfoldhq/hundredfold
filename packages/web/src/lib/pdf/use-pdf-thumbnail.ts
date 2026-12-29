import { useEffect, useState, type RefObject } from "react"
import { PdfSourceError, isCancellation, pdfFailureOf } from "@/lib/pdf/pdf-failure"
import { acquireThumbnail, storeThumbnail, type Pinned } from "@/lib/pdf/pdf-thumbnail-cache"

/**
 * A PDF's first page for a tile: `pending` until it is drawn (the tile shows the file-type icon in the same box, so
 * nothing shifts), `ready` with an image address, or `failed` (the file is encrypted, damaged or too large, or the
 * read failed). It starts when the tile first comes within 200 px of the screen and stops if the tile leaves again
 * before it starts; the drawing code (and pdf.js behind it) is fetched only then. A page with no IntersectionObserver
 * keeps the icon: nothing is drawn that no one may be looking at.
 */
export type PdfThumbnailState = { status: "pending" } | { status: "ready"; src: string } | { status: "failed" }

const PENDING: PdfThumbnailState = { status: "pending" }
const FAILED: PdfThumbnailState = { status: "failed" }

export const THUMBNAIL_ROOT_MARGIN = "200px"

/**
 * What came of a draw: a picture, a failure the file itself causes (kept, so the file is not fetched again each time its
 * tile appears), or a failure of the network or the app's own chunk (shown, but not kept: the next time the tile
 * appears it tries again).
 */
type Drawn = { url: string } | { failed: true; keep: boolean }

/** Draws page 1 of `url` (the drawing code is fetched now, not before) and hands what came of it to `done`, unless `signal` aborted. */
function draw(url: string, size: number | null, width: number, signal: AbortSignal, done: (result: Drawn) => void): void {
  // A chunk that will not load is the network's doing, not the file's.
  import("@/lib/pdf/pdf-thumbnail")
    .catch(() => { throw new PdfSourceError("network") })
    .then((module) => module.pdfThumbnail({ url, size, ranges: null }, width, signal))
    .then(
      (made) => {
        // The tile went (or left the screen) while it drew: nobody holds the picture, so it is not kept.
        if (signal.aborted) URL.revokeObjectURL(made)
        else done({ url: made })
      },
      (error: unknown) => {
        if (!signal.aborted && !isCancellation(error)) done({ failed: true, keep: pdfFailureOf(error).kind !== "network" })
      },
    )
}

/**
 * Calls `start` when `element` is within `THUMBNAIL_ROOT_MARGIN` of the screen, and the abort it returns when it leaves
 * again before `settled()`. Returns the observer's disconnect, or null where there is no IntersectionObserver.
 */
function whenOnScreen(element: Element, settled: () => boolean, start: () => AbortController): (() => void) | null {
  if (typeof IntersectionObserver === "undefined") return null
  let controller: AbortController | null = null
  const observer = new IntersectionObserver((entries) => {
    if (settled()) return
    // The last entry is the card's current state: a batch can hold an earlier one that has since been undone.
    const visible = entries[entries.length - 1]?.isIntersecting === true
    if (visible && !controller) controller = start()
    // Left the screen before it was drawn: it is taken off the queue, or stopped, and starts again if the tile returns.
    if (!visible && controller) {
      controller.abort()
      controller = null
    }
  }, { rootMargin: THUMBNAIL_ROOT_MARGIN })
  observer.observe(element)
  return () => {
    // Once settled there is nothing left to stop.
    if (!settled()) controller?.abort()
    observer.disconnect()
  }
}

function stateOf(pinned: Pinned): PdfThumbnailState {
  return pinned.entry.failed ? FAILED : { status: "ready", src: pinned.entry.url }
}

interface PdfThumbnailOptions {
  enabled: boolean
  /** The attachment's address: also the cache's key. */
  url: string
  size: number | null
  /** The tile: watched for being on screen, and measured for the width to draw at. */
  target: RefObject<HTMLElement | null>
  /** The tile's width when it cannot be measured. */
  fallbackWidth: number
}

export function usePdfThumbnail({ enabled, url, size, target, fallbackWidth }: PdfThumbnailOptions): PdfThumbnailState {
  const [state, setState] = useState<PdfThumbnailState>(PENDING)

  useEffect(() => {
    if (!enabled) return
    let pinned: Pinned | undefined
    let settled = false
    const show = (next: Pinned) => {
      pinned?.release()
      pinned = next
      settled = true
      setState(stateOf(next))
    }
    const cached = acquireThumbnail(url)
    if (cached) {
      show(cached)
      return () => pinned?.release()
    }
    setState(PENDING)
    let stopWatching: (() => void) | null = null
    const start = () => {
      const own = new AbortController()
      const width = target.current?.getBoundingClientRect().width || fallbackWidth
      draw(url, size, width, own.signal, (result) => {
        if ("failed" in result && !result.keep) {
          // Shown for now and forgotten: the tile asks again the next time it appears.
          settled = true
          setState(FAILED)
        } else show(storeThumbnail(url, "failed" in result ? { failed: true } : result))
        stopWatching?.()
      })
      return own
    }
    stopWatching = target.current ? whenOnScreen(target.current, () => settled, start) : null
    return () => {
      stopWatching?.()
      pinned?.release()
    }
  }, [enabled, url, size, target, fallbackWidth])

  return enabled ? state : PENDING
}
