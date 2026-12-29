/**
 * What the dashboard can tell of the person's own doing in a frame. It hears no click or key pressed inside one, and a
 * frame that has been used can call `focus()` on itself, so a frame having the focus proves nothing by itself: it has
 * to have been given it, with the pointer over the frame or by Tab. A focus taken any other way is handed back, so an
 * app cannot take what is being typed into the composer.
 */

/** Tab moves the focus as it is pressed, so only one arriving at once is Tab's. */
const TAB_MS = 100

/** The frame the person last gave the focus to. One between them all: moving from frame to frame tells no one. */
let holder: HTMLIFrameElement | null = null

/** A claim that succeeds at most `count` times in any `ms`. */
function allowance(count: number, ms: number) {
  let taken: number[] = []
  const claim = () => {
    const now = performance.now()
    taken = taken.filter((at) => now - at < ms)
    if (taken.length >= count) return false
    taken.push(now)
    return true
  }
  const reset = () => {
    taken = []
  }
  return Object.assign(claim, { reset })
}

/**
 * WebKit counts a press as recent for 5 s, so one in that long is at most one a press. Shared by every frame, and kept
 * here rather than in a broker, which an app can have made again.
 */
export const claimOpen = allowance(1, 5000)
/** Far more than a person moves about, and far fewer than the history calls a browser allows before it refuses them. */
export const claimNavigation = allowance(20, 10_000)
/** A key that closes, opens or splits something: one a press. */
const claimChange = allowance(1, 5000)
/** A key that only moves about: as fast as a held Ctrl+Tab repeats. */
const claimMove = allowance(30, 1000)
export const claimKey = (changes: boolean): boolean => (changes ? claimChange() : claimMove())

/** Test hook. */
export function resetPerson(): void {
  holder = null
  for (const claim of [claimOpen, claimNavigation, claimChange, claimMove]) claim.reset()
}

/** This frame, or another app's: neither is a place in the dashboard. */
const isApp = (target: EventTarget | null, frame: HTMLIFrameElement) => target === frame || (target instanceof Element && target.hasAttribute('data-app-frame'))

/** Ends the frame's hold when the focus or a press is out in the dashboard: it is not what the person is using then. */
function letGoOutHere(frame: HTMLIFrameElement): () => void {
  const returned = (event: Event) => {
    if (!isApp(event.target, frame)) holder = null
  }
  // A press on something that takes no focus moves it all the same, and says so nowhere else. One whose default is
  // prevented leaves the focus where it is, in the frame perhaps; that is known once every handler has had it.
  const pressed = (event: Event) => {
    setTimeout(() => {
      if (!event.defaultPrevented) returned(event)
    })
  }
  document.addEventListener('focusin', returned)
  document.addEventListener('mousedown', pressed, true)
  return () => {
    document.removeEventListener('focusin', returned)
    document.removeEventListener('mousedown', pressed, true)
  }
}

/**
 * Hands the focus back to the dashboard when the frame takes it: unless the pointer is over the frame as it arrives, or
 * Tab has just been pressed out here. An app that goes on taking it is reported to `grabbing`: each time it has it for a
 * moment, and it would catch much of what is typed.
 */
function handBackTakenFocus(frame: HTMLIFrameElement, grabbing: () => void): () => void {
  const spare = allowance(2, 10_000)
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
    if (document.activeElement === frame) {
      frame.blur()
      window.focus()
    }
    if (!spare()) grabbing()
  }
  // The focus is read a task later: as it leaves, the document does not yet say where it went.
  const leaving = (event: Event) => {
    if (event.target instanceof HTMLElement && !isApp(event.target, frame)) left = event.target
    setTimeout(arrived)
  }
  const tab = (event: KeyboardEvent) => {
    // Without a modifier: Ctrl+Tab is a key a frame can have the dashboard press.
    if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) tabbedAt = performance.now()
  }

  const stopLettingGo = letGoOutHere(frame)
  document.addEventListener('focusout', leaving)
  window.addEventListener('blur', leaving)
  window.addEventListener('keydown', tab, true)
  return () => {
    stopLettingGo()
    document.removeEventListener('focusout', leaving)
    window.removeEventListener('blur', leaving)
    window.removeEventListener('keydown', tab, true)
  }
}

export function watchPerson(frame: HTMLIFrameElement, grabbing: () => void) {
  const hovered = () => frame.matches(':hover')
  const stop = handBackTakenFocus(frame, grabbing)
  // The dashboard's own `focus()` on the frame, as a closing palette gives it back, is the person's. App code cannot
  // reach this: its `focus()` is its own window's.
  const give = frame.focus.bind(frame)
  frame.focus = (options) => {
    holder = frame
    give(options)
  }

  return {
    /** The person is using this frame: it has the focus, and they gave it. */
    holds(): boolean {
      if (document.activeElement !== frame) return false
      if (hovered()) holder = frame
      return holder === frame
    },
    /**
     * Whether a press the frame reports can be theirs: the pointer is over it. It gives the frame nothing to keep, or an
     * app the pointer only crossed could take the focus at any later time.
     */
    under: hovered,
    dispose(): void {
      if (holder === frame) holder = null
      stop()
    },
  }
}
