import { useCallback } from 'react'
import { useOpenSubagentTab } from '@/components/chat/file-open-context'
import type { SubagentRef } from '@/lib/subagent-transcript'

/**
 * The sub-agent view of one chat: `open` shows a sub-agent's conversation as a `subagent:` tab of the chat layout, beside
 * the chat (on a phone, the tab in front), at every width and never as a sheet. The layout's opener always takes it,
 * holding one asked for before the stored layout has loaded (routes/chat/layout/use-subagent-tab-opener.ts). A chat pane
 * only renders under the chat page's providers, so there is always an opener; with none (no tab host), opening does
 * nothing.
 */
export function useSubagentView(sessionId: string | null): {
  open: (agent: SubagentRef) => void
} {
  const openTab = useOpenSubagentTab()
  const open = useCallback((agent: SubagentRef) => {
    if (!sessionId) return
    openTab?.({ sessionId, agentId: agent.id, description: agent.description, agentType: agent.agentType })
  }, [sessionId, openTab])
  return { open }
}
