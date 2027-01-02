import { useCallback, useRef, type Dispatch, type SetStateAction } from 'react'
import type { NavigateFunction } from 'react-router-dom'
import { phoneStage } from '@/components/phone-stack/back-driver'
import type { SidebarOrder } from '@/components/chat/chat-sidebar'
import { useSessionLifecycleActions } from '@/routes/chat/use-session-lifecycle-actions'

const nothing = (): void => {}
const NO_TABS = { closeTabBySessionId: nothing }

/**
 * Delete, archive and unarchive, as the chat page does them, with no pane and no tab to move: what goes is the
 * screens that show the chat, and back leads to where the reader was.
 */
export function usePhoneLifecycle(setMenuOpen: Dispatch<SetStateAction<boolean>> = nothing) {
  const selectedIdRef = useRef<string | null>(null)
  const pendingNavRef = useRef<string | null | undefined>(undefined)
  const sidebarOrderRef = useRef<SidebarOrder>({ sessionIds: [], employeeNames: [], employeeSessionMap: {} })
  const removePane = useCallback((sessionId: string) => phoneStage()?.goneView(sessionId), [])
  return useSessionLifecycleActions({
    selectedIdRef,
    pendingNavRef,
    sidebarOrderRef,
    sessionRows: undefined,
    tabs: NO_TABS,
    // Only reached for the chat a page has selected, and there is none here.
    navigate: nothing as unknown as NavigateFunction,
    selectSession: nothing,
    removePane,
    setMenuOpen,
  })
}
