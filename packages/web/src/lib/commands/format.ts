import { detectShortcutPlatform, modifierLabels, type ShortcutPlatform } from '@/lib/shortcut-platform'
import type { Keybinding, KeyStroke } from './types'

const KEY_GLYPHS: Record<string, string> = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓' }

/** One stroke as a badge label: `⌘⌥S` on a Mac, `Ctrl+Alt+S` on Windows and Linux. */
export function formatKeyStroke(stroke: KeyStroke, platform: ShortcutPlatform = detectShortcutPlatform()): string {
  const labels = modifierLabels(platform)
  const parts: string[] = (stroke.modifiers ?? []).map(mod => (mod === 'meta' ? labels.primary : mod === 'ctrl' ? labels.ctrl : mod === 'shift' ? labels.shift : labels.alt))
  parts.push(KEY_GLYPHS[stroke.key] ?? (stroke.key.length === 1 ? stroke.key.toUpperCase() : stroke.key))
  return parts.join(labels.join)
}

/** A keybinding as a badge label; a chord reads as its strokes in turn: `Ctrl+K Ctrl+W`, `⌘K ⌘W`. */
export function formatKeybinding(kb: Keybinding, platform: ShortcutPlatform = detectShortcutPlatform()): string {
  return kb.sequence.map(stroke => formatKeyStroke(stroke, platform)).join(' ')
}
