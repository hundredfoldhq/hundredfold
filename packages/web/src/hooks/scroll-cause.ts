/**
 * Whose doing was a scroll away from the bottom: the reader's, or the layout's?
 *
 * A scroll event does not say. It is also delivered a frame after the position
 * moved, so by then the content that moved it may have changed again: a row
 * collapses or the voice caption closes, the browser pulls `scrollTop` back to
 * the new maximum, the next row arrives, and the event reads exactly like a
 * reader who scrolled up. Two facts tell them apart. The reader's own input is
 * on the scroller, or nothing on screen has changed since the position was last
 * recorded, in which case the layout cannot have moved it (find-in-page and
 * other scrolls that come with no input).
 */

/** How long after a wheel notch, a key or a lifted finger its scroll can still arrive. */
export const READER_INPUT_WINDOW_MS = 500

/** How long pins wait after the reader asks to go up, so their scroll can start. */
export const PIN_HOLD_MS = 200

/** Keys that move a scroller towards its start. */
const UPWARD_KEYS = new Set(['ArrowUp', 'PageUp', 'Home'])

/** How far a finger travels down the screen before it is a scroll and not a tap. */
const TOUCH_SLOP_PX = 4

export interface ScrollCause {
  /**
   * Whether the latest move was not the reader's: they are not scrolling up (no
   * button down, no finger, wheel or key just asking to), and either something
   * that could move the position changed since `record`, or `outrun` says our
   * own animation was left behind.
   */
  movedWithoutReader: (outrun: boolean) => boolean
  /**
   * The reader has only just asked to go up. A browser animates that scroll, and
   * a pin written before it has moved cancels it, so content that keeps arriving
   * would hold them at the bottom for as long as it does.
   */
  holdsPins: () => boolean
  /** The position and layout as they stand are accounted for. */
  record: () => void
  /** The reader asked for the bottom: what they did before that is spent. */
  forgetInput: () => void
  dispose: () => void
}

function isTextEntry(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('input, textarea, select, [contenteditable="true"]') !== null
}

/** A key scrolls the transcript from inside it or from around it (the page body), not from another widget. */
function reaches(target: EventTarget | null, node: HTMLElement): boolean {
  return target instanceof Node && (node.contains(target) || target.contains(node))
}

function scrollsUp(event: KeyboardEvent, node: HTMLElement): boolean {
  if (event.defaultPrevented || isTextEntry(event.target)) return false
  // Focus moving backwards can scroll the transcript from anywhere after it.
  if (event.key === 'Tab') return event.shiftKey
  if (!reaches(event.target, node)) return false
  return UPWARD_KEYS.has(event.key) || (event.shiftKey && event.key === ' ')
}

type Listener = [EventTarget, string, (event: Event) => void]

interface ReaderInput {
  readerDriving: () => boolean
  holdsPins: () => boolean
  forgetInput: () => void
  dispose: () => void
}

interface Layout {
  layoutChanged: () => boolean
  record: () => void
  dispose: () => void
}

function watchReaderInput(node: HTMLElement, onHoldEnd: () => void): ReaderInput {
  let pressing = false
  let touchFrom = 0
  let askedAt = -Infinity
  let holding = 0
  // What was held back is owed once the hold ends: nothing may arrive after it.
  const asked = () => {
    askedAt = performance.now()
    window.clearTimeout(holding)
    holding = window.setTimeout(onHoldEnd, PIN_HOLD_MS)
  }
  const fingerY = (event: Event) => (event as TouchEvent).touches?.[0]?.clientY ?? 0
  const release = () => { pressing = false }
  const listeners: Listener[] = [
    [node, 'wheel', (event) => { if ((event as WheelEvent).deltaY < 0) asked() }],
    [node, 'touchstart', (event) => { touchFrom = fingerY(event) }],
    // A finger moving down the screen scrolls up; the window after it covers the glide.
    [node, 'touchmove', (event) => { if (fingerY(event) - touchFrom > TOUCH_SLOP_PX) asked() }],
    [node, 'touchend', () => { if (performance.now() - askedAt < READER_INPUT_WINDOW_MS) asked() }],
    // A scrollbar drag, or a text selection dragged past the edge.
    [node, 'pointerdown', (event) => {
      const { pointerType, button } = event as PointerEvent
      if (pointerType !== 'touch' && !(button > 0)) pressing = true
    }],
    [window, 'pointerup', release],
    [window, 'pointercancel', release],
    // A context menu can swallow the release.
    [window, 'contextmenu', release],
    [window, 'keydown', (event) => { if (scrollsUp(event as KeyboardEvent, node)) asked() }],
  ]
  for (const [target, type, listener] of listeners) target.addEventListener(type, listener, { passive: true })
  return {
    readerDriving: () => pressing || performance.now() - askedAt < READER_INPUT_WINDOW_MS,
    holdsPins: () => performance.now() - askedAt < PIN_HOLD_MS,
    forgetInput: () => { askedAt = -Infinity; window.clearTimeout(holding) },
    dispose: () => {
      window.clearTimeout(holding)
      for (const [target, type, listener] of listeners) target.removeEventListener(type, listener)
    },
  }
}

/**
 * Sizes alone miss a height that shrank and came back before the event, so the
 * transcript's own changes are counted too, and those of the pane around it: a
 * caption or a queue strip above the composer resizes the viewport.
 */
function watchLayout(node: HTMLElement): Layout {
  let changed = false
  let height = node.scrollHeight
  let viewport = node.clientHeight
  let settling = 0
  let observer: MutationObserver | null = null
  const record = () => {
    observer?.takeRecords()
    changed = false
    height = node.scrollHeight
    viewport = node.clientHeight
  }
  // A change that moved nothing sends no scroll event, so it is written off two
  // frames on, once any event it did cause has been delivered.
  const settle = () => {
    cancelAnimationFrame(settling)
    settling = requestAnimationFrame(() => { settling = requestAnimationFrame(record) })
  }
  if (typeof MutationObserver !== 'undefined') observer = new MutationObserver(() => { changed = true; settle() })
  const pane = node.parentElement?.parentElement
  if (pane) observer?.observe(pane, { subtree: true, childList: true, characterData: true })
  observer?.observe(node, { subtree: true, childList: true, characterData: true, attributes: true })
  return {
    layoutChanged: () => {
      if (observer && observer.takeRecords().length > 0) changed = true
      return changed || node.scrollHeight !== height || node.clientHeight !== viewport
    },
    record,
    dispose: () => { observer?.disconnect(); cancelAnimationFrame(settling) },
  }
}

export function watchScrollCause(node: HTMLElement, onHoldEnd: () => void): ScrollCause {
  const input = watchReaderInput(node, onHoldEnd)
  const layout = watchLayout(node)
  return {
    movedWithoutReader: (outrun) => !input.readerDriving() && (outrun || layout.layoutChanged()),
    holdsPins: input.holdsPins,
    forgetInput: input.forgetInput,
    record: layout.record,
    dispose: () => { input.dispose(); layout.dispose() },
  }
}
