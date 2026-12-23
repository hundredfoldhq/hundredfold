/** Asks the shell for the live log panel. The panel is a chunk of its own, so its name for this lives apart from it. */
const OPEN_LIVE_STREAM = "open-live-stream"

export function openLiveStream(): void {
  window.dispatchEvent(new Event(OPEN_LIVE_STREAM))
}

/** Calls `open` whenever the panel is asked for; returns the way to stop. */
export function onOpenLiveStream(open: () => void): () => void {
  window.addEventListener(OPEN_LIVE_STREAM, open)
  return () => window.removeEventListener(OPEN_LIVE_STREAM, open)
}
