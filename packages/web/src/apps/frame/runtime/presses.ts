/**
 * Tells the dashboard of what the person does in this frame: a press, and the keyboard coming and going. It decides
 * who has the keyboard by this (person.ts), so it goes by a port of its own, which is never handed to anything an app
 * can reach, and only what the browser itself raised counts.
 *
 * It starts before any app code does. So the port's own `postMessage` is taken now, and each message is a plain word.
 */
import type { PersonReport } from '../protocol'

/** A finger presses when it is lifted, or held for the menu: until then it may be scrolling, and then it is cancelled. */
export function pressReader(tell: (report: PersonReport) => void) {
  let touching = false
  return ({ type, pointerType, isTrusted }: Pick<PointerEvent, 'type' | 'pointerType' | 'isTrusted'>): void => {
    if (!isTrusted) return
    const lifted = touching && (type === 'pointerup' || type === 'contextmenu')
    if (type === 'pointerdown') touching = pointerType === 'touch'
    else if (lifted || type === 'pointercancel') touching = false
    if (lifted || (type === 'pointerdown' && !touching)) tell('press')
  }
}

export function reportPerson(port: MessagePort): void {
  const tell = port.postMessage.bind(port) as (report: PersonReport) => void
  const pressed = pressReader(tell)
  for (const type of ['pointerdown', 'pointerup', 'pointercancel', 'contextmenu'] as const) {
    window.addEventListener(type, (event) => pressed(event as PointerEvent), true)
  }
  // Tab takes the keyboard out of this frame only if nothing in here got the focus by it first.
  let tabbing = false
  window.addEventListener('keydown', (event) => {
    if (event.isTrusted) tabbing = event.key === 'Tab'
  }, true)
  window.addEventListener('focusin', () => {
    tabbing = false
  }, true)
  // Not captured: these are the window getting and losing the keyboard, and not one field of it.
  window.addEventListener('focus', (event) => {
    if (event.isTrusted) tell('came')
  })
  window.addEventListener('blur', (event) => {
    if (event.isTrusted) tell(tabbing ? 'tabbed' : 'left')
    tabbing = false
  })
}
