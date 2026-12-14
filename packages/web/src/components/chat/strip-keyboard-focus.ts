/**
 * Whether the keyboard is walking a pane tab strip: focus is on a strip tab and shows the keyboard's focus ring
 * (`:focus-visible`), as it does after the arrows moved it there and not after a click. The chat page and the
 * composer then leave the keyboard on the strip rather than handing it to the composer of the chat the walk reached.
 */
export function keyboardOnTabStrip(element: Element | null): boolean {
  if (!(element instanceof HTMLElement) || element.getAttribute('role') !== 'tab' || !element.closest('[data-pane-tab-group]')) return false
  try {
    return element.matches(':focus-visible')
  } catch {
    // An engine without the selector cannot tell the keyboard from the pointer: the composer keeps its old behaviour.
    return false
  }
}
