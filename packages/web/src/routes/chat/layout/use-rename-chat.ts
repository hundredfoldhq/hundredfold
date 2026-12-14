import { useCallback } from 'react'
import { useUpdateSession } from '@/hooks/use-sessions'

/**
 * Saves a chat's new title to its session, for its tab, its title bar or its row in the consoles list: the sessions
 * list shows it at once (useUpdateSession patches it before the write lands), so every one of them shows it together.
 */
export function useRenameChat() {
  const { mutateAsync: updateSession } = useUpdateSession()
  return useCallback((sessionId: string, title: string) => updateSession({ id: sessionId, data: { title } }).then(() => undefined), [updateSession])
}
