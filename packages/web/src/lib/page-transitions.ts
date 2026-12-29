import { nativeBridge } from '@/platform/native-bridge'

/**
 * Whether a link to another page cross-fades into it (a view transition). Not in the Linux desktop app: WebKitGTK 2.50
 * crashes the whole app when one runs there. One would also draw the page over the window's rounded corners, which stay
 * square once painted (window-chrome-state.ts).
 */
export function pageTransitions(): boolean {
  return nativeBridge()?.platform !== 'linux'
}
