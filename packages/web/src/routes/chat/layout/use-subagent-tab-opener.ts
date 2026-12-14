import { useCallback, useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { openDocTab, type SplitLayout } from './split-layout'
import { subagentTabId, type SubagentTabRef } from './subagent-tab'

interface Waiting { ownerSessionId: string | null; tabId: string }

/**
 * The page's opener for a background sub-agent's conversation: a `subagent:` tab beside the chat that launched it, or a
 * pane of its own where that chat is not on screen (split-layout.ts openDocTab). It always takes the tab, so a sub-agent
 * never opens anywhere else: one asked for before the stored layout has loaded is held, in memory and in order, and opens
 * once it has, rather than land in a layout hydration is about to replace (as the sub-board's opener does).
 */
export function useSubagentTabOpener(
  hydrated: boolean,
  project: (layout: SplitLayout) => SplitLayout,
  setLayout: Dispatch<SetStateAction<SplitLayout>>,
) {
  const [waiting, setWaiting] = useState<Waiting[]>([])
  const place = useCallback((ownerSessionId: string | null, tabId: string) => {
    setLayout((current) => openDocTab(project(current), ownerSessionId, tabId))
  }, [project, setLayout])
  const open = useCallback((ownerSessionId: string | null, subagent: SubagentTabRef): true => {
    const tabId = subagentTabId(subagent)
    if (hydrated) place(ownerSessionId, tabId)
    else setWaiting((queue) => [...queue, { ownerSessionId, tabId }])
    return true
  }, [hydrated, place])
  useEffect(() => {
    if (!hydrated || waiting.length === 0) return
    setWaiting([])
    for (const { ownerSessionId, tabId } of waiting) place(ownerSessionId, tabId)
  }, [hydrated, place, waiting])
  return open
}
