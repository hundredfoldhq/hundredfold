/**
 * The keys a frame may press on the dashboard. An app that has been clicked can give itself the focus and send any key
 * it likes, so the list is of what a key may do: open and move about. Not Close Window, Reload, Close All Tabs or
 * anything that deletes, and not the chord prefix that leads to some of those.
 */
import { commandMeta, keybindingsFor } from '@/lib/commands/catalog'
import { matchesKeyStroke } from '@/lib/commands/keys'
import type { CommandId, KeyStroke } from '@/lib/commands/types'
import { detectShortcutPlatform } from '@/lib/shortcut-platform'
import type { FrameKey, FrameKeys } from './protocol'

const NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const

/** Those that close, open or split something. */
const CHANGING: readonly CommandId[] = ['close-tab', 'new-tab', 'reopen-tab', 'split-right']

const FORWARDED: readonly CommandId[] = [
  ...CHANGING,
  'show-commands',
  'quick-open',
  'open-settings',
  'toggle-sidebar',
  'prev-tab',
  'next-tab',
  'prev-tab-ctrl',
  'next-tab-ctrl',
  'go-last-tab',
  ...NUMBERS.slice(0, 8).map((n) => `go-tab-${n}` as CommandId),
  ...NUMBERS.map((n) => `tab-${n}` as CommandId),
]

/** The keys a command has here: a browser and an installed app differ in some. None that waits for a second key. */
function strokesOf(id: CommandId): KeyStroke[] {
  const meta = commandMeta(id)
  return meta ? keybindingsFor(meta).flatMap(({ sequence }) => (sequence.length === 1 ? [sequence[0]] : [])) : []
}

/** What a frame is told of them, so that the browser does nothing of its own with a key that is the dashboard's. */
export const frameKeys = (): FrameKeys => ({ strokes: FORWARDED.flatMap(strokesOf), platform: detectShortcutPlatform() })

/** Held with Control or Command, or F1: a plain key is typing, and would reach Delete Session. */
function forwardedCommand(key: FrameKey): CommandId | undefined {
  if (!key.ctrlKey && !key.metaKey && key.key !== 'F1') return undefined
  return FORWARDED.find((id) => strokesOf(id).some((stroke) => matchesKeyStroke(key as unknown as KeyboardEvent, stroke)))
}

/** The key a message asks to press, and whether it changes what is open; null for one a frame may not press. */
export function dashboardKey(message: Record<string, unknown>): { key: FrameKey; changes: boolean } | null {
  const key: FrameKey = {
    key: typeof message.key === 'string' ? message.key : '',
    code: typeof message.code === 'string' ? message.code : '',
    ctrlKey: message.ctrlKey === true,
    metaKey: message.metaKey === true,
    shiftKey: message.shiftKey === true,
    altKey: message.altKey === true,
  }
  const command = forwardedCommand(key)
  return command ? { key, changes: CHANGING.includes(command) } : null
}

/**
 * Presses a key on the dashboard: at the window, where its shortcuts are heard, and not in the page, where a note's editor would take
 * it for its own. Returns whether nothing used it.
 */
export const pressInDashboard = (key: KeyboardEventInit): boolean => window.dispatchEvent(new KeyboardEvent('keydown', key))
