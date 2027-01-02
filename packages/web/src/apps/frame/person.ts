/**
 * What the dashboard can tell of the person's own doing in a frame. It hears no click or key pressed inside one, and a
 * frame that has been used can call `focus()` on itself, so a frame having the focus proves nothing by itself: it has
 * to have been given it, by a press in the frame, which the frame's own script reports (runtime/presses.ts), or by Tab.
 * A focus taken any other way is handed back, so an app cannot take what is being typed into the composer.
 */
import { focusInEditor } from '@/lib/commands/keys'
import type { Whose } from './protocol'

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
/** The field of the dashboard the person is in, if they are in one. */
let field: Element | null = null
/** The frame last pressed in, and the last Tab and where it was pressed, until the focus is next somewhere in the dashboard. */
let pressedIn: { frame: HTMLIFrameElement; at: number } | null = null
let tab: { at: number; from: HTMLIFrameElement | null; used(): boolean } | null = null
/** What to do about the focus having arrived in each frame, how to ask one whether a frame inside it has the keyboard, and how to give it back. */
const arrivals = new Map<Element, { arrived(): void; ask(): void; giveBack(): void }>()
/** How to tell each frame whose the keyboard is, once it has a page to tell. */
const pages = new Map<Element, (whose: Whose) => void>()
/** The frames that say they have the keyboard. */
const having = new Set<Element>()
/** When the person's frame last had it back after losing it. */
let regainedAt = -Infinity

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
  field = null
  tab = null
  regainedAt = -Infinity
  for (const claim of [claimOpen, claimNavigation, claimChange, claimMove]) claim.reset()
}

/** Tells a frame whether the person is using something else. */
function sayWhose(frame: Element): void {
  const elsewhere = holder ? holder !== frame : field?.isConnected === true
  pages.get(frame)?.(elsewhere ? 'elsewhere' : 'here')
}

function sayAll(): void {
  for (const frame of pages.keys()) sayWhose(frame)
}

