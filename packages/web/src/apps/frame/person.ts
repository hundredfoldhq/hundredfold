/**
 * What the dashboard can tell of the person's own doing in a frame. It hears no click or key pressed inside one, and a
 * frame that has been used can call `focus()` on itself, so a frame having the focus proves nothing by itself: it has
 * to have been given it, with the pointer over the frame or by Tab. A focus taken any other way is handed back, so an
 * app cannot take what is being typed into the composer.
 */

/** How long after Tab is pressed a focus arriving in a frame is Tab's. */
const TAB_MS = 1000
/** WebKit counts a press as recent for 5 s, so one link in that long is at most one link a press. */
const OPEN_GAP_MS = 5000
/** Far more than a person moves about, and far fewer than the history calls a browser allows before it refuses them. */
const NAVIGATIONS = 20
const NAVIGATION_WINDOW_MS = 10_000

/** The frame the person last gave the focus to. One between them all: moving from frame to frame tells no one. */
let holder: HTMLIFrameElement | null = null
let openedAt = -Infinity
let navigations: number[] = []

export function claimOpen(): boolean {
  const now = performance.now()
  if (now - openedAt < OPEN_GAP_MS) return false
  openedAt = now
  return true
}

export function claimNavigation(): boolean {
  const now = performance.now()
  navigations = navigations.filter((at) => now - at < NAVIGATION_WINDOW_MS)
  if (navigations.length >= NAVIGATIONS) return false
  navigations.push(now)
  return true
}

/** Test hook. */
export function resetPerson(): void {
  holder = null
  openedAt = -Infinity
  navigations = []
}

/** This frame, or another app's: neither is a place in the dashboard. */
const isApp = (target: EventTarget | null, frame: HTMLIFrameElement) => target === frame || (target instanceof Element && target.hasAttribute('data-app-frame'))

/**
 * Hands the focus back to the dashboard when the frame takes it: unless the pointer is over the frame as it arrives, or
 * Tab has just been pressed out here.
 */
function handBackTakenFocus(frame: HTMLIFrameElement): () => void {
  let tabbedAt = -Infinity
  /** What had the focus before it left the dashboard's document. */
  let left: HTMLElement | null = null

  const arrived = () => {
    if (document.activeElement !== frame || holder === frame) return
    if (frame.matches(':hover') || performance.now() - tabbedAt < TAB_MS) {
      holder = frame
      return
    }
    if (left?.isConnected) left.focus({ preventScroll: true })
    // What had the focus may be gone, or hidden.
    if (document.activeElement !== frame) return
    frame.blur()
    window.focus()
  }
  // The focus is read a task later: as it leaves, the document does not yet say where it went.
  const leaving = (event: Event) => {
    if (event.target instanceof HTMLElement && !isApp(event.target, frame)) left = event.target
    setTimeout(arrived)
  }
  // The focus or a press out here: the frame is no longer what the person is using. A press on something that takes no
  // focus moves none, so it is listened for too.
  const returned = (event: Event) => {
    if (!isApp(event.target, frame)) holder = null
  }
  const tab = (event: KeyboardEvent) => {
    // Without a modifier: Ctrl+Tab is a key a frame can have the dashboard press.
    if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) tabbedAt = performance.now()
  }

  document.addEventListener('focusout', leaving)
  document.addEventListener('focusin', returned)
  document.addEventListener('pointerdown', returned, true)
  window.addEventListener('blur', leaving)
  window.addEventListener('keydown', tab, true)
  return () => {
    document.removeEventListener('focusout', leaving)
    document.removeEventListener('focusin', returned)
    document.removeEventListener('pointerdown', returned, true)
    window.removeEventListener('blur', leaving)
    window.removeEventListener('keydown', tab, true)
  }
}

export function watchPerson(frame: HTMLIFrameElement) {
  const hovered = () => frame.matches(':hover')
  const stop = handBackTakenFocus(frame)

  return {
    /** The person is using this frame: it has the focus, and they gave it. */
    holds(): boolean {
      if (document.activeElement !== frame) return false
      if (hovered()) holder = frame
      return holder === frame
    },
    /** A press the frame reports: taken only from the frame under the pointer, a moment before the focus follows. */
    pressed(): boolean {
      if (!hovered()) return false
      holder = frame
      return true
    },
    dispose(): void {
      if (holder === frame) holder = null
      stop()
    },
  }
}
