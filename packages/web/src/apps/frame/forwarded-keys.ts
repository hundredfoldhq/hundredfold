/**
 * The keys a frame may press on the dashboard. An app that has been clicked can give itself the focus and send any key
 * it likes, so the list is of what a key may do: open and move about. Not Close Window, Reload, Close All Tabs or
 * anything that deletes, and not the chord prefix that leads to some of those.
 */
import { commandMeta, keybindingsFor } from '@/lib/commands/catalog'
import { matchesKeyStroke } from '@/lib/commands/keys'
import type { CommandId } from '@/lib/commands/types'
import type { FrameKey } from './protocol'

const NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const

const FORWARDED: readonly CommandId[] = [
  'show-commands',
  'quick-open',
  'open-settings',
  'toggle-sidebar',
  'split-right',
  'close-tab',
  'new-tab',
  'reopen-tab',
  'prev-tab',
  'next-tab',
  'prev-tab-ctrl',
  'next-tab-ctrl',
  'go-last-tab',
  ...NUMBERS.slice(0, 8).map((n) => `go-tab-${n}` as CommandId),
  ...NUMBERS.map((n) => `tab-${n}` as CommandId),
]

/** Held with Control or Command, or F1: a plain key is typing, and would reach Delete Session. */
function runsAForwardedCommand(key: FrameKey): boolean {
  if (!key.ctrlKey && !key.metaKey && key.key !== 'F1') return false
  return FORWARDED.some((id) => {
    const meta = commandMeta(id)
    return !!meta && keybindingsFor(meta, 'desktop').some(({ sequence }) => sequence.length === 1 && matchesKeyStroke(key as unknown as KeyboardEvent, sequence[0]))
  })
}

export function dashboardKey(message: Record<string, unknown>): FrameKey | null {
  const key: FrameKey = {
    key: typeof message.key === 'string' ? message.key : '',
    code: typeof message.code === 'string' ? message.code : '',
    ctrlKey: message.ctrlKey === true,
    metaKey: message.metaKey === true,
    shiftKey: message.shiftKey === true,
    altKey: message.altKey === true,
  }
  return runsAForwardedCommand(key) ? key : null
}
