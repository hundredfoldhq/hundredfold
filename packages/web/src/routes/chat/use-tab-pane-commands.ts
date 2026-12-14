import { useRegisterCommands } from '@/lib/commands'
import { focusedGroup, focusPaneByKey, groupsOf, measurePane, neighbourPaneKey, paneKeyOf, selectTab, splitRightLayout } from './layout'
import { viewportCap } from './layout/use-split-working-set'
import type { SplitLayoutControls } from './layout/use-split-working-set'
import type { SplitLayout } from './layout/split-layout'

export interface TabPaneCommandActions {
  split: SplitLayoutControls
  /** A phone has one pane at a time: nothing to split, nowhere to move focus. */
  mobile: boolean
  /** The page's close all, and whether there is a tab for it to close. */
  closeAll: () => void
  canCloseAll: boolean
  /** The page's close others (the route follows the tab left in front), and whether there is a tab for it to close. */
  closeOthers: () => void
  canCloseOthers: boolean
  /** Moves the route to a chat, as focusing its pane does. */
  focusChat: (sessionId: string) => void
}

/** The pane the keyboard follows focus into, once the layout has moved it there: its composer, ready to type in. */
function focusActivePane(): void {
  requestAnimationFrame(() => requestAnimationFrame(() => {
    document.querySelector<HTMLElement>('[data-chat-pane-active="true"] [data-chat-textarea]')?.focus()
  }))
}

/** What a split of the pane `key` has to fit, as the pane is drawn. Outside a measured grid nothing is known to fit, as the layout menu says of every option. */
function roomFor(layout: SplitLayout, key: string) {
  const pane = document.querySelector<HTMLElement>(`[data-testid="chat-grid"] [data-chat-grid-pane="${CSS.escape(key)}"]`)
  const drawn = measurePane(pane, layout)
  return { columns: drawn?.columns ?? 1, room: { box: drawn?.box ?? { width: 0, height: 0 }, gap: drawn?.gap ?? 0, cap: viewportCap() } }
}

/**
 * The tab and pane commands the chat page owns (lib/commands/catalog.ts says what each is and which keys run it):
 * close all and close others, split right, and focus the pane to the left or right. The palette hides a command
 * whose `enabled` is false, so a phone never offers the pane ones.
 */
export function useTabPaneCommands({ split, mobile, closeAll, canCloseAll, closeOthers, canCloseOthers, focusChat }: TabPaneCommandActions): void {
  const { layout } = split
  const panes = groupsOf(layout).length

  const splitRight = () => {
    const group = focusedGroup(layout)
    if (!group) return
    const { columns, room } = roomFor(layout, paneKeyOf(group, layout.focusHistory))
    const after = splitRightLayout(layout, group.id, columns, room)
    if (after === layout) return
    split.splitRight(group.id, columns, room)
    // The new pane takes focus, and the route follows it, as a layout menu snap does.
    const front = focusedGroup(after)?.activeTab
    if (front) selectTab(after, front, split.show, focusChat)
    focusActivePane()
  }

  const focusBeside = (direction: 1 | -1) => {
    const group = focusedGroup(layout)
    const key = group ? neighbourPaneKey(paneKeyOf(group, layout.focusHistory), direction) : null
    if (!key) return
    focusPaneByKey(split, key, focusChat)
    focusActivePane()
  }

  useRegisterCommands({
    'close-all-tabs': { run: closeAll, enabled: canCloseAll },
    'close-other-tabs': { run: closeOthers, enabled: canCloseOthers },
    'split-right': { run: splitRight, enabled: !mobile && panes > 0 },
    'focus-pane-left': { run: () => focusBeside(-1), enabled: !mobile && panes > 1 },
    'focus-pane-right': { run: () => focusBeside(1), enabled: !mobile && panes > 1 },
  })
}
