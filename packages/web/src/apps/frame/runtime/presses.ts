/**
 * Tells the dashboard of what the person does in this frame: a press, and the keyboard coming and going. It decides
 * who has the keyboard by this (person.ts), so it goes by a port of its own, which is never handed to anything an app
 * can reach, and only what the browser itself raised counts.
 *
 * It starts before any app code does, and all it uses of the browser's is taken then: app code can put its own in the place of a
 * method, or of what an event says of itself. Its listeners are the window's first, so no app's can come before them.
 */
import type { PersonReport, ToReporter } from '../protocol'
import { method, reader } from './browsers-own'
import { keepKeys } from './keys'

/** Tab moves the focus as it is pressed: the keyboard leaving later than this leaves for something else. */
const TAB_MS = 300
const { AT_TARGET } = Event

export type Listen = <Type extends keyof WindowEventMap>(type: Type, heard: (event: WindowEventMap[Type]) => void) => void

/** Only what the browser itself raised. */
const listenToPerson: Listen = (type, heard) =>
  window.addEventListener(type, (event) => {
    if (event.isTrusted) heard(event)
  }, true)

/** A finger presses when it is lifted, or held for the menu: until then it may be scrolling, and then it is cancelled. */
function reportPresses(tell: (report: 'press') => void, listen: Listen): void {
  const pointerType = reader(PointerEvent, 'pointerType')
  let touching = false
  /** The press under way has been heard of, or has come to nothing. */
  let heard = false
  const lifted = () => {
    if (touching) tell('press')
    touching = false
  }
  listen('pointerdown', (event) => {
    heard = true
    touching = pointerType(event) === 'touch'
    if (!touching) tell('press')
  })
  // WebKit raises no `pointerdown` for the first press after something was dragged and dropped, here or in the dashboard.
  listen('mousedown', () => {
    if (!heard) tell('press')
    heard = false
  })
  listen('pointerup', () => {
    // With its `pointerdown` prevented a press has no mouse event. A tap has it after this.
    if (!touching) heard = false
    lifted()
  })
  listen('contextmenu', lifted)
  listen('pointercancel', () => {
    touching = false
    heard = false
  })
}

/** Returns whether it was Tab that took the keyboard out of this frame, given the event of its going. */
function watchTab(listen: Listen): (left: Event) => boolean {
  const [key, ctrl, meta, alt] = [reader(KeyboardEvent, 'key'), reader(KeyboardEvent, 'ctrlKey'), reader(KeyboardEvent, 'metaKey'), reader(KeyboardEvent, 'altKey')]
  const [prevented, time] = [reader(Event, 'defaultPrevented'), reader(Event, 'timeStamp')]
  let tab: KeyboardEvent | null = null
  listen('keydown', (event) => {
    tab = key(event) === 'Tab' && !ctrl(event) && !meta(event) && !alt(event) ? event : null
  })
  // Not if something in here got the focus by it first, or the app used it, to indent.
  listen('focusin', () => {
    tab = null
  })
  return (left) => {
    const by = tab
    tab = null
    return by !== null && !prevented(by) && time(left) - time(by) < TAB_MS
  }
}

export function reportPerson(port: MessagePort, listen = listenToPerson): void {
  const tell = port.postMessage.bind(port) as (report: PersonReport) => void
  const phase = reader(Event, 'eventPhase')
  /** Raised at the window, and not at something in it on its way down. */
  const atWindow = (event: Event) => phase(event) === AT_TARGET
  const hasFocus = document.hasFocus.bind(document)
  // An older web view has none, and cannot say.
  const activation = navigator.userActivation as UserActivation | undefined
  const isActive = activation ? reader(UserActivation, 'isActive').bind(null, activation) : () => false
  const [active, name] = [reader(Document, 'activeElement'), reader(Element, 'localName')]
  const data = reader(MessageEvent<unknown>, 'data')
  const letGo = method(HTMLElement.prototype.blur)
  const toWindow = window.focus.bind(window)
  const inFrame = () => {
    const element = active(document)
    return element !== null && name(element) === 'iframe'
  }
  const keys = keepKeys(listen)
  reportPresses((press) => {
    keys.pressed()
    tell(press)
  }, listen)
  const byTab = watchTab(listen)
  // The window getting and losing the keyboard, and not one field of it. A page starting again may have it already.
  let has = hasFocus()
  if (has) tell('came')
  listen('focus', (event) => {
    if (!atWindow(event)) return
    has = true
    keys.came()
    tell('came')
  })
  listen('blur', (event) => {
    if (!atWindow(event)) return
    has = false
    if (keys.left() && inFrame()) {
      letGo(active(document) as HTMLElement)
      toWindow()
    }
    tell(byTab(event) ? 'tabbed' : 'left')
  })
  // No event says in here that a frame inside this one has it, or that it was pressed in.
  port.onmessage = (event) => {
    const said = data(event) as ToReporter
    if (said !== 'inner') return keys.whose(said)
    if (!has && hasFocus()) tell(inFrame() && isActive() ? 'innerUsed' : 'inner')
  }
}
