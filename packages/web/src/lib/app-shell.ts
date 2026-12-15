import { nativeBridge } from "@/platform/native-bridge"

/** The native shell: pages come from its own origin, and its windows and blob navigations are refused. */
export function isNativeShell(): boolean {
  return nativeBridge() !== undefined
}

/** An installed app window (a home-screen PWA): a link that opens a browser tab there leaves the app, and on iOS the browser has no session. */
export function isStandaloneDisplay(): boolean {
  return typeof window !== "undefined" && window.matchMedia?.("(display-mode: standalone)").matches === true
}

/** Whether links must stay inside the app: no browser tab exists to hand them to, or it is not signed in. */
export function isInstalledApp(): boolean {
  return isNativeShell() || isStandaloneDisplay()
}

/**
 * The `target` for a link that leaves the app. The native shell sends a navigation away from its own pages to the
 * system browser, and cancels it so the app stays put. A `_blank` link did not reach that in the macOS shell: with real
 * mouse events, neither the shell's navigation handler nor its new-window handler fired and the click opened nothing,
 * while a link with no target reached the navigation handler on the first click. So the shell's links name no target.
 * A browser tab and a home-screen app keep `_blank`.
 */
export function externalLinkTarget(): "_blank" | undefined {
  return isNativeShell() ? undefined : "_blank"
}

/** A click that asks a browser for a new tab (middle, or with a modifier). */
export function wantsBrowserTab(event: { metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; altKey: boolean; button: number }): boolean {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0
}

/**
 * Whether a saved file should go to the platform's share sheet rather than be downloaded: an installed app (a
 * download there has nowhere to land) or a touch-first device. Desktop browsers that can also share files (Chrome on
 * Windows) still download, which is what a person at a desk expects Save to do.
 */
export function prefersShareSheet(): boolean {
  if (isInstalledApp()) return true
  return typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches === true
}
