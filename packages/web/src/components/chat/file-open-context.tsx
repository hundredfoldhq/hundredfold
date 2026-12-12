import { createContext, useCallback, useContext, type ReactNode } from 'react'
import { useNavigate } from 'react-router-dom'
import { sessionPath } from '@/components/chat/chat-route-helpers'
import type { SubagentTabRef } from '@/routes/chat/layout/subagent-tab'
import type { ImageTabRef } from '@/routes/chat/layout/image-tab'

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
 * Opens a picture the gateway holds (one a tool call returned, one attached to a message) as a tab beside the
 * chat it was shown in, on desktop. Provided by the chat page. Returns false when it could not (a phone, a
 * layout not yet loaded, no chat on screen), so the picture falls back to its own link, a new browser tab, or
 * the viewer over the chat; without a provider it always does.
 */
export type OpenImage = (image: ImageTabRef, sessionId: string | null) => boolean

export const ImageOpenContext = createContext<OpenImage | null>(null)

export function useOpenImage(): OpenImage | null {
  return useContext(ImageOpenContext)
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
 * Pins a Todo's sub-board as a tab of the chat layout (or shows and pins the one already open). Provided by the chat
 * page. Returns false when it could not (a phone has no tab to put it in), so the caller does without; without a
 * provider the board is not in the chat page at all, and the caller asks the chat route for it (lib/todos-tab-entry.ts).
 */
export type PinTodoBoardTab = (todoId: string) => boolean

export const TodoBoardTabContext = createContext<PinTodoBoardTab | null>(null)

export function usePinTodoBoardTab(): PinTodoBoardTab | null {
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

/** The chat page's openers for what a link inside the layout can name: a file, a picture, a Todo, a sub-agent, a chat, the Todos board. */
export function LayoutOpenProviders({ file, image = null, todo, subagent, session, todos, todoBoard = null, children }: {
  file: OpenFile
  image?: OpenImage | null
  todo: OpenTodo
  subagent: OpenSubagent
  session: OpenSession
  todos: OpenTodosTab
  todoBoard?: PinTodoBoardTab | null
  children: ReactNode
}) {
  return (
    <FileOpenContext.Provider value={file}>
      <ImageOpenContext.Provider value={image}>
      <TodoOpenContext.Provider value={todo}>
        <SubagentOpenContext.Provider value={subagent}>
          <TodosTabOpenContext.Provider value={todos}>
            <TodoBoardTabContext.Provider value={todoBoard}>
              <SessionOpenContext.Provider value={session}>{children}</SessionOpenContext.Provider>
            </TodoBoardTabContext.Provider>
          </TodosTabOpenContext.Provider>
        </SubagentOpenContext.Provider>
      </TodoOpenContext.Provider>
      </ImageOpenContext.Provider>
    </FileOpenContext.Provider>
  )
}
