/**
 * What the dashboard can tell of the person's own doing in a frame. It hears no click or key pressed inside one, and a
 * frame that has been used can call `focus()` on itself, so a frame having the focus proves nothing by itself: it has
 * to have been given it, by a press in the frame, which the frame's own script reports (runtime/presses.ts), or by Tab.
 * A focus taken any other way is handed back, so an app cannot take what is being typed into the composer.
 */

/** Tab moves the focus as it is pressed, so only one arriving at once, with none in the dashboard before it, is Tab's. */
const TAB_MS = 300
/** How long a frame is given to say that it has the keyboard, before it is asked all the same. */
const REPORT_MS = 30
/** While something is being typed out here, a taken focus could catch some of it. */
const TYPING_MS = 5000
/** How far apart a press and the focus it moved may be, in either order: a finger held down, short of a long press. */
const PRESS_MS = 1000

/** The frame the person last gave the focus to. One between them all: moving from frame to frame tells no one. */
let holder: HTMLIFrameElement | null = null
/** The frame last pressed in, and when Tab was last pressed, until the focus is next somewhere in the dashboard. */
let pressedIn: { frame: HTMLIFrameElement; at: number } | null = null
let tabbedAt = -Infinity
/** What to do about the focus having arrived in each frame. */
const arrivals = new Map<Element, () => void>()
/** The frames that say they have the keyboard. */
const having = new Set<Element>()

const within = (ms: number, at: number) => performance.now() - at < ms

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
  backOutHere()
  tabbedAt = -Infinity
  for (const claim of [claimOpen, claimNavigation, claimChange, claimMove]) claim.reset()
}

/** The person is in the dashboard: no frame has the focus from them, and none is owed it by a press before. */
function backOutHere(): void {
  holder = null
  pressedIn = null
}

/**
 * Has the frame with the focus answer for it, if it was not the person's before. What a frame reports comes in order, a press
 * before the keyboard it brought, so it is asked once it says it has that, and the one before says it has not. Nothing but
 * the frames tells of the focus going from one to another, and WebKit goes on naming the one before as the active element.
 */
function settle(waited = false): void {
  const now = taker()
  if (!now) return
  const said = having.has(now) && !(holder && having.has(holder))
  if (waited || said) arrivals.get(now)?.()
  else setTimeout(() => settle(true), REPORT_MS)
}

/** The frame that has the focus without its being the person's yet. */
function taker(): Element | null {
  const active = document.activeElement
  const now = active && active === holder && !having.has(active) ? [...having][0] : active
  return now && now !== holder && arrivals.has(now) ? now : null
}

/** This frame, or another app's: neither is a place in the dashboard. */
const isApp = (target: EventTarget | null, frame: HTMLIFrameElement) => target === frame || (target instanceof Element && target.hasAttribute('data-app-frame'))

/** Ends the frame's hold when the focus or a press is out in the dashboard: it is not what the person is using then. */
function letGoOutHere(frame: HTMLIFrameElement): () => void {
  const focused = (event: Event) => {
    if (isApp(event.target, frame)) return
    backOutHere()
    tabbedAt = -Infinity
  }
  // A press on something that takes no focus moves it all the same, and says so nowhere else. One whose default is
  // prevented leaves the focus where it is, in the frame perhaps; that is known once every handler has had it.
  const pressed = (event: Event) => {
    setTimeout(() => {
      if (!event.defaultPrevented && !isApp(event.target, frame)) backOutHere()
    })
  }
  document.addEventListener('focusin', focused)
  document.addEventListener('mousedown', pressed, true)
  return () => {
    document.removeEventListener('focusin', focused)
    document.removeEventListener('mousedown', pressed, true)
  }
}

function handBack(frame: HTMLIFrameElement, left: HTMLElement | null): void {
  // Still the active element in WebKit, when another frame has the keyboard: it would not be given it again.
  if (left && document.activeElement === left) left.blur()
  if (left?.isConnected) left.focus({ preventScroll: true })
  // What had the focus may be gone, or hidden.
  if (document.activeElement === frame) {
    frame.blur()
    window.focus()
  }
}

/** Whether something is being typed in the dashboard, which hears nothing of what is typed in a frame. */
function watchTyping() {
  let typedAt = -Infinity
  const typed = () => {
    typedAt = performance.now()
  }
  const types = ['keydown', 'input']
  for (const type of types) window.addEventListener(type, typed, true)
  return {
    lately: () => within(TYPING_MS, typedAt),
    stop: () => {
      for (const type of types) window.removeEventListener(type, typed, true)
    },
  }
}

