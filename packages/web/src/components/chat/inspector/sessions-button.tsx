import { useContext } from 'react'
import { QueryClientContext } from '@tanstack/react-query'
import { ListTree } from '@/components/ui/icon'
import { PillButton } from '@/components/pill-nav'
import { usePrincipal } from '@/hooks/use-principal'
import { isChatTabId } from '@/routes/chat/layout/tab-kind'
import { revealInspectorSection } from './inspector-store'

/**
 * The chat header's Sessions button: opens the chat's context inspector at its session tree, or brings the
 * tree into view when the inspector is already open. Nothing renders where there is no chat to place in a
 * tree (a new chat, another kind of tab), for a board member (who reads no session, so has no inspector),
 * nor where the page has no data layer to read the tree from.
 */
export function SessionsButton({ chatId }: { chatId: string | null }) {
  const client = useContext(QueryClientContext)
  const principal = usePrincipal()
  if (!client || !chatId || !isChatTabId(chatId) || principal?.kind === 'member') return null
  return (
    <PillButton onClick={() => revealInspectorSection(chatId, 'sessions')} title="Sessions" ariaLabel="Show the session tree">
      <ListTree size={18} />
    </PillButton>
  )
}
