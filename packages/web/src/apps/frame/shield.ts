/**
 * A frame swallows the pointer: a tab dragged across one, or a pane's divider pulled over it, would stall there. While
 * the button that went down in the dashboard is held, or a drag of the dashboard's is under way, frames let the pointer
 * through. A press that starts inside a frame is never heard here, so using an app is not affected.
 */
const PRESSED = 'data-pointer-held'
let installed = false

export function shieldFramesWhilePressed(): void {
  if (installed) return
  installed = true
  let dragging = false
  const hold = () => document.documentElement.setAttribute(PRESSED, '')
  const release = () => {
    dragging = false
    document.documentElement.removeAttribute(PRESSED)
  }
  window.addEventListener('pointerdown', (event) => {
    // Not the press a frame reports (mount.ts): its button is down inside the frame, and holding here would lift the
    // frame out from under its own click.
    if (event.isTrusted && event.button === 0) hold()
  }, true)
  window.addEventListener('dragstart', () => {
    dragging = true
    hold()
  }, true)
  // A drag cancels the pointer that started it, so that cancel is not the end of the press.
  window.addEventListener('pointercancel', () => {
    if (!dragging) release()
  }, true)
  for (const type of ['pointerup', 'dragend', 'drop']) window.addEventListener(type, release, true)
  window.addEventListener('blur', release)
}
