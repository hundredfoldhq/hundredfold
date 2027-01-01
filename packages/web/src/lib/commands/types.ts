/** Where a command or a key exists: both hosts, only the desktop app, or only a browser. */
export type CommandHost = 'both' | 'desktop' | 'web'

/** `meta` is the platform's primary modifier (Command on macOS, Control elsewhere); `ctrl` is the literal Control key. */
export type Modifier = 'meta' | 'ctrl' | 'shift' | 'alt'

export interface KeyStroke {
  key: string
  modifiers?: Modifier[]
}

export interface Keybinding {
  /** One stroke, or two for a chord (the first is a prefix that waits for the second). */
  sequence: [KeyStroke] | [KeyStroke, KeyStroke]
  /** Where this binding is live; default `both`. */
  host?: CommandHost
  /** A key the app owns outright, which wins even where the embedded terminal would use it. */
  winsInTerminal?: boolean
}

type TabNumber = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9

/**
 * Stable identity of every command. The native menu names these (`packages/shell/src-tauri/src/shortcuts.rs`),
 * so an id is never renamed once it ships.
 */
export type CommandId =
  | 'new-chat'
  | 'next-session'
  | 'prev-session'
  | 'next-employee'
  | 'delete-session'
  | 'delete-session-forward'
  | 'copy-chat'
  | 'close-overlay'
  | 'focus-chat'
  | 'keyboard-shortcuts'
  | 'close-tab'
  | 'prev-tab'
  | 'next-tab'
  | 'new-tab'
  | 'reopen-tab'
  | 'next-tab-ctrl'
  | 'prev-tab-ctrl'
  | 'go-last-tab'
  | `tab-${TabNumber}`
  | `go-tab-${Exclude<TabNumber, 9>}`
  | 'show-commands'
  | 'quick-open'
  | 'close-all-tabs'
  | 'close-other-tabs'
  | 'split-right'
  | 'focus-pane-left'
  | 'focus-pane-right'
  | 'toggle-sidebar'
  | 'open-todos'
  | 'open-memory'
  | 'open-settings'
  | 'open-statistics'
  | 'statistics-7d'
  | 'statistics-30d'
  | 'statistics-90d'
  | 'switch-gateway'
  | 'reload-window'
  | 'todo-assign'
  | 'todo-move'
  | 'todo-new'
  | 'todo-archive-done'
  | 'cron-run'
  /** An app's own command, `app:<app>:<command>`: not in the catalogue, so its handler carries its `meta`. */
  | `app:${string}`

export interface CommandMeta {
  id: CommandId
  /** The name the palette shows and searches. */
  title: string
  category: string
  keybindings?: Keybinding[]
  /** Whether the palette lists it; default true. False for keys that are no command of their own. */
  palette?: boolean
  /** Where the command exists at all; default `both`. */
  host?: CommandHost
  /** Extra words the palette matches. */
  aliases?: string[]
}

export interface CommandHandler {
  run: () => void
  /** False leaves the command out of the palette and makes its key do nothing. */
  enabled?: boolean
  /** What the palette shows, for a command the catalogue does not list. It has no keys. */
  meta?: CommandMeta
}

export interface AvailableCommand {
  meta: CommandMeta
  /** This host's keybindings only. */
  keybindings: Keybinding[]
  run: () => void
}
