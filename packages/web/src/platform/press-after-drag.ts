/** WebKit's mouse pointer. The release that follows carries the same id, which is what ties the two into one press. */
const MOUSE_POINTER_ID = 1

/** The `pointerdown` that a mousedown should have been preceded by. */
function pointerDownOf(event: MouseEvent): PointerEvent {
  const { clientX, clientY, screenX, screenY, ctrlKey, shiftKey, altKey, metaKey, button, buttons, detail, view } = event
  return new PointerEvent("pointerdown", {
    bubbles: true, cancelable: true, composed: true, view, detail,
    clientX, clientY, screenX, screenY, ctrlKey, shiftKey, altKey, metaKey, button, buttons,
    pointerId: MOUSE_POINTER_ID, pointerType: "mouse", isPrimary: true,
    // A pointer with no size reads as an assistive technology's to React Aria, which handles those another way.
    width: 1, height: 1, pressure: 0.5,
  })
}

/**
 * Gives the first press after a drag and drop its `pointerdown` back. WebKit (Safari, the desktop app on macOS and
 * Linux, the phone) sends none for it; Chromium and Firefox end a drag with `pointercancel` and carry on. Whatever
 * reads a press from `pointerdown` then misreads that one press: an entry of a menu is chosen twice, so a pin is
 * undone as it is made, and a button drawn with React Aria does nothing. The press's `mousedown` does arrive, so the
 * missing event is made from it. Listens on the window in capture, ahead of everything on the page.
 */
export function restorePressAfterDrag(): () => void {
  let dragged = false
  const onDragStart = () => { dragged = true }
  const onPointerDown = () => { dragged = false }
  const onMouseDown = (event: MouseEvent) => {
    // A press of the main button alone: a second button joining a held one has no pointerdown of its own anyway.
    if (!dragged || event.button !== 0 || event.buttons !== 1) return
    dragged = false
    if (event.target && !event.target.dispatchEvent(pointerDownOf(event))) event.preventDefault()
  }
  window.addEventListener("dragstart", onDragStart, true)
  window.addEventListener("pointerdown", onPointerDown, true)
  window.addEventListener("mousedown", onMouseDown, true)
  return () => {
    window.removeEventListener("dragstart", onDragStart, true)
    window.removeEventListener("pointerdown", onPointerDown, true)
    window.removeEventListener("mousedown", onMouseDown, true)
  }
}
