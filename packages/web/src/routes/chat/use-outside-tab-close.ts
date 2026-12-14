import { useCallback, useRef, type MutableRefObject } from 'react'
import { CONSOLES_LIST_STATE } from '@/components/consoles/use-phone-consoles'
import { closeUserTab } from './layout/pinned-tabs'
import type { SplitLayoutControls } from './layout/use-split-working-set'

/** How the page's leaveRoute moves the address: the history state it carries, and whether it replaces the entry. */
export interface LeaveRouteTo {
  state?: unknown
  replace?: boolean
}

export interface OutsideTabCloseArgs {
  mobile: boolean
  workingSet: { split: Pick<SplitLayoutControls, 'layout' | 'close'>; releaseCommitted: (sessionId: string) => void }
  /** The page's chat. */
  selectedIdRef: MutableRefObject<string | null>
  /** The phone's tab in front. */
  frontId: string | null
  /** A desktop strip's own close, which moves the route to the tab that takes the closed one's place. */
  closeDesktopTab: (tabId: string) => void
  /** Empties the page: no chat, the composer behind the list, the address at `/`. */
  leaveRoute: (to?: LeaveRouteTo) => void
}

/** The page lets go of its own chat before the tab goes, so the address left on it does not open it again. */
function leaveAfterClose(args: OutsideTabCloseArgs, tabId: string, to?: LeaveRouteTo): void {
  if (tabId === args.selectedIdRef.current) args.workingSet.releaseCommitted(tabId)
  args.workingSet.split.close(tabId)
  args.leaveRoute(to)
}

/**
 * Closing a tab from outside the panes: the consoles list's menu, which can name any tab, the one the page shows or
 * not, alone or not.
 *
 * - On the desktop, a tab with others left takes a strip's own close. The last tab has nothing to take its place,
 *   which a strip never meets (it has two tabs or more), so the page empties as when every tab is closed.
 * - On the phone the list is in front. Closing what the page shows (the tab in front, or the page's chat) empties
 *   the page behind the list and keeps the consoles list in front, replacing the address so Back does not reopen
 *   it. Closing any other tab only takes it out of the layout: nothing on screen or in the address names it.
 */
export function closeTabFromOutside(args: OutsideTabCloseArgs, tabId: string): void {
  const { layout } = args.workingSet.split
  const next = closeUserTab(layout, tabId)
  if (next === layout) return
  if (args.mobile) {
    const shown = tabId === args.frontId || tabId === args.selectedIdRef.current
    if (shown) leaveAfterClose(args, tabId, { state: CONSOLES_LIST_STATE, replace: true })
    else args.workingSet.split.close(tabId)
    return
  }
  if (next.root) args.closeDesktopTab(tabId)
  else leaveAfterClose(args, tabId)
}

/** {@link closeTabFromOutside} with the page's latest state, as a stable callback. */
export function useOutsideTabClose(args: OutsideTabCloseArgs): (tabId: string) => void {
  const latest = useRef(args)
  latest.current = args
  return useCallback((tabId: string) => closeTabFromOutside(latest.current, tabId), [])
}
