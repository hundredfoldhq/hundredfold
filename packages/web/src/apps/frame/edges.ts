/**
 * Stops for Tab at the two edges of an app's frame, in the dashboard, for while the keyboard is in a page inside the app's. No
 * browser tells of a key pressed there, so a Tab straight from it to another app would look like that app taking the keyboard.
 * It stops here first, where the next one is heard. An app that has the keyboard itself says when Tab takes it, and has no such stops.
 */
import { pressInDashboard } from './forwarded-keys'

function edge(name: string): HTMLElement {
  const stop = document.createElement('div')
  stop.setAttribute('role', 'group')
  stop.setAttribute('aria-label', name)
  stop.setAttribute('data-app-edge', '')
  // Over the whole app, so that the outline is around it.
  stop.className = 'absolute inset-0 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--accent)]'
  stop.style.pointerEvents = 'none'
  stop.addEventListener('keydown', toDashboardOnly)
  return stop
}

/**
 * The note's editor hears keys at the document, and would take one pressed here for its own. So none gets there, and a shortcut, held
 * with a modifier or F1, is pressed where the dashboard's are heard. A plain key does nothing here, and Tab what the browser does.
 */
function toDashboardOnly(event: KeyboardEvent): void {
  event.stopPropagation()
  const shortcut = event.ctrlKey || event.metaKey || event.altKey || event.key === 'F1'
  if (shortcut && !pressInDashboard(event)) event.preventDefault()
}

export function edgesOf(frame: HTMLIFrameElement, name: string) {
  const [before, after] = [edge(name), edge(name)]
  return {
    /** One that has the focus keeps it when they are stops no longer, and Tab goes on from there. */
    stops(on: boolean): void {
      if (on && frame.isConnected && !before.isConnected) {
        frame.before(before)
        frame.after(after)
      }
      for (const each of [before, after]) each.tabIndex = on ? 0 : -1
    },
    remove(): void {
      before.remove()
      after.remove()
    },
  }
}
