import { paneTabKind } from './tab-kind'

/**
 * The tabs the operator closed, newest last, for "reopen closed tab" (the desktop app's Mod+Shift+T).
 *
 * It is a plain list of tab ids, which already name what each tab shows: a chat's session id, a file's path,
 * a Todo. It lives for the page's life, not the disk's: a closed tab is a thing to take back in the next
 * minute, and nothing in it is worth restoring after a restart.
 */
export const CLOSED_TAB_LIMIT = 20

/** Whether a closed tab is worth remembering: a blank new chat is not (its draft goes with it, so there is nothing to bring back). */
export function isReopenable(tabId: string): boolean {
  const kind = paneTabKind(tabId)
  return kind !== 'new-chat' && kind !== 'unknown'
}

/** The history with `tabId` as its newest entry: closed again, a tab moves up rather than appearing twice. */
export function rememberClosed(history: readonly string[], tabId: string): string[] {
  if (!isReopenable(tabId)) return [...history]
  return [...history.filter((id) => id !== tabId), tabId].slice(-CLOSED_TAB_LIMIT)
}

export interface ReopenPlan {
  /** The tab to bring back, or null when nothing in the history can come back. */
  tabId: string | null
  /** The history with it (and every entry passed over to reach it) taken off. */
  rest: string[]
}

/**
 * The newest closed tab that can still come back. An entry that is already open (reopened another way
 * since) or no longer exists (a chat deleted since) is dropped on the way, as a browser skips a page it
 * cannot restore.
 */
export function planReopen(history: readonly string[], canReopen: (tabId: string) => boolean): ReopenPlan {
  for (let at = history.length - 1; at >= 0; at -= 1) {
    if (canReopen(history[at])) return { tabId: history[at], rest: history.slice(0, at) }
  }
  return { tabId: null, rest: [] }
}

let history: string[] = []

/** The page-wide history. A module's list, not a component's state: leaving the chat page for Settings and coming back keeps it. */
export const closedTabs = {
  remember(tabId: string): void {
    history = rememberClosed(history, tabId)
  },
  /** Takes the newest tab that can come back off the history. */
  take(canReopen: (tabId: string) => boolean): string | null {
    const plan = planReopen(history, canReopen)
    history = plan.rest
    return plan.tabId
  },
  /** A tab that can never come back (its chat was deleted). */
  forget(tabId: string): void {
    history = history.filter((id) => id !== tabId)
  },
  snapshot(): readonly string[] {
    return history
  },
  clear(): void {
    history = []
  },
}
