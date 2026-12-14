import { useEffect } from 'react'
import {
  controlOnly,
  detectShortcutPlatform,
  primaryModifierOnly,
  type ShortcutPlatform,
} from '@/lib/shortcut-platform'

export interface ShortcutDef {
  /** The catalog id (lib/shortcut-catalog.ts), which a native menu activation names. */
  id?: string
  /** `desktop`: a key the desktop app owns outright, which wins even where a terminal would use it (see the terminal guard below). */
  scope?: 'desktop'
  key: string
  /**
   * `meta` is the platform's primary modifier: Command on macOS, Control on Windows and Linux.
   * `ctrl` is the literal Control key on every platform (Ctrl+Tab).
   */
  modifiers?: ('meta' | 'ctrl' | 'shift' | 'alt')[]
  category: 'Navigation' | 'Actions' | 'Help'
  description: string
  action: () => void
  enabled?: boolean
}

export interface ShortcutOptions {
  isModalOpen?: boolean
  /** The keyboard family to read `meta` under; detected from the host when absent (tests pin it). */
  platform?: ShortcutPlatform
}

/** Whether the event holds exactly the control keys the shortcut asks for (shift and alt are checked beside it). */
function controlKeysMatch(e: KeyboardEvent, mods: ShortcutDef['modifiers'], platform: ShortcutPlatform): boolean {
  const hasMeta = (mods ?? []).includes('meta')
  const hasCtrl = (mods ?? []).includes('ctrl')
  if (hasMeta) return primaryModifierOnly(e, platform)
  if (hasCtrl) return controlOnly(e)
  return !e.metaKey && !e.ctrlKey
}

/** The event the desktop shell's menu raises on the window; `detail` is a catalog shortcut id (shell: src/shortcuts.rs). */
export const MENU_SHORTCUT_EVENT = 'hundredfold:menu-shortcut'

/**
 * A shortcut the native menu and the page's own key handler can both deliver (Windows may give a key to
 * the menu and the WebView): the same shortcut arriving from the other source inside this window is the
 * same press. A source repeating itself (a held key, two quick presses) is never suppressed.
 *
 * Limits, by design: it is time-based, so a menu activation that reaches a busy page later than this window
 * after the key would run twice, and a genuine second press arriving from the other source inside it is
 * taken for an echo. Where the OS gives a key to the menu or the page, never both (macOS, GTK), neither
 * can happen; Windows has not been run.
 */
const SAME_PRESS_MS = 150
type PressSource = 'key' | 'menu'
const lastRun = new Map<string, { at: number; source: PressSource }>()

/** Whether this delivery is the other source's echo of a press that already ran; records the press otherwise. */
function isEchoOfPress(id: string | undefined, source: PressSource, now: number): boolean {
  if (!id) return false
  const before = lastRun.get(id)
  if (before && before.source !== source && now - before.at < SAME_PRESS_MS) return true
  lastRun.set(id, { at: now, source })
  return false
}

/** Test hook: forget which presses already ran. */
export function resetShortcutPressMemory(): void {
  lastRun.clear()
}

/** Whether the focus is inside the embedded terminal (xterm), whose Ctrl keys are the shell's, not the page's. */
function focusInTerminal(): boolean {
  const active = document.activeElement
  return active instanceof Element && active.closest('.xterm') !== null
}

export function matchesShortcut(e: KeyboardEvent, s: ShortcutDef, platform: ShortcutPlatform = detectShortcutPlatform()): boolean {
  const mods = s.modifiers ?? []
  const hasShift = mods.includes('shift')
  const hasAlt = mods.includes('alt')

  // Special case: '?' is produced by Shift+/, match on e.key directly
  if (s.key === '?') {
    if (e.key !== '?') return false
    if (e.metaKey || e.altKey || e.ctrlKey) return false
    return true
  }

  // Key comparison: case-insensitive for single letters
  const eventKey = e.key.length === 1 ? e.key.toLowerCase() : e.key
  const defKey = s.key.length === 1 ? s.key.toLowerCase() : s.key

  if (eventKey !== defKey) return false

  if (!controlKeysMatch(e, mods, platform)) return false
  if (hasShift !== e.shiftKey) return false
  // AltGr reads as Ctrl+Alt: with Alt wanted, the platform check above has already refused it.
  if (hasAlt !== e.altKey) return false

  return true
}

export function useKeyboardShortcuts(shortcuts: ShortcutDef[], options: ShortcutOptions = {}) {
  const platform = options.platform
  useEffect(() => {
    const family = platform ?? detectShortcutPlatform()
    function handleKeyDown(e: KeyboardEvent) {
      const active = document.activeElement as HTMLElement | null
      const tagName = active?.tagName?.toLowerCase() ?? ''
      const isEditing = tagName === 'input' || tagName === 'textarea' || active?.isContentEditable === true

      for (const s of shortcuts) {
        if (s.enabled === false) continue
        if (!matchesShortcut(e, s, family)) continue

        const hasModifiers = (s.modifiers ?? []).length > 0
        const isThisEscape = s.key === 'Escape'

        // Modal guard: only Escape passes
        if (options.isModalOpen && !isThisEscape) continue

        // Terminal guard: off a Mac, `meta` is Ctrl, and Ctrl+\, Ctrl+W and the rest are the terminal's own keys
        // (SIGQUIT, delete-word). A shortcut a browser could already reach keeps out of the terminal, as it
        // did when Ctrl matched nothing. The desktop app's tab keys (scope `desktop`) win there, as in a browser's tab strip.
        if (family !== 'mac' && (s.modifiers ?? []).includes('meta') && s.scope !== 'desktop' && focusInTerminal()) continue

        // Input guard: block single-key shortcuts (except Escape) when editing
        if (isEditing && !hasModifiers && !isThisEscape) continue

        e.preventDefault()
        if (!isEchoOfPress(s.id, 'key', Date.now())) s.action()
        return
      }
    }
    // The desktop shell's menu: it takes a key before the page can (macOS) and says which shortcut it was.
    function handleMenu(e: Event) {
      const id = (e as CustomEvent<unknown>).detail
      if (typeof id !== 'string') return
      const target = shortcuts.find((s) => s.id === id && s.enabled !== false)
      if (!target || (options.isModalOpen && target.key !== 'Escape')) return
      if (!isEchoOfPress(target.id, 'menu', Date.now())) target.action()
    }
    window.addEventListener('keydown', handleKeyDown)
    window.addEventListener(MENU_SHORTCUT_EVENT, handleMenu)
    return () => {
      window.removeEventListener('keydown', handleKeyDown)
      window.removeEventListener(MENU_SHORTCUT_EVENT, handleMenu)
    }
  }, [shortcuts, options.isModalOpen, platform])
}
