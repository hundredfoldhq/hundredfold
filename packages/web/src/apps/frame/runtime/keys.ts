/**
 * Keys go only to the app the person is using. The dashboard says when that is something else (person.ts). What is typed in a
 * frame that gets the keyboard then waits until it is known whose it is: the app has it, in order, if the keyboard is its own.
 * Nobody's typing is to be lost on the way into an app, so nothing waits after a press or for long. Shortcuts never wait.
 */
import type { Whose } from '../protocol'
import { method, reader } from './browsers-own'
import type { Listen } from './presses'

/** How long keys wait at most, counted in steps: a page held up for longer than one has still to hear what was said meanwhile. */
const STEP_MS = 30
const STEPS = 10
/** How long after a press the focus it moved may come. */
const PRESS_MS = 1000
/** The keys that type or take out something, besides those of one character. */
const TYPING = new Set(['Enter', 'Backspace', 'Delete', 'Dead'])

const types = Set.prototype.has.bind(TYPING)

/** Does for the app what the browser would have done with a key, but for what only a key of the browser's own does. */
function typeAgain(event: KeyboardEvent, key: string): void {
  const on = document.activeElement ?? document.body
  const unused = on.dispatchEvent(new KeyboardEvent(event.type, event))
  if (unused && event.type === 'keydown' && key.length === 1) document.execCommand('insertText', false, key)
}

/** A key that waits, and the one typed before it. Not a list, whose methods are the page's. */
interface Waiting {
  event: KeyboardEvent
  before: Waiting | null
}

/** Where what is typed waits while it is not known whose it is, and for how long: `late` is called when that is over. */
function waitingKeys(key: (event: KeyboardEvent) => string, late: () => void) {
  const [later, never] = [setTimeout.bind(window), clearTimeout.bind(window)]
  let undecided = false
  let last: Waiting | null = null
  let step: ReturnType<typeof setTimeout> | undefined
  /** They are not the app's. */
  const drop = (): Waiting | null => {
    never(step)
    const were = last
    undecided = false
    last = null
    return were
  }
  const wait = (steps: number): void => {
    step = later(() => (steps > 1 ? wait(steps - 1) : late()), STEP_MS)
  }
  const give = (waiting: Waiting | null): void => {
    if (!waiting) return
    give(waiting.before)
    typeAgain(waiting.event, key(waiting.event))
  }
  return {
    drop,
    toApp: () => give(drop()),
    undecided: () => undecided,
    start(): void {
      drop()
      undecided = true
      wait(STEPS)
    },
    add(event: KeyboardEvent): void {
      if (undecided) last = { event, before: last }
    },
  }
}

/** What a key is, and how to keep one from the app. */
function readKeys() {
  const [key, ctrl, meta, alt] = [reader(KeyboardEvent, 'key'), reader(KeyboardEvent, 'ctrlKey'), reader(KeyboardEvent, 'metaKey'), reader(KeyboardEvent, 'altKey')]
  const [prevent, stop] = [method(Event.prototype.preventDefault), method(Event.prototype.stopImmediatePropagation)]
  return {
    key,
    /** And not held as a shortcut. */
    typed: (event: KeyboardEvent) => !ctrl(event) && !meta(event) && !alt(event) && (key(event).length === 1 || types(key(event))),
    keep(event: Event): void {
      prevent(event)
      stop(event)
    },
  }
}

export function keepKeys(listen: Listen) {
  const now = performance.now.bind(performance)
  const { key, typed, keep } = readKeys()
  const hasFocus = document.hasFocus.bind(document)
  let elsewhere = false
  let pressedAt = -Infinity
  const mine = () => {
    elsewhere = false
    keys.toApp()
  }
  const keys = waitingKeys(key, mine)
  const mayBeOthers = () => elsewhere && now() - pressedAt >= PRESS_MS
  /** Whether what is typed now is not to be had by the app, or not yet. The frame may have lost the keyboard just before a key comes. */
  const waits = () => {
    if (!keys.undecided() && mayBeOthers() && hasFocus()) keys.start()
    return keys.undecided() || mayBeOthers()
  }
  for (const type of ['keydown', 'keypress', 'keyup'] as const) {
    listen(type, (event) => {
      if (!typed(event) || !waits()) return
      if (type !== 'keypress') keys.add(event)
      keep(event)
    })
  }
  listen('paste', (event) => {
    if (waits()) keep(event)
  })
  return {
    whose(said: Whose): void {
      if (said === 'here') mine()
      else elsewhere = true
    },
    pressed(): void {
      pressedAt = now()
      keys.drop()
    },
    /** The window got the keyboard. */
    came(): void {
      if (mayBeOthers()) keys.start()
    },
    /** The window lost it. Returns whether it was not known yet whose that was. */
    left(): boolean {
      const undecided = keys.undecided()
      keys.drop()
      return undecided
    },
  }
}
