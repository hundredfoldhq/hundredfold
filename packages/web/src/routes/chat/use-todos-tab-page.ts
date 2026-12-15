import { useCallback, type MutableRefObject } from 'react'
import { useNavigate } from 'react-router-dom'
import type { useSplitWorkingSet } from './layout/use-split-working-set'
import { useCalendarOpenIntent, useTodosOpenIntent } from './use-layout-tab-openers'

type SplitWorkingSet = ReturnType<typeof useSplitWorkingSet>

const TODOS_PATH = '/todos'
const CALENDAR_PATH = '/calendar'

/**
 * The page's ways into and out of the Todos tab. The board has an address of its own (plan D7), at every width:
 * going there opens or focuses its tab (use-route-tabs.ts), and the page keeps the chat it had. `showChat` is the
 * nav's Chat link while a tab that is no chat is in front: the phone's chat list (`showList`), or on the desktop a
 * chat of the layout, else the chat list's newest (false when there is none, leaving the link to do what it does).
 */
export function useTodosTabPage({ workingSet, selectedIdRef, handleSelect, newestChatId, mobile, showList, sessionListFailed = false }: {
  workingSet: SplitWorkingSet
  selectedIdRef: MutableRefObject<string | null>
  handleSelect: (id: string, opts?: { navigateMobile?: boolean; replace?: boolean }) => void
  /** The chat list's newest chat, for a layout that holds none. */
  newestChatId: () => string | null
  mobile: boolean
  /** The phone's chat list, put in front of the pane. */
  showList: () => void
  /** The session list failed with nothing to hydrate the layout from: the `?open=todos` link is dropped, not held. */
  sessionListFailed?: boolean
}) {
  const { split, state } = workingSet
  const navigate = useNavigate()
  const openTodosTab = useCallback((options?: { replace?: boolean }): boolean => {
    void navigate(TODOS_PATH, { replace: options?.replace })
    return true
  }, [navigate])
  // The `?open=todos` link is spent once the board is open: its address takes the link's place.
  const openTodosFromIntent = useCallback(() => openTodosTab({ replace: true }), [openTodosTab])
  useTodosOpenIntent(openTodosFromIntent, workingSet.hydrated, sessionListFailed)
  // `?open=calendar` (the calendar sidebar's View all) is taken the same way: the calendar's address opens its tab.
  const openCalendarFromIntent = useCallback((): boolean => {
    void navigate(CALENDAR_PATH, { replace: true })
    return true
  }, [navigate])
  useCalendarOpenIntent(openCalendarFromIntent, workingSet.hydrated, sessionListFailed)

  const showChat = useCallback((): boolean => {
    if (mobile) {
      showList()
      return true
    }
    const inLayout = state.focusedId ?? state.sessionIds.at(-1)
    // A layout with no chat has none to show: the list's newest opens beside the tab, as the bare route does on a fresh load.
    const chat = inLayout ?? newestChatId()
    if (!chat) return false
    if (inLayout) split.show(chat)
    if (chat !== selectedIdRef.current || !inLayout) handleSelect(chat, { navigateMobile: false })
    return true
  }, [handleSelect, mobile, newestChatId, selectedIdRef, showList, split, state.focusedId, state.sessionIds])

  return { openTodosTab, showChat }
}
