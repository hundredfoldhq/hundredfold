import type { CommandHandler, CommandId } from '@/lib/commands'

/** What the chat page can do to its tabs, which the desktop app's browser-style keys drive. */
export interface DesktopTabActions {
  /** Mod+N: a new chat in a new tab. */
  newTab: () => void
  /** Mod+Shift+T: the last closed tab, back. */
  reopenTab: () => void
  /** Ctrl+Tab (1) and Ctrl+Shift+Tab (-1). */
  cycleTab: (direction: 1 | -1) => void
  /** Mod+1..8: the tab at an index. A number past the last tab does nothing, as in a browser. */
  activateTab: (index: number) => void
  /** How many tabs the strip in front holds, which Mod+9 counts back from. */
  tabCount: () => number
}

const GO_TAB_NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8] as const

/**
 * The desktop shortcuts' behaviour, as handlers for `useRegisterCommands`. Mod+9 is the last tab whatever
 * their number, the browser rule, so a fifteenth tab is one key away.
 */
export function desktopTabCommands(actions: DesktopTabActions): Partial<Record<CommandId, CommandHandler>> {
  const goTo = (n: (typeof GO_TAB_NUMBERS)[number]): [CommandId, CommandHandler] => [`go-tab-${n}`, { run: () => actions.activateTab(n - 1) }]
  return {
    'new-tab': { run: actions.newTab },
    'reopen-tab': { run: actions.reopenTab },
    'next-tab-ctrl': { run: () => actions.cycleTab(1) },
    'prev-tab-ctrl': { run: () => actions.cycleTab(-1) },
    'go-last-tab': { run: () => { const count = actions.tabCount(); if (count > 0) actions.activateTab(count - 1) } },
    ...Object.fromEntries(GO_TAB_NUMBERS.map(goTo)),
  }
}
