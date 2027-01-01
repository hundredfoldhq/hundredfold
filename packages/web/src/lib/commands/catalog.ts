import { isNativeShell } from '@/lib/app-shell'
import type { CommandHost, CommandId, CommandMeta, Keybinding, KeyStroke, Modifier } from './types'

/** The order categories are presented in, shared by the `?` overlay, Settings and the palette. */
export const COMMAND_CATEGORY_ORDER: readonly string[] = ['Navigation', 'Actions', 'Todo', 'Cron', 'Help']

const key = (name: string, ...modifiers: Modifier[]): KeyStroke => (modifiers.length > 0 ? { key: name, modifiers } : { key: name })
const one = (name: string, ...modifiers: Modifier[]): Keybinding => ({ sequence: [key(name, ...modifiers)] })
const chord = (first: KeyStroke, second: KeyStroke, extra: Partial<Keybinding> = {}): Keybinding => ({ sequence: [first, second], ...extra })

/** The desktop app's browser-style keys: a browser keeps them for its own tabs, so only the desktop app has them, and they win in the terminal as in a tab strip. */
const desktopKey = (name: string, ...modifiers: Modifier[]): Keybinding => ({ sequence: [key(name, ...modifiers)], host: 'desktop', winsInTerminal: true })

const TAB_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const
const GO_TAB_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8] as const

/**
 * Every command Hundredfold offers: the keys, the `?` overlay, Settings, the palette and the native menu
 * all read this one list. The behaviour behind a command is registered at runtime by whichever component
 * owns it (`useRegisterCommands`); a command with no live handler is simply absent.
 *
 * A command's own `host` is only for one that does not exist off that host (Switch Gateway, Reload Window). A command
 * whose key a browser merely keeps (the tab keys) stays in the palette on the web, with `host` on the binding.
 */
