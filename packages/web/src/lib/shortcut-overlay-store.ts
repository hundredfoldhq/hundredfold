import { useSyncExternalStore } from 'react'

/**
 * Whether the `?` keyboard-shortcuts card is showing. A store rather than a component's state because two
 * owners reach it: the app shell opens it (the `keyboard-shortcuts` command, from any page) and the chat
 * page's Escape closes it along with its own menus.
 */
let open = false
const listeners = new Set<() => void>()

function set(next: boolean): void {
  if (open === next) return
  open = next
  for (const listener of [...listeners]) listener()
}

export const isShortcutOverlayOpen = () => open
export const toggleShortcutOverlay = () => set(!open)
export const closeShortcutOverlay = () => set(false)

export function useShortcutOverlayOpen(): boolean {
  return useSyncExternalStore(
    (listener) => { listeners.add(listener); return () => { listeners.delete(listener) } },
    () => open,
    () => false,
  )
}