/** Without a modifier: Ctrl+Tab is a key a frame can have the dashboard press. */
function noteTab(event: KeyboardEvent): void {
  if (event.key === 'Tab' && !event.ctrlKey && !event.metaKey && !event.altKey) tabbedAt = performance.now()
}

/** How often a frame may take the focus before its app is stopped: hardly at all while something is being typed out here. */
function grabLimit() {
  const spare = allowance(2, 10_000)
  const spareIdle = allowance(20, 10_000)
  return {
    /** Counts one more, toward both: one just before the typing starts is not forgotten. */
    reached(typing: boolean): boolean {
      const [few, some] = [spare(), spareIdle()]
      return typing ? !few : !some
    },
    reset(): void {
      spare.reset()
      spareIdle.reset()
    },
  }
}

/**
 * Hands the focus back to where it was when the frame takes it: unless the person has just pressed in the frame, or Tab.
 * An app that goes on taking it is reported to `grabbing`: soon while something is being typed, as each time it has it for
 * a moment and could catch some of that, and later otherwise. It cannot be let off altogether: in a tight loop no key
 * would ever arrive out here to say that something is being typed.
 *
 * The focus can arrive before the press that moved it is reported, and a finger's press is reported as it is lifted. So
 * a focus that came first is handed back too, and given again by `press`.
 */
function handBackTakenFocus(frame: HTMLIFrameElement, grabbing: () => void) {
  const limit = grabLimit()
  const typing = watchTyping()
  let refusedAt = -Infinity
  /** What had the focus before it left the dashboard's document. */
  let left: HTMLElement | null = null

  const arrived = (): void => {
    // Another app's frame, perhaps. What is typed there is not heard here, so something may have been.
    const from = holder
    if ((pressedIn?.frame === frame && within(PRESS_MS, pressedIn.at)) || within(TAB_MS, tabbedAt)) {
      holder = frame
      return
    }
    handBack(frame, from ?? left)
    having.delete(frame)
    refusedAt = performance.now()
    if (limit.reached(from !== null || typing.lately())) grabbing()
  }
  // The focus is read a task later: as it leaves, the document does not yet say where it went.
  const leaving = (event: Event) => {
    if (event.target instanceof HTMLElement && !isApp(event.target, frame)) left = event.target
    setTimeout(settle)
  }

  arrivals.set(frame, arrived)
  const stopLettingGo = letGoOutHere(frame)
  document.addEventListener('focusout', leaving)
  window.addEventListener('blur', leaving)
  window.addEventListener('keydown', noteTab, true)
  const press = (): void => {
    limit.reset()
    const owed = within(PRESS_MS, refusedAt) && document.activeElement !== frame
    refusedAt = -Infinity
    pressedIn = { frame, at: performance.now() }
    if (owed) frame.focus()
    if (document.activeElement === frame) holder = frame
  }
  const stop = () => {
    arrivals.delete(frame)
    having.delete(frame)
    stopLettingGo()
    document.removeEventListener('focusout', leaving)
    window.removeEventListener('blur', leaving)
    window.removeEventListener('keydown', noteTab, true)
    typing.stop()
  }
  return { press, stop }
}

/** `refocus` has the frame give the focus to what last had it in there, which lost it with the frame. */
export function watchPerson(frame: HTMLIFrameElement, { grabbing, refocus }: { grabbing(): void; refocus(): void }) {
  const { press, stop } = handBackTakenFocus(frame, grabbing)
  // The dashboard's own `focus()` on the frame, as a closing palette gives it back, is the person's. App code cannot
  // reach this: its `focus()` is its own window's.
  const give = frame.focus.bind(frame)
  frame.focus = (options) => {
    holder = frame
    give(options)
    refocus()
  }

  const left = () => {
    having.delete(frame)
    settle()
  }

  return {
    /** The person is using this frame: it has the focus, and they gave it. */
    holds: () => document.activeElement === frame && holder === frame,
    /** They pressed in the frame. A focus that came with it and was handed back is theirs, and given again. */
    press,
    /** The frame got the keyboard, or lost it: of itself, or by Tab, which may have moved it to another. */
    came(): void {
      having.add(frame)
      settle()
    },
    left,
    tabbed(): void {
      if (holder === frame) tabbedAt = performance.now()
      left()
    },
    dispose(): void {
      if (holder === frame) holder = null
      stop()
    },
  }
}
