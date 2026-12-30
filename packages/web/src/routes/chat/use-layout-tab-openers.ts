import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { hasCalendarOpenIntent, hasTodoBoardOpenParam, hasTodosOpenIntent, hasViewOpenParam, todoBoardOpenIntent, viewOpenIntent, withoutOpenIntent, withoutViewIntent } from '@/lib/todos-tab-entry'
import { hasAppPageBehind, VIEW_NO_TAB_STATE, viewHref, type GatewayFileRef } from '@/lib/gateway-file'
import type { Message } from '@/lib/conversations'
import { resolveDeepLink } from '@/components/chat/chat-route-helpers'
import type { BoardTabHost, OpenSubagent, OpenTodo, OpenViewTab, OpenTodoBoardTab } from '@/components/chat/file-open-context'
import { isPhoneOrTablet } from '@/lib/app-shell'
import { mdMinWidth } from '@/lib/tab-layout-width'
import type { useSplitWorkingSet } from './layout/use-split-working-set'
import { groupOfSession } from './layout/split-layout'
import { handOnBoardView } from './layout/board-view'
import { writeBoardTabSearch } from '@/routes/todos/board/board-tab-state'
import { holdsAfterClose, isPinned } from './layout/pinned-tabs'

type SplitWorkingSet = ReturnType<typeof useSplitWorkingSet>

/**
 * New chat as a tab of the layout, opened in the focused pane: a composer that can be dragged, split
 * and resized like any other tab, and on a phone the tab in front. False (so the caller keeps the
 * route's own composer) when the layout holds nothing to open it beside.
 */
export function useNewChatTabOpener(openNewChat: SplitWorkingSet['openNewChat']) {
  return useCallback((employee: string | null, fromEmpty = false) => {
    if (!openNewChat(employee, fromEmpty)) return false
    // Not on a phone with no agent named yet: the on-screen keyboard would cover the picker the new chat opens on.
    // The device as well as the width: a narrow desktop window has no such keyboard, and there an unfocused composer
    // leaves what is typed to the global shortcuts. Not the pointer: Android calls a stylus screen's "fine".
    if (employee === null && window.innerWidth < mdMinWidth() && isPhoneOrTablet()) return true
    // Ready to type, as the route composer is: the new chat's pane is the active one once it lands.
    requestAnimationFrame(() => requestAnimationFrame(() => {
      document.querySelector<HTMLElement>('[data-chat-pane-active="true"] [data-chat-textarea]')?.focus()
    }))
    return true
  }, [openNewChat])
}

/**
 * A Todo mention opened as a tab beside the chat that mentions it (on a phone, the tab in front). False with no chat
 * on screen to open it beside, which hands the click back to the mention's link to the Todo's page.
 */
export function useTodoTabOpener(openTodo: SplitWorkingSet['openTodo']): OpenTodo {
  return useCallback((todoId, sessionId) => openTodo(sessionId, todoId), [openTodo])
}

/**
 * A gateway file opened as a tab beside the chat that showed it (on a phone, the viewer's pushed view). False with no
 * chat on screen to open it beside, which has `useOpenGatewayFile` push the viewer's full-screen route instead.
 */
export function useViewTabOpener(openView: SplitWorkingSet['openView']): OpenViewTab {
  return useCallback((file, sessionId) => openView(sessionId, file), [openView])
}

/**
 * A sub-agent's conversation opened as a tab beside the chat that launched it (on a phone, the tab in front), or in a
 * pane of its own. Always true: the layout's opener holds one asked for before the stored layout has loaded and opens it
 * once it has (layout/use-subagent-tab-opener.ts), so a sub-agent never opens anywhere but a tab.
 */
export function useSubagentTabOpener(openSubagent: SplitWorkingSet['openSubagent']): OpenSubagent {
  return useCallback((subagent) => openSubagent(subagent.sessionId, subagent), [openSubagent])
}

/**
 * What a new chat tab's pane reports: its first send created a session, so the tab becomes that
 * chat's, in its slot, and the route moves to it as it does for the route's own composer, as a new
 * history entry; or it was closed. Opening the tab adds no entry, as opening a file tab adds none.
 */
export function useNewChatTabHandlers(
  workingSet: SplitWorkingSet,
  onSessionCreated: (sessionId: string, pending: Message | undefined, history: 'push') => void,
  /** The closed tab was the last of the last pane. */
  onEmptied?: () => void,
) {
  const { remove, split } = workingSet
  return useMemo(() => ({
    onSessionCreated: (tabId: string, sessionId: string, pending?: Message) => {
      remove(tabId, sessionId)
      // Opening the tab left the route (and history) on the chat it opened over: the new chat is a new entry.
      onSessionCreated(sessionId, pending, 'push')
    },
    onClose: (tabId: string) => {
      const emptied = holdsAfterClose(split.layout, tabId) === false && !isPinned(split.layout, tabId)
      split.close(tabId)
      if (emptied) onEmptied?.()
    },
  }), [onEmptied, onSessionCreated, remove, split])
}

