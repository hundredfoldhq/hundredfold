import { nativeBridge } from '@/platform/native-bridge'

/**
 * Whether the browser itself goes back from the screen's edge, with its own slide: a browser or an installed page on
 * an iPhone or iPad. The page then arms no gesture and plays no slide for a POP it did not ask for. In the apps the
 * web view's own gesture is off.
 */
export function browserOwnsEdge(): boolean {
  if (nativeBridge()) return false
  const { userAgent, maxTouchPoints } = navigator
  // An iPad says it is a Macintosh; no Macintosh has a touch screen.
  return /iPhone|iPad|iPod/i.test(userAgent) || (/Macintosh/i.test(userAgent) && maxTouchPoints > 1)
}
