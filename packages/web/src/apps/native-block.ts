import { isDesktopShell, isNativeShell } from '@/lib/app-shell'
import { nativeBridge } from '@/platform/native-bridge'

/**
 * Where an app's page runs. The installed app's content policy refuses the `blob:` modules a page is loaded from, and
 * the dashboard there holds the shell's private bridge, so app code never runs in the dashboard itself. A desktop shell
 * that serves the sandboxed frame (`appFrames`) runs it in that; a phone shell, or an older desktop one, cannot.
 */
export function appsRunInFrame(): boolean {
  return isDesktopShell() && nativeBridge()?.appFrames === true
}

export function appsBlockedHere(): boolean {
  return isNativeShell() && !appsRunInFrame()
}
