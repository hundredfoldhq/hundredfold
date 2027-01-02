import { useRegisterCommands, type CommandHandler, type CommandId } from "@/lib/commands"
import { canCloseTab, focusedGroupTabs, hasOtherUnpinnedTabs, hasUnpinnedTabs, tabBesidePinned } from "@/routes/chat/layout"
import { tabKindOf } from "@/components/shell/tabs/registry"
import type { useSplitWorkingSet } from "@/routes/chat/layout/use-split-working-set"
import { desktopTabCommands } from "@/routes/chat/desktop-tab-shortcuts"
import { useTabPaneCommands } from "@/routes/chat/use-tab-pane-commands"

type Workspace = ReturnType<typeof useSplitWorkingSet>

const NUMBERS = [1, 2, 3, 4, 5, 6, 7, 8, 9] as const

/** What a member's workspace may bring back: a note, or the Notes tab itself. */
const isOfNotes = (tabId: string): boolean => {
  const kind = tabKindOf(tabId)
  return kind === "note" || kind === "app"
}

/** The tab keys of the operator's workspace, over the tabs of the pane in front. */
export function useMemberNoteCommands(workingSet: Workspace, mobile: boolean) {
  const { split } = workingSet
  const front = focusedGroupTabs(split.layout)
  const show = (index: number) => {
    const tabId = front?.tabs[index]
    if (tabId) split.show(tabId)
  }
  const cycle = (direction: 1 | -1) => {
    if (!front) return
    show((front.tabs.indexOf(front.active) + direction + front.tabs.length) % front.tabs.length)
  }
  const close = () => {
    if (!front) return
    // A pinned tab does not close from the keyboard: the key moves on, and the next press closes that one.
    if (canCloseTab(split.layout, front.active)) return split.close(front.active)
    const beside = tabBesidePinned(front.tabs, front.active)
    if (beside) split.show(beside)
  }
  useTabPaneCommands({
    split, mobile, focusChat: () => {},
    closeAll: split.closeAll, canCloseAll: hasUnpinnedTabs(split.layout),
    closeOthers: split.closeOthers, canCloseOthers: hasOtherUnpinnedTabs(split.layout),
  })
  useRegisterCommands({
    "close-tab": { run: close },
    "prev-tab": { run: () => cycle(-1) },
    "next-tab": { run: () => cycle(1) },
    ...Object.fromEntries(NUMBERS.map((n): [CommandId, CommandHandler] => [`tab-${n}`, { run: () => show(n - 1) }])),
    ...desktopTabCommands({
      // Mod+N has no new chat to make here: New note is the list's button.
      newTab: () => {},
      reopenTab: () => { workingSet.reopenClosed(isOfNotes) },
      cycleTab: cycle,
      activateTab: show,
      tabCount: () => front?.tabs.length ?? 0,
    }),
  })
}
