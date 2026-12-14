import type { ShortcutBinding, ShortcutId } from '@/lib/shortcut-catalog'

/** What the chat page can do to its tabs, which the desktop app's browser-style keys drive. */
export interface DesktopTabActions {
  /** Mod+T: a new chat in a new tab. */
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

const GO_TAB_IDS = [1, 2, 3, 4, 5, 6, 7, 8] as const

/**
 * The desktop shortcuts' behaviour, as bindings for `buildShortcuts`. Mod+9 is the last tab whatever
 * their number, the browser rule, so a fifteenth tab is one key away.
 */
export function desktopTabBindings(actions: DesktopTabActions): Record<
  'new-tab' | 'reopen-tab' | 'next-tab-ctrl' | 'prev-tab-ctrl' | 'go-last-tab' | `go-tab-${(typeof GO_TAB_IDS)[number]}`,
  ShortcutBinding
> {
  const goTo = (n: (typeof GO_TAB_IDS)[number]): [ShortcutId, ShortcutBinding] => [`go-tab-${n}`, { action: () => actions.activateTab(n - 1) }]
  return {
    'new-tab': { action: actions.newTab },
    'reopen-tab': { action: actions.reopenTab },
    'next-tab-ctrl': { action: () => actions.cycleTab(1) },
    'prev-tab-ctrl': { action: () => actions.cycleTab(-1) },
    'go-last-tab': { action: () => { const count = actions.tabCount(); if (count > 0) actions.activateTab(count - 1) } },
    ...Object.fromEntries(GO_TAB_IDS.map(goTo)),
  } as ReturnType<typeof desktopTabBindings>
}
