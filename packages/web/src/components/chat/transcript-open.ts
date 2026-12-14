import { useEffect, useLayoutEffect, useRef, type MutableRefObject } from 'react'

/**
 * Opening a transcript.
 *
 * Two rules, and they are the whole module. **One target, decided before paint:**
 * where the reader left this transcript if they left a position, the bottom
 * otherwise. Never the bottom followed by a correction — that correction is the
 * jump the reader sees, because the browser has already painted the frame it
 * corrects.
 *
 * **The settle window holds the bottom, it does not travel to it.** A windowed
 * transcript enters at estimated row heights and re-measures as rows mount, so
 * the true bottom keeps moving down for a beat after the opening paint. Left
 * alone the reader drifts up off it, which is the open that needs a manual tap
 * on the down-arrow. Re-pinning through that beat holds their frame of reference
 * rather than moving it — but only while they are still pinned, only to the
 * bottom, and only until the content stops resizing or 400ms passes, whichever
 * is first. It is a stop condition, not a retry timer.
 *
 * **A reader who left mid-history is held by a row, not by a number.** A saved
 * `scrollTop` is only right against the heights it was read under, and a windowed
 * transcript reopens at estimates — the same number lands a few hundred px away.
 * So the position is left as the topmost visible row and its distance from the
 * top edge. The opening write takes that row to its offset, and the settle window
 * then holds the row's own rect under that pixel while the rows around it
 * measure, until 400ms passes or the reader touches the scroller — whichever is
 * first. It does not wait for the content to go quiet: the row's own rect is the
 * only thing that says where it is, and reading it costs nothing.
 */

/** The settle window closes here at the latest, measured from the opening write. */
export const SETTLE_WINDOW_MS = 400

interface OpenState {
  phase: 'waiting' | 'opening' | 'settling' | 'closed'
  openedAt: number
  size: number
  /** The reader touched the scroller during the settle window: it is theirs. */
  readerTook: boolean
  /** The opening write went to a row, so the settle window holds that row. */
  anchored: boolean
}

/** A row-based read position: put the row back, coarsely, then hold it. */
export interface OpenAnchor {
  /** Brings the row back into the window. False when it cannot be found, and the
   *  open falls back to the plain `initialScrollTop`. */
  restore: (node: HTMLDivElement) => boolean
  /** Holds the row under its saved pixel. False while it is not mounted yet. */
  align: (node: HTMLDivElement) => boolean
}

export interface TranscriptOpenOptions {
  /** The scroll container, once it has mounted. */
  node: HTMLDivElement | null
  /** True once the transcript has content to open onto. */
  ready: boolean
  /** Where the reader left this transcript, when they left a position behind. */
  initialScrollTop?: number
  /** The same position as a row, for a transcript whose offsets move as it measures. */
  initialAnchor?: OpenAnchor
  /** Puts the view at the true bottom. On a windowed transcript this goes through
   *  the virtualizer, which resolves it to the scroller's own clamped maximum —
   *  a `scrollTop = scrollHeight` write aims at the estimate and stops short. */
  scrollToBottom: (node: HTMLDivElement) => void
  /** Total content height as the transcript currently believes it. */
  contentSize: (node: HTMLDivElement) => number
  /** False once the reader owns the position. */
  isPinned: () => boolean
  /** Runs once, immediately after the opening write, with the position it made. */
  onOpened: (node: HTMLDivElement) => void
  /** Injectable for tests. */
  now?: () => number
}

export function useTranscriptOpen(options: TranscriptOpenOptions): void {
  const state = useRef<OpenState>({ phase: 'waiting', openedAt: 0, size: 0, readerTook: false, anchored: false })
  useOpeningWrite(state, options)
  useSettleWindow(state, options)
}

// Unkeyed on purpose: this has to run on the first commit where BOTH the scroller
// is attached and there is content, and which commit that is depends on the route
// the session took to get here.
function useOpeningWrite(state: MutableRefObject<OpenState>, options: TranscriptOpenOptions): void {
  const { node, ready, initialScrollTop, initialAnchor, scrollToBottom, contentSize, onOpened, now = () => performance.now() } = options
  useLayoutEffect(() => {
    const open = state.current
    if (open.phase !== 'waiting' || !ready || !node) return
    if (initialScrollTop === undefined) scrollToBottom(node)
    else if (initialAnchor?.restore(node)) open.anchored = true
    else node.scrollTop = initialScrollTop
    open.phase = 'opening'
    // An input while the transcript was still loading is not the reader taking a
    // position the window has not held yet.
    open.readerTook = false
    open.openedAt = now()
    open.size = contentSize(node)
    onOpened(node)
  })
}

function useSettleWindow(state: MutableRefObject<OpenState>, options: TranscriptOpenOptions): void {
  const { node, initialAnchor, scrollToBottom, contentSize, isPinned, now = () => performance.now() } = options
  useReaderTakes(state, node)
  useLayoutEffect(() => {
    const open = state.current
    if (!node) return
    // The opening commit runs this effect too, and its size reading is the one
    // just recorded — comparing them would close the window before it opened.
    if (open.phase === 'opening') {
      open.phase = 'settling'
      return
    }
    if (open.phase !== 'settling') return
    const size = contentSize(node)
    if (initialAnchor && open.anchored) {
      holdAnchor(open, node, initialAnchor, now)
      return
    }
    if (size === open.size || now() - open.openedAt >= SETTLE_WINDOW_MS) {
      open.phase = 'closed'
      return
    }
    open.size = size
    // Invariant S2: a reader who has taken the position owns it, and the settle
    // window does not weaken that by one frame.
    if (isPinned()) scrollToBottom(node)
  })
}

/** The inputs that only a reader makes. A scroll event is not one of them: the
 *  window's own writes and the virtualizer's compensation both produce those. */
const READER_INPUTS = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const

function useReaderTakes(state: MutableRefObject<OpenState>, node: HTMLDivElement | null): void {
  useEffect(() => {
    if (!node) return
    const take = () => { state.current.readerTook = true }
    for (const type of READER_INPUTS) node.addEventListener(type, take, { passive: true })
    return () => { for (const type of READER_INPUTS) node.removeEventListener(type, take) }
  }, [node, state])
}

/** One pass of the window for a position left as a row. */
function holdAnchor(
  open: OpenState,
  node: HTMLDivElement,
  anchor: OpenAnchor,
  now: () => number,
): void {
  // It does not close early on a quiet commit, as the bottom's window does: a row
  // mounted at its estimate measures after the commit that mounted it, and the
  // virtualizer's own compensation for that treats a row that spans the top of
  // the viewport as growth above the reader. Only the row's rect says where it is.
  // Invariant S2 again: the reader who touched the scroller owns the position.
  if (open.readerTook || now() - open.openedAt >= SETTLE_WINDOW_MS) { open.phase = 'closed'; return }
  // A scroll that is not a reader input (find-in-page, a script) is fought for
  // these 400ms, which is the price of holding the row at all.
  anchor.align(node)
}
