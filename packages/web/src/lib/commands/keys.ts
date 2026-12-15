import {
  controlOnly,
  detectShortcutPlatform,
  primaryModifierOnly,
  type ShortcutPlatform,
} from '@/lib/shortcut-platform'
import type { KeyStroke, Modifier } from './types'

/** Whether the event holds exactly the control keys the stroke asks for (shift and alt are checked beside it). */
function controlKeysMatch(e: KeyboardEvent, mods: KeyStroke['modifiers'], platform: ShortcutPlatform): boolean {
  const hasMeta = (mods ?? []).includes('meta')
  const hasCtrl = (mods ?? []).includes('ctrl')
  if (hasMeta) return primaryModifierOnly(e, platform)
  if (hasCtrl) return controlOnly(e)
  return !e.metaKey && !e.ctrlKey
}

/** What a US keyboard types for these keys with Shift held. A real keyboard reports the typed character as `key`
 *  (Mod+Shift+] arrives as `}`), where a test usually dispatches the base key, so a Shift stroke takes either. */
const SHIFTED_KEY: Readonly<Record<string, string>> = { '[': '{', ']': '}' }

function keyMatches(e: KeyboardEvent, stroke: KeyStroke): boolean {
  // '?' is produced by Shift+/, so it matches on e.key directly, with no other modifier.
  if (stroke.key === '?') return e.key === '?' && !e.metaKey && !e.altKey && !e.ctrlKey
  const eventKey = e.key.length === 1 ? e.key.toLowerCase() : e.key
  const strokeKey = stroke.key.length === 1 ? stroke.key.toLowerCase() : stroke.key
  if (eventKey === strokeKey) return true
  return (stroke.modifiers ?? []).includes('shift') && eventKey === SHIFTED_KEY[strokeKey]
}

function modifiersMatch(e: KeyboardEvent, mods: Modifier[], platform: ShortcutPlatform): boolean {
  if (!controlKeysMatch(e, mods, platform)) return false
  if (mods.includes('shift') !== e.shiftKey) return false
  // AltGr reads as Ctrl+Alt: with Alt wanted, the platform check above has already refused it.
  return mods.includes('alt') === e.altKey
}

/** Whether a keyboard event is the stroke, under a keyboard family (`meta` is Command on a Mac, Control elsewhere). */
export function matchesKeyStroke(e: KeyboardEvent, stroke: KeyStroke, platform: ShortcutPlatform = detectShortcutPlatform()): boolean {
  if (!keyMatches(e, stroke)) return false
  // '?' matched above on its own terms, whatever Shift it took to type.
  if (stroke.key === '?') return true
  return modifiersMatch(e, stroke.modifiers ?? [], platform)
}

/** A key that is only a modifier going down: it is part of the next stroke, never a stroke of its own. */
export function isModifierKey(key: string): boolean {
  return key === 'Control' || key === 'Shift' || key === 'Alt' || key === 'Meta' || key === 'AltGraph' || key === 'OS'
}

/** Whether the stroke is the same key and modifiers as another, platform aside. */
export function sameKeyStroke(a: KeyStroke, b: KeyStroke): boolean {
  const norm = (s: KeyStroke) => `${[...(s.modifiers ?? [])].sort().join('+')}+${s.key.length === 1 ? s.key.toLowerCase() : s.key}`
  return norm(a) === norm(b)
}

/** Whether the focus is inside the embedded terminal (xterm), whose Ctrl keys are the shell's, not the page's. */
export function focusInTerminal(): boolean {
  const active = document.activeElement
  return active instanceof Element && active.closest('.xterm') !== null
}

/** Whether the focus is in a field the operator types into. */
export function focusInEditor(): boolean {
  const active = document.activeElement as HTMLElement | null
  const tagName = active?.tagName?.toLowerCase() ?? ''
  return tagName === 'input' || tagName === 'textarea' || active?.isContentEditable === true
}
