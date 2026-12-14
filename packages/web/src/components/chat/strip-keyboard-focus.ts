/** The control the strip's own Shift+Tab handed the keyboard to (see handKeyboardOn); null once focus has left it. */
let handedControl: Element | null = null

/**
 * Puts the keyboard on the control a Shift+Tab from the tab strip goes to, and remembers it as the strip's doing: the
 * chat page and the composer then leave it there, as they leave a tab (see keyboardOnTabStrip).
 */
export function handKeyboardOn(control: HTMLElement): void {
  control.focus()
  // A control that cannot take the focus (inside a disabled fieldset, say) was not handed anything.
  if (document.activeElement !== control) return
  handedControl = control
  control.addEventListener('focusout', () => { if (handedControl === control) handedControl = null }, { once: true })
}

/**
 * Whether the keyboard is walking a pane tab strip: focus is on a strip tab and shows the keyboard's focus ring
 * (`:focus-visible`), as it does after the arrows moved it there and not after a click, or on the control the strip's
 * Shift+Tab has just handed it to. The chat page and the composer then leave the keyboard where it is rather than
 * handing it to the composer of the chat the walk reached.
 */
export function keyboardOnTabStrip(element: Element | null): boolean {
  if (element && element === handedControl && element.isConnected) return true
  if (!(element instanceof HTMLElement) || element.getAttribute('role') !== 'tab' || !element.closest('[data-pane-tab-group]')) return false
  try {
    return element.matches(':focus-visible')
  } catch {
    // An engine without the selector cannot tell the keyboard from the pointer: the composer keeps its old behaviour.
    return false
  }
}
