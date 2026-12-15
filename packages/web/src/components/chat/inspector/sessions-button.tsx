import { useContext } from 'react'
import { QueryClientContext } from '@tanstack/react-query'
import { ListTree } from '@/components/ui/icon'
import { PillButton } from '@/components/pill-nav'
import { usePrincipal } from '@/hooks/use-principal'
import { useSessions } from '@/hooks/use-sessions'
import { isTerminalSession } from '@/lib/terminal-session'
import { isChatTabId } from '@/routes/chat/layout/tab-kind'
import { revealInspectorSection } from './inspector-store'

/**
 * The desktop chat header's Sessions button (a phone's header has it in its "…" menu instead): opens the chat's context inspector at its session tree, or brings the
 * tree into view when the inspector is already open. Nothing renders where there is no chat to place in a
 * tree (a new chat, a console, another kind of tab), for a board member (who reads no session, so has no inspector),
 * nor where the page has no data layer to read the tree from.
 */
export function SessionsButton({ chatId }: { chatId: string | null }) {
  const client = useContext(QueryClientContext)
  const principal = usePrincipal()
  if (!client || !chatId || !isChatTabId(chatId) || principal?.kind === 'member') return null
  return <ShowSessionsButton chatId={chatId} />
}

function ShowSessionsButton({ chatId }: { chatId: string }) {
  const { data } = useSessions()
  if (isTerminalSession(data?.find((session) => session.id === chatId))) return null
  return (
    <PillButton onClick={() => revealInspectorSection(chatId, 'sessions')} title="Sessions" ariaLabel="Show the session tree">
      <ListTree size={18} />
    </PillButton>
  )
}
