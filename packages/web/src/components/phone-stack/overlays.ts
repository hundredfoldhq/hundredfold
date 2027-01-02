/* Open sheets, menus and dialogs, as the stack asks about them. They are drawn outside the screens, so they are found
 * in the document, and closed the way a person would close them. */

const OVERLAY = '[role="dialog"], [role="alertdialog"], [role="menu"], [data-slot="popover-content"], [data-slot="select-content"]'

/** The open ones, the uppermost last. One inside a covered screen or on its way out is not open. */
export function openOverlays(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(OVERLAY)].filter(
    (element) => !element.closest('[inert], [hidden], [data-exiting]') && element.checkVisibility?.() !== false,
  )
}

/** Asks an overlay to close, as Escape does. One that may not be dismissed stays. */
export function closeOverlay(overlay: HTMLElement): void {
  if (!overlay.isConnected) return
  overlay.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true }))
}
