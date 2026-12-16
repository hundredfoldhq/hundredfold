import {
  modifierLabels,
  primaryModifierOnly,
  type ModifierState,
  type ShortcutPlatform,
} from "@/lib/shortcut-platform"

/** The submit hint for "create and keep the dialog open": `⇧⌘↵` on a Mac, `Ctrl+Shift+Enter` elsewhere. */
export function createMoreHint(platform: ShortcutPlatform): string {
  const labels = modifierLabels(platform)
  if (platform === "mac") return `${labels.shift}${labels.primary}↵`
  return [labels.primary, labels.shift, "Enter"].join(labels.join)
}

/**
 * Whether a keydown is the dialog's submit chord: Enter with the platform's primary modifier
 * (Command on a Mac, Control elsewhere) and not the other one. This is the same modifier the
 * hint shows. Shift is read by the caller to choose between create and create-more.
 */
export function isCreateChord(
  event: Pick<KeyboardEvent, "key"> & ModifierState,
  platform: ShortcutPlatform,
): boolean {
  return event.key === "Enter" && primaryModifierOnly(event, platform)
}
