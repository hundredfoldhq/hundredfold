/** How long, in frames, focus is waited for when a closed menu's surface is still on its way out. */
const MAX_WAIT_FRAMES = 40

/** Focus that has fallen to the body, or to something the trigger sits in (a dialog). */
function isAdrift(active: Element | null, trigger: Element) {
  return !active || active === document.body || (active !== trigger && active.contains(trigger))
}

/**
 * Puts focus back on the trigger once a menu has closed, unless focus has gone somewhere deliberate (a press on
 * another control, an item that focused a field). React Aria restores focus itself, but not when something else got
 * there first (a modal that holds focus in its box hands focus that leaves it back to the box, and then neither is
 * "the body"), nor in a browser whose buttons take no focus from a press.
 *
 * The surface is still in the page while it animates out, and focus stays inside it. A modal pulls focus to itself
 * only once the surface has gone, so this keeps looking until focus is on the body or on an ancestor of the trigger
 * (the dialog), or is anywhere else that is not the exiting surface.
 *
 * A menu asks for `atOnce`: focus still inside it as it starts to close is taken back then, so that a key pressed
 * while it fades out reaches the trigger and can open it again. That does not wait for a frame, which a busy page may
 * not draw until the fade is over.
 */
export function returnFocusTo(trigger: HTMLElement | null, { atOnce = false }: { atOnce?: boolean } = {}) {
  let frames = 0
  const look = () => {
    if (!trigger?.isConnected) return
    const active = document.activeElement
    const leaving = Boolean(active?.closest("[data-menu-surface]"))
    // Only out of a menu still fading: by now it may have been opened again, and then the focus is its own.
    const takeBack = atOnce && Boolean(active?.closest("[data-menu-surface][data-exiting]"))
    if (isAdrift(active, trigger) || takeBack) {
      trigger.focus({ preventScroll: true })
      return
    }
    if (leaving && frames++ < MAX_WAIT_FRAMES) requestAnimationFrame(look)
  }
  if (atOnce) setTimeout(look)
  else requestAnimationFrame(look)
}