/** The query of the chat route, whose `open` and `employee` parameters are links to it; any other page's query
 *  is that page's own (a page tab's filters), and names nothing here. */
function chatRouteSearch(location: { pathname: string; search: string }): string {
  return location.pathname === '/' ? location.search : ''
}

/**
 * The ?employee=<name> deep link: an INTENT (compose to that employee), not a location, so it is
 * consumed once and does not re-fire or stick. ?session= is never consumed: it IS the selection, and
 * resolveDeepLink's session-first precedence keeps a stray employee param inert beside it. While the
 * stored layout loads and a bare `/` settles on its chat (`waitForLayout`, desktop) the intent is held,
 * not dropped: the new chat may open as a tab of that layout, over that chat, and the route moving to
 * the chat takes the param with it.
 */
export function useEmployeeDeepLink(contactEmployee: (name: string) => void, waitForLayout: boolean) {
  const [searchParams, setSearchParams] = useSearchParams()
  const onChatRoute = useLocation().pathname === '/'
  const [linked, setLinked] = useState<string | null>(null)
  useEffect(() => {
    // Another page's query is that page's own (a tab's filters), never a link to the chat route.
    if (!onChatRoute) return
    const link = resolveDeepLink(searchParams)
    if (link?.kind !== 'employee') return
    setLinked(link.name)
    const next = new URLSearchParams(searchParams)
    next.delete('employee')
    setSearchParams(next, { replace: true })
  }, [onChatRoute, searchParams, setSearchParams])
  useEffect(() => {
    if (!linked || waitForLayout) return
    setLinked(null)
    contactEmployee(linked)
  }, [contactEmployee, linked, waitForLayout])
}

/**
 * The `?open=todos` and `?open=calendar` links (lib/todos-tab-entry.ts): an intent to open that tab, consumed once.
 * `open` runs when the layout can take the tab (`ready`), and the parameter is dropped in place, so a reload or
 * the browser's back never replays it. The address keeps whatever else it carried. `open` says whether
 * it moved the route itself (to the chat the tab opened beside), which leaves the address as it set it.
 * When the session list the layout hydrates from failed (`failed`, see sessionListFailed) the layout can never be
 * ready: the link opens nothing and is dropped from the address all the same, rather than staying there.
 */
export function useTabOpenIntent(asked: (search: string) => boolean, open: () => boolean, ready: boolean, failed = false) {
  const location = useLocation()
  const navigate = useNavigate()
  const consumed = useRef(false)
  const intent = asked(chatRouteSearch(location))
  useEffect(() => {
    if (!intent) consumed.current = false
    if (!intent || consumed.current) return
    if (!ready && !failed) return
    consumed.current = true
    if (ready && open()) return
    void navigate({ pathname: location.pathname, search: withoutOpenIntent(location.search), hash: location.hash }, { replace: true, state: location.state })
  }, [failed, intent, location.hash, location.pathname, location.search, location.state, navigate, open, ready])
}

export function useTodosOpenIntent(open: () => boolean, ready: boolean, failed = false) {
  useTabOpenIntent(hasTodosOpenIntent, open, ready, failed)
}

export function useCalendarOpenIntent(open: () => boolean, ready: boolean, failed = false) {
  useTabOpenIntent(hasCalendarOpenIntent, open, ready, failed)
}

/**
 * The `?open=view&src=&name=` link (lib/todos-tab-entry.ts): an intent to open a gateway file as a tab beside a chat,
 * consumed once. The file is held from the first render that sees the link, so the route's own redirect (a bare `/`
 * settling on its chat, which drops everything it does not carry) cannot lose it, until the layout can take the tab
 * (`ready`) and `open` says whether it did; what of the link is left in the address then goes, in place (a replace),
 * so a reload or the browser's back never replays it. A file the layout cannot take
 * (a phone, no chat on screen, a session list that failed: `failed`) lands on the full-screen viewer in place of the
 * address, so it is never silently dropped. A link naming no file the viewer accepts opens nothing and is dropped.
 */
