import { useMemo, type ReactNode } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { sessionPath } from '@/components/chat/chat-route-helpers'
import { LayoutOpenProviders, type BoardTabHost } from '@/components/chat/file-open-context'
import { todoPath } from '@/lib/todo-id'
import { handOnBoardView } from '@/routes/chat/layout/board-view'
import { fileTabId } from '@/routes/chat/layout/file-tab'
import { subagentTabId } from '@/routes/chat/layout/subagent-tab'
import { writeBoardTabSearch } from '@/routes/todos/board/board-tab-state'

const nothing = (): false => false

/**
 * What a link inside a screen names opens as a screen. A view with an address of its own is pushed to it; one with
 * none (a file, a sub-agent, a board of its own) keeps the screen's address and names itself in the entry's state.
 */
export function PhoneOpeners({ children }: { children: ReactNode }) {
  const navigate = useNavigate()
  const { pathname, search } = useLocation()
  const openers = useMemo(() => {
    const push = (to: string, state?: unknown) => void navigate(to, { state })
    const show = (view: string) => push(`${pathname}${search}`, { screen: view })
    const boards: BoardTabHost = {
      open: (tabId, filters) => { writeBoardTabSearch(tabId, filters); show(tabId) },
      // Changing board is not a step back: the screen is replaced by the other board's.
      replace: (fromId, toId, filters) => {
        writeBoardTabSearch(toId, filters)
        handOnBoardView(fromId, toId)
        void navigate(`${pathname}${search}`, { replace: true, state: { screen: toId } })
      },
    }
    return {
      file: (path: string, sessionId: string | null) => { show(fileTabId({ path, sessionId })); return true },
      subagent: (subagent: Parameters<typeof subagentTabId>[0]) => { show(subagentTabId(subagent)); return true },
      session: (sessionId: string) => push(sessionPath(sessionId)),
      todos: () => push('/todos'),
      todoBoard: (todoId: string) => { push(`${todoPath(todoId)}?view=board`); return true },
      boards,
    }
  }, [navigate, pathname, search])
  // No opener of its own for a Todo or a gateway file: their links push the Todo's page and the viewer.
  return <LayoutOpenProviders {...openers} todo={nothing}>{children}</LayoutOpenProviders>
}
