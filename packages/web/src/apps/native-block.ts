import { isNativeShell } from '@/lib/app-shell'

/**
 * The installed app's content policy refuses the `blob:` modules an app's page is loaded from, so app code cannot run
 * there. This is the one place that knows it: remove it, and `NATIVE_SHELL_BLOCKS_APPS`, when the shell allows app code.
 */
const NATIVE_SHELL_BLOCKS_APPS = true

export function appsBlockedHere(): boolean {
  return NATIVE_SHELL_BLOCKS_APPS && isNativeShell()
}