export function useViewOpenIntent(open: (file: GatewayFileRef) => boolean, ready: boolean, failed = false) {
  const location = useLocation()
  const navigate = useNavigate()
  const [held, setHeld] = useState<{ file: GatewayFileRef | null } | null>(null)
  const taken = useRef<string | null>(null)
  const key = hasViewOpenParam(chatRouteSearch(location)) ? location.search : null
  useEffect(() => {
    if (key === null || taken.current === key) {
      if (key === null) taken.current = null
      return
    }
    taken.current = key
    setHeld({ file: viewOpenIntent(key) })
  }, [key])
  useEffect(() => {
    if (!held || (!ready && !failed)) return
    setHeld(null)
    const opened = held.file !== null && ready && open(held.file)
    // Back is one step only when a page of the app is behind this entry; a link opened in a fresh tab has none.
    if (held.file && !opened) void navigate(viewHref(held.file), { replace: true, state: hasAppPageBehind() ? VIEW_NO_TAB_STATE : { noTab: true } })
    // Whatever of the link the route's own redirect has not already dropped goes now, in place.
    else if (key !== null) void navigate({ pathname: location.pathname, search: withoutViewIntent(key), hash: location.hash }, { replace: true, state: location.state })
  }, [failed, held, key, location.hash, location.pathname, location.state, navigate, open, ready])
}

/**
 * The session list failed with nothing to hydrate the layout from. A failed background refetch keeps the
 * list it already had (and the layout still hydrates from it), so an errored query that holds data is not a failure here.
 */
export function sessionListFailed(query: { isError: boolean; data?: unknown }): boolean {
  return query.isError && !query.data
}

/**
 * The `?open=todo-board:<id>` link (lib/todos-tab-entry.ts): an intent to open that Todo's sub-board as a tab, consumed
 * the same way, at every width: `open` says whether it moved the route itself (to the chat the tab opened beside), which
 * leaves the address as it set it. A link naming no valid Todo opens nothing and is dropped from the address all the same, and so is one the layout can
 * never take because the session list it hydrates from failed (`failed`): nothing is left to wait for, and the link must
 * not stay in the address.
 */
export function useTodoBoardOpenIntent({ open, ready, failed = false }: { open: (todoId: string) => boolean; ready: boolean; failed?: boolean }) {
  const location = useLocation()
  const navigate = useNavigate()
  const consumed = useRef<string | null>(null)
  const todoId = todoBoardOpenIntent(chatRouteSearch(location))
  const stray = todoId === null && hasTodoBoardOpenParam(chatRouteSearch(location))
  useEffect(() => {
    if (stray) {
      void navigate({ pathname: location.pathname, search: withoutOpenIntent(location.search), hash: location.hash }, { replace: true, state: location.state })
      return
    }
    if (!todoId) consumed.current = null
    if (!todoId || consumed.current === todoId) return
    if (!ready && !failed) return
    consumed.current = todoId
    if (ready && open(todoId)) return
    void navigate({ pathname: location.pathname, search: withoutOpenIntent(location.search), hash: location.hash }, { replace: true, state: location.state })
  }, [location.hash, location.pathname, location.search, location.state, failed, navigate, open, ready, stray, todoId])
}

/**
 * A Todo's sub-board opened as a tab, unpinned so it joins its Todo's run (plan D14): the page's opener for "View as
 * board", and the `?open=` link that asks for the same. A phone opens it as every width does: it is a tab of its strip.
 */
export function usePageTodoBoardTabOpener(openTodoBoard: (todoId: string) => boolean, { hydrated, failed = false }: { hydrated: boolean; failed?: boolean }): OpenTodoBoardTab {
  useTodoBoardOpenIntent({ open: openTodoBoard, ready: hydrated, failed })
  return useCallback((todoId) => {
    openTodoBoard(todoId)
    return true
  }, [openTodoBoard])
}

/**
 * A board's own tab (routes/todos/board/board-tab-location.tsx): opened, or shown where it is open, and swapped for
 * another when it changes board. A tab that is new takes the filters it is opened with; one already open keeps its own.
 * `follow` moves the route to the chat of the pane that takes an opened tab, as for a sub-board's.
 */
export function useBoardTabs(workingSet: ReturnType<typeof useSplitWorkingSet>, follow: (tabId: string) => void): BoardTabHost {
  const { split, openBoardTab, replaceBoardTab } = workingSet
  return useMemo(() => {
    const isOpen = (tabId: string) => groupOfSession(split.layout, tabId) !== null
    return {
      open: (tabId, search) => {
        if (!isOpen(tabId)) writeBoardTabSearch(tabId, search)
        follow(tabId)
        openBoardTab(tabId)
      },
      replace: (fromId, toId, search) => {
        // A tab that becomes `toId` hands it its view; one already open is brought forward as it was.
        if (!isOpen(toId)) {
          writeBoardTabSearch(toId, search)
          handOnBoardView(fromId, toId)
        }
        replaceBoardTab(fromId, toId)
      },
    }
  }, [split.layout, openBoardTab, replaceBoardTab, follow])
}
