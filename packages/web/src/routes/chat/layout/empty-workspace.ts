import { parseSelectedSession } from '@/components/chat/chat-route-helpers'
import { isTabLayoutWidth } from '@/lib/tab-layout-width'
import { groupsOf, type SplitLayout } from './split-layout'
import { parseNewChatTabId } from './tab-kind'

/**
 * The empty workspace: what a wide window shows once its last tab is closed. An emptied layout is the
 * same layout as a first visit (no pane at all), and a first visit opens the newest chat, so the empty
 * workspace is its own stored mark: set when the operator closes the last tab, cleared as soon as any
 * pane exists again. The mark is read before the layout hydrates, as `loadsChatless` is, so a reload
 * on the empty workspace stays there instead of opening the newest chat.
 */
export const EMPTY_WORKSPACE_STORAGE_KEY = 'hundredfold-workspace-empty'

type MarkStorage = Pick<Storage, 'getItem'>

/** Whether the stored mark says the workspace was left empty. Unreadable storage is an absent mark. */
export function readEmptyWorkspace(storage: MarkStorage | null): boolean {
  if (!storage) return false
  try {
    return storage.getItem(EMPTY_WORKSPACE_STORAGE_KEY) === '1'
  } catch {
    return false
  }
}

/** Sets or clears the mark. A refused write (private mode, a full quota) leaves the page as it is: the empty
 * workspace then lasts the session, and a reload opens the newest chat as it did before. */
export function writeEmptyWorkspace(storage: Pick<Storage, 'setItem' | 'removeItem'> | null, empty: boolean): void {
  if (!storage) return
  try {
    if (empty) storage.setItem(EMPTY_WORKSPACE_STORAGE_KEY, '1')
    else storage.removeItem(EMPTY_WORKSPACE_STORAGE_KEY)
  } catch {
    // Not stored: see above.
  }
}

/** Whether the layout holds no pane at all. */
export function isEmptyLayout(layout: SplitLayout): boolean {
  return layout.root === null
}

/**
 * Whether the page loads on the empty workspace, which nothing in the URL contradicts: a wide window (a phone's
 * chat list is its own empty state) whose address names no chat. The newest chat the bare route would open stays
 * closed.
 */
export function loadsEmptyWorkspace(search: string, storage: MarkStorage | null, width: number): boolean {
  return isTabLayoutWidth(width) && parseSelectedSession(search) === null && readEmptyWorkspace(storage)
}

/**
 * The tab of a layout that is one new chat's composer and nothing else: the one pane with no title bar and no page
 * header to close from, so it gets a close of its own. Null for any other layout, one more tab or pane included.
 */
export function loneComposerTabId(layout: SplitLayout): string | null {
  const groups = groupsOf(layout)
  if (groups.length !== 1 || groups[0].tabs.length !== 1) return null
  const [tabId] = groups[0].tabs
  return parseNewChatTabId(tabId) !== null ? tabId : null
}
