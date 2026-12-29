import { commandMeta, keybindingsFor } from './catalog'
import { formatKeybinding } from './format'
import type { CommandHost, CommandId } from './types'
import type { ShortcutPlatform } from '@/lib/shortcut-platform'

/**
 * The first key that runs a command on this host, as a badge reads it (`Ctrl+P` in the desktop app, `Ctrl+K` in a
 * browser), or undefined when the host gives it none. A label beside a menu item or button reads this, never a
 * glyph of its own, so it can never name a key the host does not deliver.
 */
export function commandKeyLabel(
  id: CommandId,
  options: { host?: Exclude<CommandHost, 'both'>; platform?: ShortcutPlatform } = {},
): string | undefined {
  const meta = commandMeta(id)
  const binding = meta ? keybindingsFor(meta, options.host)[0] : undefined
  return binding ? formatKeybinding(binding, options.platform) : undefined
}
