import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { parseSelectedSession } from '@/components/chat/chat-route-helpers'
import { PAGE_ROUTE_ELEMENTS } from '@/components/shell/page-routes'
import { tabForLocation } from '@/components/shell/tabs/registry'
import { InTab } from '@/components/shell/in-tab'
import { CONSOLES_VIEW, CHATS_VIEW, viewOf } from '@/components/phone-stack/stack'
import { APP_ROUTES } from '@/lib/app-routes'
import { newChatTabId, parseDocTabId, parseNewChatTabId, parseTodoTabId, todoBoardTabId } from '@/routes/chat/layout/tab-kind'
import { ChatScreen, type ChatScreenProps } from './chat-screen'
import { DocScreen, type DocScreenProps } from './doc-screen'
import { ListScreen } from './list-screen'

const namedIn = (state: unknown): string | null => {
  const named = (state as { screen?: unknown } | null)?.screen
  return typeof named === 'string' && named ? named : null
}

/** The chat or the composer a location shows, if it shows one. */
function chatAt(pathname: string, search: string, state: unknown): ChatScreenProps | null {
  const named = namedIn(state)
  if (named) {
    const composer = parseNewChatTabId(named)
    return composer ? { sessionId: null, employee: composer.employee, composerId: named } : null
  }
  if (pathname !== '/') return null
  const sessionId = parseSelectedSession(search)
  if (sessionId) return { sessionId, employee: null, composerId: null }
  const employee = new URLSearchParams(search).get('employee')?.trim()
  return employee ? { sessionId: null, employee, composerId: newChatTabId({ serial: 0, employee }) } : null
}

/** The document a location shows, if it shows one. */
function docAt(pathname: string, search: string, state: unknown): DocScreenProps | null {
  const named = namedIn(state)
  const tab = named ? { tabId: named, state: undefined } : tabForLocation({ pathname, search })
  if (!tab) return null
  const todoId = parseTodoTabId(tab.tabId)
  const tabId = todoId && new URLSearchParams(search).get('view') === 'board' ? todoBoardTabId(todoId) : tab.tabId
  const doc = parseDocTabId(tabId)
  return doc ? { doc, tabId, state: tab.state, search } : null
}

/** The addresses with no screen of their own: a redirect, a file, and whatever nobody claims. */
const REST = APP_ROUTES.filter((route) => route.id !== 'chat' && route.id !== 'more')

function OtherRoute() {
  return (
    <InTab>
      <Routes>
        {REST.map((route) => <Route key={route.id} path={route.path} element={PAGE_ROUTE_ELEMENTS[route.id]} />)}
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </InTab>
  )
}

/** What one screen of the stack shows, decided by its own location. */
export function ScreenContent() {
  const location = useLocation()
  const { pathname, search, state } = location
  // A composer and the chat it becomes are drawn here alike, so that adopting remounts nothing.
  const chat = chatAt(pathname, search, state)
  if (chat) return <ChatScreen {...chat} />
  const view = viewOf(location)
  if (view === CHATS_VIEW || view === CONSOLES_VIEW) return <ListScreen consoles={view === CONSOLES_VIEW} />
  const doc = docAt(pathname, search, state)
  return doc ? <DocScreen {...doc} /> : <OtherRoute />
}