function hold(frame: HTMLIFrameElement | null): void {
  holder = frame
  if (frame) field = null
  sayAll()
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
 *
 * A frame inside an app's says nothing at all, so whoever may have one with the keyboard is asked.
 */
function settle(waited = false): void {
  const now = taker()
  if (!now) return askTheRest()
  const said = having.has(now) && !(holder && having.has(holder))
  if (waited || said) return arrivals.get(now)?.arrived()
  arrivals.get(now)?.ask()
  setTimeout(() => settle(true), REPORT_MS)
}

/** The person's frame has it no longer, and no other says that it has. */
function askTheRest(): void {
  if (!holder || having.has(holder)) return
  for (const [frame, { ask }] of arrivals) {
    if (frame !== holder) ask()
  }
}

/** The frame that has the focus without its being the person's yet. */
function taker(): Element | null {
  const active = document.activeElement
  if (!active || !arrivals.has(active)) return null
  const now = having.has(active) ? active : ([holder, ...having].find((frame) => frame && having.has(frame)) ?? active)
  return now === holder ? null : now
}

/**
 * The person's frame had the keyboard back as they pressed in another: it is the other's. Called as either is heard of, in
 * whichever order, and decided a moment later, as the press may yet bring it.
 */
function giveToPressed(): void {
  if (!holder || !pressedIn || pressedIn.frame === holder || !pressedLately(pressedIn.frame) || !within(PRESS_MS, regainedAt)) return
  hold(pressedIn.frame)
  setTimeout(() => settle(true), REPORT_MS)
}

/** This frame, or another app's: neither is a place in the dashboard. */
const isApp = (target: EventTarget | null, frame: HTMLIFrameElement) => target === frame || (target instanceof Element && target.hasAttribute('data-app-frame'))

/** Ends the frame's hold when the focus or a press is out in the dashboard: it is not what the person is using then. */
function letGoOutHere(frame: HTMLIFrameElement, pressedHere: () => void): () => void {
  const out = () => {
    backOutHere()
    if (!isApp(document.activeElement, frame)) field = focusInEditor() ? document.activeElement : null
    sayWhose(frame)
  }
  const focused = (event: Event) => {
    if (isApp(event.target, frame)) return
    out()
    tab = null
  }
  // A press on something that takes no focus moves it all the same, and says so nowhere else. One whose default is
  // prevented leaves the focus where it is, in the frame perhaps; that is known once every handler has had it.
  const pressed = (event: Event) => {
    if (!isApp(event.target, frame)) pressedHere()
    setTimeout(() => {
      if (!event.defaultPrevented && !isApp(event.target, frame)) out()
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
  // Still the active element in WebKit, when another frame has the keyboard: it is given it again only once this window has had it.
  if (left && document.activeElement === left) {
    window.focus()
    left.blur()
  }
  if (left?.isConnected) {
    const app = arrivals.get(left)
    if (app) app.giveBack()
    else left.focus({ preventScroll: true })
  }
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

/** Tab may be on its way to any of these frames: the keys after it are then the frame's, which is told before they come. */
function makeWay(frames: Iterable<Element>): void {
  for (const frame of frames) {
    pages.get(frame)?.('here')
    setTimeout(() => sayWhose(frame), TAB_MS)
  }
}

/** Hears Tab in the dashboard. Without a modifier: Ctrl+Tab is a key a frame can have the dashboard press. */
function watchTab(frame: HTMLIFrameElement): () => void {
  const pressed = (event: KeyboardEvent) => {
    if (event.key !== 'Tab' || event.ctrlKey || event.metaKey || event.altKey) return
    // One that took a suggestion moved nothing. Whether it did is known once every handler has had it.
    tab = { at: performance.now(), from: null, used: () => event.defaultPrevented }
    makeWay([frame])
    setTimeout(() => {
      if (event.defaultPrevented) sayWhose(frame)
    })
  }
  window.addEventListener('keydown', pressed, true)
  return () => window.removeEventListener('keydown', pressed, true)
}

/** Whether Tab has just moved the focus to this frame, and so from elsewhere. */
const tabbedTo = (frame: HTMLIFrameElement) => tab !== null && tab.from !== frame && within(TAB_MS, tab.at) && !tab.used()

const pressedLately = (frame: HTMLIFrameElement) => pressedIn?.frame === frame && within(PRESS_MS, pressedIn.at)

/** How often a frame may take the focus before its app is stopped: hardly at all while something is being typed out here. */
function grabLimit() {
  const spare = allowance(2, 10_000)
  const spareIdle = allowance(20, 10_000)
  return {
    /** Counts one more, toward both: one just before the typing starts is not forgotten. One that may be the person's counts little. */
    reached(typing: boolean, maybeTheirs: boolean): boolean {
      if (maybeTheirs) return !spareIdle()
      const [few, some] = [spare(), spareIdle()]
      return typing ? !few : !some
    },
    reset(): void {
      spare.reset()
      spareIdle.reset()
    },
  }
}

/** Asks a frame whether one inside it has the keyboard, and hears one answer, if it has not been decided by then. */
function question(ask: () => void) {
  let open = false
  return {
    ask(): void {
      open = true
      ask()
    },
    close(): boolean {
      const was = open
      open = false
      return was
    },
  }
}

/** Calls back as the focus leaves something in the dashboard, or its window. */
function watchLeaving(frame: HTMLIFrameElement, left: (from: HTMLElement | null) => void): () => void {
  const leaving = (event: Event) => left(event.target instanceof HTMLElement && !isApp(event.target, frame) ? event.target : null)
  document.addEventListener('focusout', leaving)
  window.addEventListener('blur', leaving)
  return () => {
    document.removeEventListener('focusout', leaving)
    window.removeEventListener('blur', leaving)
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
function handBackTakenFocus(frame: HTMLIFrameElement, { grabbing, ask, giveBack }: Pick<PersonDeps, 'grabbing' | 'ask'> & { giveBack(): void }) {
  const limit = grabLimit()
  const typing = watchTyping()
  let refusedAt = -Infinity
  const { ask: askInside, close } = question(ask)
  /** What had the focus before it left the dashboard's document. */
  let left: HTMLElement | null = null

  const arrived = (maybeTheirs = false): void => {
    // Another app's frame, perhaps. What is typed there is not heard here, so something may have been.
    const from = holder
    close()
    if (pressedLately(frame) || tabbedTo(frame)) return hold(frame)
    having.delete(frame)
    refusedAt = performance.now()
    // Before the focus is handed back: a frame taken down takes it along in WebKit, for a moment.
    if (limit.reached(from !== null || typing.lately(), maybeTheirs)) grabbing()
    handBack(frame, from ?? left)
  }
  arrivals.set(frame, { arrived, ask: askInside, giveBack })
  /** The answer: one inside this frame has the keyboard. */
  const inner = (maybeTheirs: boolean): void => {
    if (close() && holder !== frame) arrived(maybeTheirs)
  }
  const stops = [
    letGoOutHere(frame, () => void (refusedAt = -Infinity)),
    // The focus is read a task later: as it leaves, the document does not yet say where it went.
    watchLeaving(frame, (from) => {
      left = from ?? left
      setTimeout(settle)
    }),
    watchTab(frame),
    typing.stop,
  ]
  const press = (): void => {
    limit.reset()
    const owed = within(PRESS_MS, refusedAt) && document.activeElement !== frame
    refusedAt = -Infinity
    pressedIn = { frame, at: performance.now() }
    tab = null
    if (owed) giveBack()
    if (document.activeElement === frame) hold(frame)
    giveToPressed()
  }
  const stop = () => {
    for (const from of [arrivals, having, pages]) from.delete(frame)
    for (const each of stops) each()
  }
  return { press, inner, stop }
}

interface PersonDeps {
  grabbing(): void
  /** Has the frame give the focus to what last had it in there, which lost it with the frame. */
  refocus(): void
  /** Has the frame say whether a frame inside it has the keyboard. */
  ask(): void
}

/**
 * The dashboard's own `focus()` on the frame, as a closing palette gives it back, is the person's, and later than any press they
 * made in another. App code cannot reach this: its `focus()` is its own window's. Returns what gives the frame the focus it had,
 * which is not to undo a press in another.
 */
function giveFocusTo(frame: HTMLIFrameElement, refocus: () => void): () => void {
  const focus = frame.focus.bind(frame)
  const give = (options?: FocusOptions) => {
    hold(frame)
    // The others have it no longer, though they have still to say so. One that gets it again says that too.
    for (const other of arrivals.keys()) if (other !== frame) having.delete(other)
    // It may be named the active element still, with the keyboard in another, and is then given nothing as it is.
    if (document.activeElement === frame && !having.has(frame)) {
      window.focus()
      frame.blur()
    }
    focus(options)
    refocus()
  }
  frame.focus = (options) => {
    pressedIn = null
    give(options)
  }
  return () => give({ preventScroll: true })
}

export function watchPerson(frame: HTMLIFrameElement, { grabbing, refocus, ask }: PersonDeps) {
  const giveBack = giveFocusTo(frame, refocus)
  const { press, inner, stop } = handBackTakenFocus(frame, { grabbing, ask, giveBack })

  const left = () => {
    having.delete(frame)
    settle()
  }

  return {
    /** Gives the frame the focus it had, which is not to undo a press in another just now. */
    giveBack,
    /** The person is using this frame: it has the focus and they gave it, or they have just pressed in it and it is on its way. */
    holds: () => pressedLately(frame) || (holder === frame && (having.has(frame) || document.activeElement === frame)),
    /** They pressed in the frame. A focus that came with it and was handed back is theirs, and given again. */
    press,
    /** The frame has a page, which is told by `say` whose the keyboard is, from now on. */
    hears(say: (whose: Whose) => void): void {
      pages.set(frame, say)
      if (!holder && !field?.isConnected && focusInEditor()) field = document.activeElement
      sayWhose(frame)
    },
    /** The frame got the keyboard, or lost it: of itself, or by Tab, which may have moved it to another. */
    came(): void {
      if (holder === frame && !having.has(frame)) regainedAt = performance.now()
      having.add(frame)
      giveToPressed()
      settle()
    },
    left,
    tabbed(): void {
      // A press in another frame, heard of just before, is what moved it.
      const byPress = pressedIn !== null && pressedIn.frame !== frame && pressedLately(pressedIn.frame)
      if (holder === frame && !byPress) {
        tab = { at: performance.now(), from: frame, used: () => false }
        makeWay([...pages.keys()].filter((each) => each !== frame))
      }
      left()
    },
    /** A frame inside this one has the keyboard: taken, or after a press or a key somewhere in here, which may have been before. */
    inner: () => inner(false),
    innerUsed: () => inner(true),
    dispose(): void {
      stop()
      if (holder === frame) hold(null)
    },
  }
}
