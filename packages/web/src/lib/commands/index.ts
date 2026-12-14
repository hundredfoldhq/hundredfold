/*
 * STAND-IN. The command registry is built elsewhere; this module has exactly
 * the signatures the palette needs from it and nothing more, so that the
 * palette can be built and tested before the registry lands. It is dropped and
 * replaced by the registry's own `lib/commands/` at integration: nothing in the
 * palette reaches past these exports.
 */
import { useEffect, useSyncExternalStore } from 'react'
import { isNativeShell } from '@/lib/app-shell'
import { detectShortcutPlatform, modifierLabels, type ShortcutPlatform } from '@/lib/shortcut-platform'

export type CommandHost = 'both' | 'desktop' | 'web'
export type Modifier = 'meta' | 'ctrl' | 'shift' | 'alt'
export interface KeyStroke { key: string; modifiers?: Modifier[] }
export interface Keybinding { sequence: [KeyStroke] | [KeyStroke, KeyStroke]; host?: CommandHost; winsInTerminal?: boolean }

export type CommandId =
  | 'new-chat'
  | 'show-commands'
  | 'quick-open'
  | 'keyboard-shortcuts'
  | 'open-settings'
  | 'toggle-sidebar'
  | 'close-all-tabs'
  | 'todo-assign'
  | 'todo-move'
  | 'todo-new'
  | 'cron-run'

export interface CommandMeta {
  id: CommandId
  title: string
  category: string
  keybindings?: Keybinding[]
  palette?: boolean
  host?: CommandHost
  aliases?: string[]
}

export interface CommandHandler { run: () => void; enabled?: boolean }

const key = (k: string, ...modifiers: Modifier[]): KeyStroke => ({ key: k, modifiers })

export const COMMAND_CATALOG: readonly CommandMeta[] = [
  { id: 'show-commands', title: 'Show All Commands', category: 'View', keybindings: [{ sequence: [key('p', 'meta', 'shift')], host: 'desktop' }, { sequence: [{ key: 'F1' }] }] },
  { id: 'quick-open', title: 'Quick Open', category: 'View', keybindings: [{ sequence: [key('p', 'meta')], host: 'desktop' }, { sequence: [key('k', 'meta')], host: 'web' }] },
  { id: 'new-chat', title: 'New Chat', category: 'Chat', keybindings: [{ sequence: [{ key: 'n' }] }] },
  { id: 'toggle-sidebar', title: 'Toggle Sidebar', category: 'View', keybindings: [{ sequence: [key('b', 'meta')] }] },
  { id: 'open-settings', title: 'Open Settings', category: 'Preferences', keybindings: [{ sequence: [key(',', 'meta')] }] },
  { id: 'keyboard-shortcuts', title: 'Keyboard Shortcuts', category: 'Help', keybindings: [{ sequence: [key('k', 'meta'), key('s', 'meta')] }, { sequence: [{ key: '?' }] }] },
  { id: 'close-all-tabs', title: 'Close All Tabs', category: 'View', host: 'desktop', keybindings: [{ sequence: [key('k', 'meta'), key('w', 'meta')], host: 'desktop' }] },
  { id: 'todo-assign', title: 'Assign…', category: 'Todo' },
  { id: 'todo-move', title: 'Move…', category: 'Todo' },
  { id: 'todo-new', title: 'New…', category: 'Todo' },
  { id: 'cron-run', title: 'Run Now…', category: 'Cron' },
]

export interface AvailableCommand { meta: CommandMeta; keybindings: Keybinding[]; run: () => void }

interface Registration { token: symbol; handlers: Partial<Record<CommandId, CommandHandler>> }
let registrations: Registration[] = []
let version = 0
const listeners = new Set<() => void>()
const changed = () => { version += 1; listeners.forEach(listen => listen()) }
const subscribe = (listen: () => void) => { listeners.add(listen); return () => { listeners.delete(listen) } }

export function useRegisterCommands(handlers: Partial<Record<CommandId, CommandHandler>>): void {
  useEffect(() => {
    const entry: Registration = { token: Symbol('commands'), handlers }
    registrations = [...registrations, entry]
    changed()
    return () => { registrations = registrations.filter(item => item !== entry); changed() }
  }, [handlers])
}

function liveHandler(id: CommandId): CommandHandler | undefined {
  for (let index = registrations.length - 1; index >= 0; index -= 1) {
    const handler = registrations[index].handlers[id]
    if (handler) return handler.enabled === false ? undefined : handler
  }
  return undefined
}

function hostMatches(host: CommandHost | undefined, native: boolean): boolean {
  return host === undefined || host === 'both' || (host === 'desktop') === native
}

function availableNow(): AvailableCommand[] {
  const native = isNativeShell()
  const out: AvailableCommand[] = []
  for (const meta of COMMAND_CATALOG) {
    const handler = hostMatches(meta.host, native) ? liveHandler(meta.id) : undefined
    if (!handler) continue
    out.push({ meta, keybindings: (meta.keybindings ?? []).filter(kb => hostMatches(kb.host, native)), run: handler.run })
  }
  return out
}

export function useAvailableCommands(): AvailableCommand[] {
  useSyncExternalStore(subscribe, () => version, () => version)
  return availableNow()
}

export function runCommand(id: CommandId): boolean {
  const handler = liveHandler(id)
  handler?.run()
  return handler !== undefined
}

const ARROWS: Record<string, string> = { ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓' }

function formatStroke(stroke: KeyStroke, platform: ShortcutPlatform): string {
  const labels = modifierLabels(platform)
  const parts: string[] = (stroke.modifiers ?? []).map(mod => (mod === 'meta' ? labels.primary : mod === 'ctrl' ? labels.ctrl : mod === 'shift' ? labels.shift : labels.alt))
  parts.push(ARROWS[stroke.key] ?? (stroke.key.length === 1 ? stroke.key.toUpperCase() : stroke.key))
  return parts.join(labels.join)
}

/** "Ctrl+K Ctrl+W" / "⌘K ⌘W". */
export function formatKeybinding(kb: Keybinding, platform: ShortcutPlatform = detectShortcutPlatform()): string {
  return kb.sequence.map(stroke => formatStroke(stroke, platform)).join(' ')
}
