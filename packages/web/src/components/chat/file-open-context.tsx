import { createContext, useCallback, useContext, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { sessionPath } from '@/components/chat/chat-route-helpers'
import { useFileLinkSession } from '@/components/chat/file-link-session-context'
import { useOptionalNavigate } from '@/hooks/use-optional-navigate'
import { isInstalledApp, wantsBrowserTab } from '@/lib/app-shell'
import { VIEW_ENTRY_STATE, viewHref, type GatewayFileRef } from '@/lib/gateway-file'
import type { SubagentTabRef } from '@/routes/chat/layout/subagent-tab'

/**
 * Opens a chat file link inside the app: as a tab beside the chat on desktop, as the file view
 * on a phone. Provided by the chat page. Returns false when it could not, so the link falls back
 * to its own href (a new browser tab); without a provider every link does.
 */
export type OpenFile = (path: string, sessionId: string | null) => boolean

export const FileOpenContext = createContext<OpenFile | null>(null)

export function useOpenFile(): OpenFile | null {
  return useContext(FileOpenContext)
}

/**
 * Opens a Todo mention inside the chat layout: as a tab beside the chat it was clicked in, on desktop.
 * Provided by the chat page. Returns false when it could not (a phone, a layout not yet loaded, no
 * chat on screen), so the mention falls back to its own href, the Todo's page; without a provider every one does.
 */
export type OpenTodo = (todoId: string, sessionId: string | null) => boolean

export const TodoOpenContext = createContext<OpenTodo | null>(null)

export function useOpenTodo(): OpenTodo | null {
  return useContext(TodoOpenContext)
}

/**
 * Opens a background sub-agent's conversation as a tab beside the chat that launched it, on desktop.
 * Provided by the chat page. Returns false when it could not (a phone, a layout not yet loaded, no chat
 * on screen), so the caller shows it in a sheet over the chat instead; without a provider it always does.
 */
export type OpenSubagent = (subagent: SubagentTabRef) => boolean

export const SubagentOpenContext = createContext<OpenSubagent | null>(null)

export function useOpenSubagentTab(): OpenSubagent | null {
  return useContext(SubagentOpenContext)
}

/**
 * Opens a file the gateway holds (a picture a tool call returned, a Todo or chat attachment, a published file) as a
 * tab beside the chat it was shown in, on desktop. Provided by the chat page. Returns false when it could not (a
 * phone, a layout not yet loaded, no chat on screen); `useOpenGatewayFile` then pushes the viewer's route instead.
 */
export type OpenViewTab = (file: GatewayFileRef, sessionId: string | null) => boolean

export const ViewTabOpenContext = createContext<OpenViewTab | null>(null)

/** What a click offers the opener: enough to tell a plain tap from a request for a browser tab, and to stop the link. */
export interface OpenGesture {
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  altKey: boolean
  button: number
  preventDefault: () => void
}

/**
 * Opens a gateway file inside the app. True when it did (and, given the click, stopped the link): as a tab beside the
 * chat on desktop inside the chat layout, else as the full-screen viewer route, a history entry with a way back. False
 * only so the link's own href does what it says: a modified or middle click on a desktop browser (not an installed
 * app, which has no browser tab to give), or a place with no router to push a route into.
 */
export type OpenGatewayFile = (file: GatewayFileRef, event?: OpenGesture) => boolean

export function useOpenGatewayFile(): OpenGatewayFile {
  const openInLayout = useContext(ViewTabOpenContext)
  const sessionId = useFileLinkSession()
  const navigate = useOptionalNavigate()
  return useCallback((file, event) => {
    if (event && wantsBrowserTab(event) && !isInstalledApp()) return false
    if (openInLayout?.(file, sessionId)) {
      event?.preventDefault()
      return true
    }
    if (!navigate) return false
    event?.preventDefault()
    navigate(viewHref(file), { state: VIEW_ENTRY_STATE })
    return true
  }, [navigate, openInLayout, sessionId])
}

/**
 * Opens the Todos board's tab inside the chat layout, or shows it where it is open. Provided by the chat
 * page; without a provider a link to the board is its own route, which opens the tab through the page.
 */
export type OpenTodosTab = () => void

export const TodosTabOpenContext = createContext<OpenTodosTab | null>(null)

export function useOpenTodosTab(): OpenTodosTab | null {
  return useContext(TodosTabOpenContext)
}

/**
 * Opens a Todo's sub-board as a tab of the chat layout, unpinned so it joins its Todo's run (or shows the one already
 * open). Provided by the chat page. Returns false when it could not (a phone has no tab to put it in), so the caller does without; without a
 * provider the board is not in the chat page at all, and the caller asks the chat route for it (lib/todos-tab-entry.ts).
 */
export type OpenTodoBoardTab = (todoId: string) => boolean

export const TodoBoardTabContext = createContext<OpenTodoBoardTab | null>(null)

export function useOpenTodoBoardTab(): OpenTodoBoardTab | null {
  return useContext(TodoBoardTabContext)
}

/**
 * Opens a chat from a link anywhere inside the chat layout (a Todo shown as a tab, its session
 * links): the chat's tab is shown and its pane focused if it is already open, else it opens as it
 * does from the list. Provided by the chat page.
 */
export type OpenSession = (sessionId: string) => void

export const SessionOpenContext = createContext<OpenSession | null>(null)

/**
 * The one way a session link opens a chat. Inside the chat layout it shows the chat's existing tab
 * rather than navigating to the URL it already holds, which changes nothing while the chat is the
 * route's but sits behind another tab; outside it, it is the chat's route.
 */
export function useOpenSession(): OpenSession {
  const open = useContext(SessionOpenContext)
  const navigate = useNavigate()
  return useCallback((sessionId) => {
    if (open) open(sessionId)
    else void navigate(sessionPath(sessionId))
  }, [open, navigate])
}

/**
 * Opens a board in a tab of its own, or swaps one such tab for another; `search` is the filters the tab that is opened
 * keeps (a tab already open keeps its own). Provided by the chat page; without it no board offers a tab.
 */
export interface BoardTabHost {
  open: (tabId: string, search: string) => void
  replace: (fromId: string, toId: string, search: string) => void
}

export const BoardTabHostContext = createContext<BoardTabHost | null>(null)

export function useBoardTabHost(): BoardTabHost | null {
  return useContext(BoardTabHostContext)
}

/** The chat page's openers for what a link inside the layout can name: a file, a gateway file, a Todo, a sub-agent, a chat, the Todos board. */
export function LayoutOpenProviders({ file, view = null, todo, subagent, session, todos, todoBoard = null, boards = null, children }: {
  file: OpenFile
  view?: OpenViewTab | null
  todo: OpenTodo
  subagent: OpenSubagent
  session: OpenSession
  todos: OpenTodosTab
  todoBoard?: OpenTodoBoardTab | null
  boards?: BoardTabHost | null
  children: ReactNode
}) {
  return (
    <FileOpenContext.Provider value={file}>
      <ViewTabOpenContext.Provider value={view}>
      <TodoOpenContext.Provider value={todo}>
        <SubagentOpenContext.Provider value={subagent}>
          <TodosTabOpenContext.Provider value={todos}>
            <TodoBoardTabContext.Provider value={todoBoard}>
              <BoardTabHostContext.Provider value={boards}>
                <SessionOpenContext.Provider value={session}>{children}</SessionOpenContext.Provider>
              </BoardTabHostContext.Provider>
            </TodoBoardTabContext.Provider>
          </TodosTabOpenContext.Provider>
        </SubagentOpenContext.Provider>
      </TodoOpenContext.Provider>
      </ViewTabOpenContext.Provider>
    </FileOpenContext.Provider>
  )
}
