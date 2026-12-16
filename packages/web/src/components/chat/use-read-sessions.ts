import { useMemo, useSyncExternalStore } from 'react'
import { getReadSessions, rawReadSessions, subscribeReadSessions } from './chat-sidebar-prefs'

/** The sessions marked read, kept current: opening a chat in any pane or window clears its unread mark here too. */
export function useReadSessions(): Set<string> {
  const raw = useSyncExternalStore(subscribeReadSessions, rawReadSessions, () => null)
  return useMemo(() => getReadSessions(), [raw])
}
