import { formatKeyStroke } from "@/lib/commands/format"
import { detectShortcutPlatform, primaryModifierOnly, type ModifierState, type ShortcutPlatform } from "@/lib/shortcut-platform"

/** The key that re-runs a query as literal text: the platform's primary modifier with Enter. */
export function literalSearchKeyLabel(platform: ShortcutPlatform = detectShortcutPlatform()): string {
  return formatKeyStroke({ key: platform === "mac" ? "⏎" : "Enter", modifiers: ["meta"] }, platform)
}

/** Whether a key press is that key, so what the badges show is the key that works (⌘⏎ on a Mac, Ctrl+Enter elsewhere). */
export function isLiteralSearchKey(event: ModifierState & { key: string }, platform: ShortcutPlatform = detectShortcutPlatform()): boolean {
  return event.key === "Enter" && primaryModifierOnly(event, platform)
}
