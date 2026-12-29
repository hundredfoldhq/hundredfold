/**
 * Bring an element a link asked for into view and put focus on it, so a keyboard or a screen reader starts where the
 * eye does. The element need not be focusable by Tab: one that is not is given `tabindex="-1"`.
 */
export function revealElement(element: HTMLElement | null): void {
  if (!element) return
  if (!element.hasAttribute("tabindex")) element.tabIndex = -1
  element.scrollIntoView({ block: "start" })
  element.focus({ preventScroll: true })
}