export const COMMAND_CATALOG: readonly CommandMeta[] = [
  { id: 'show-commands', title: 'Show All Commands', category: 'Navigation', aliases: ['command palette'], keybindings: [desktopKey('p', 'meta', 'shift'), desktopKey('F1'), { sequence: [key('F1')], host: 'web', winsInTerminal: true }] },
  // The web has Mod+K, which also arms the chord prefix (Mod+P is print and Mod+Shift+P a private window there).
  { id: 'quick-open', title: 'Quick Open', category: 'Navigation', aliases: ['search', 'go to'], keybindings: [desktopKey('p', 'meta'), { sequence: [key('k', 'meta')], host: 'web' }] },
  { id: 'new-chat', title: 'New Chat', category: 'Actions', keybindings: [one('n')] },
  { id: 'next-session', title: 'Next Session', category: 'Navigation', keybindings: [one('j')] },
  { id: 'prev-session', title: 'Previous Session', category: 'Navigation', keybindings: [one('k')] },
  { id: 'next-employee', title: 'Next Agent', category: 'Navigation', keybindings: [one('e')] },
  { id: 'delete-session', title: 'Delete Session', category: 'Actions', keybindings: [one('Backspace')] },
  { id: 'delete-session-forward', title: 'Delete Session', category: 'Actions', palette: false, keybindings: [one('Delete')] },
  { id: 'copy-chat', title: 'Copy Chat', category: 'Actions', keybindings: [one('c')] },
  { id: 'close-overlay', title: 'Close Overlay', category: 'Navigation', palette: false, keybindings: [one('Escape')] },
  { id: 'focus-chat', title: 'Focus Chat', category: 'Actions', keybindings: [one('/')] },
  { id: 'keyboard-shortcuts', title: 'Keyboard Shortcuts', category: 'Help', aliases: ['keys', 'keybindings'], keybindings: [one('?'), chord(key('k', 'meta'), key('s', 'meta'))] },
  { id: 'open-settings', title: 'Open Settings', category: 'Navigation', aliases: ['preferences'], keybindings: [one(',', 'meta')] },
  { id: 'open-todos', title: 'Open Todos', category: 'Navigation', aliases: ['board', 'tasks'] },
  { id: 'open-memory', title: 'Open Memory', category: 'Navigation', aliases: ['remember', 'memories'] },
  { id: 'open-statistics', title: 'Statistics', category: 'Navigation', aliases: ['token', 'usage', 'spend', 'cost'] },
  { id: 'statistics-7d', title: 'Statistics: Last 7 Days', category: 'Navigation', aliases: ['token', 'usage', 'spend', 'cost', 'week'] },
  { id: 'statistics-30d', title: 'Statistics: Last 30 Days', category: 'Navigation', aliases: ['token', 'usage', 'spend', 'cost', 'month'] },
  { id: 'statistics-90d', title: 'Statistics: Last 90 Days', category: 'Navigation', aliases: ['token', 'usage', 'spend', 'cost', 'quarter'] },
  { id: 'toggle-sidebar', title: 'Toggle Sidebar', category: 'Navigation', aliases: ['chat list'], keybindings: [one('b', 'meta'), one('s', 'meta', 'alt')] },
  { id: 'split-right', title: 'Split Right', category: 'Navigation', aliases: ['split pane'], keybindings: [one('\\', 'meta')] },
  { id: 'focus-pane-left', title: 'Focus Pane to the Left', category: 'Navigation', keybindings: [chord(key('k', 'meta'), key('ArrowLeft', 'meta'))] },
  { id: 'focus-pane-right', title: 'Focus Pane to the Right', category: 'Navigation', keybindings: [chord(key('k', 'meta'), key('ArrowRight', 'meta'))] },
  // A browser keeps Mod+W for its own tab and the page never sees it, so only the desktop app has the key.
  { id: 'close-tab', title: 'Close Tab', category: 'Actions', keybindings: [{ sequence: [key('w', 'meta')], host: 'desktop' }] },
  { id: 'close-all-tabs', title: 'Close All Tabs', category: 'Actions', keybindings: [chord(key('k', 'meta'), key('w', 'meta'), { host: 'desktop' })] },
  { id: 'close-other-tabs', title: 'Close Other Tabs', category: 'Actions' },
  { id: 'prev-tab', title: 'Previous Tab', category: 'Navigation', keybindings: [one('[', 'meta', 'shift')] },
  { id: 'next-tab', title: 'Next Tab', category: 'Navigation', keybindings: [one(']', 'meta', 'shift')] },
  { id: 'new-tab', title: 'New Chat in New Tab', category: 'Actions', keybindings: [desktopKey('n', 'meta')] },
  { id: 'reopen-tab', title: 'Reopen Closed Tab', category: 'Actions', keybindings: [desktopKey('t', 'meta', 'shift')] },
  { id: 'next-tab-ctrl', title: 'Next Tab', category: 'Navigation', palette: false, keybindings: [desktopKey('Tab', 'ctrl')] },
  { id: 'prev-tab-ctrl', title: 'Previous Tab', category: 'Navigation', palette: false, keybindings: [desktopKey('Tab', 'ctrl', 'shift')] },
  // The numbered tabs are many keys for one idea, so the palette leaves them out.
  ...GO_TAB_NUMBERS.map((n): CommandMeta => ({
    id: `go-tab-${n}`, title: `Go to Tab ${n}`, category: 'Navigation', palette: false, keybindings: [desktopKey(String(n), 'meta')],
  })),
  { id: 'go-last-tab', title: 'Go to Last Tab', category: 'Navigation', palette: false, keybindings: [desktopKey('9', 'meta')] },
  ...TAB_NUMBERS.map((n): CommandMeta => ({
    id: `tab-${n}`, title: `Tab ${n}`, category: 'Navigation', palette: false, keybindings: [one(String(n), 'meta', 'alt')],
  })),
  { id: 'switch-gateway', title: 'Switch Gateway', category: 'Navigation', host: 'desktop' },
  { id: 'reload-window', title: 'Reload Window', category: 'Actions', host: 'desktop', keybindings: [{ sequence: [key('r', 'meta')], host: 'desktop' }] },
  { id: 'todo-assign', title: 'Assign…', category: 'Todo' },
  { id: 'todo-move', title: 'Move…', category: 'Todo' },
  { id: 'todo-new', title: 'New…', category: 'Todo' },
  { id: 'todo-archive-done', title: 'Archive Done Sessions…', category: 'Todo', aliases: ['archive all sessions', 'archive all', 'archive done todos'] },
  { id: 'cron-run', title: 'Run Now…', category: 'Cron' },
]

/** The host this page runs in. */
export function currentHost(): Exclude<CommandHost, 'both'> {
  return isNativeShell() ? 'desktop' : 'web'
}

/** Whether something scoped to `host` is live on the `current` one. */
export function onHost(host: CommandHost | undefined, current: Exclude<CommandHost, 'both'> = currentHost()): boolean {
  return host === undefined || host === 'both' || host === current
}

/** The commands that exist on a host, in catalog order. */
export function catalogFor(host: Exclude<CommandHost, 'both'> = currentHost()): CommandMeta[] {
  return COMMAND_CATALOG.filter(meta => onHost(meta.host, host))
}

/** A command's keybindings that are live on a host. */
export function keybindingsFor(meta: CommandMeta, host: Exclude<CommandHost, 'both'> = currentHost()): Keybinding[] {
  return (meta.keybindings ?? []).filter(binding => onHost(binding.host, host))
}

export function commandMeta(id: CommandId): CommandMeta | undefined {
  return COMMAND_CATALOG.find(meta => meta.id === id)
}
