import { useQuery } from '@tanstack/react-query'
import type { Session } from '@/components/chat/session-signals'
import { api } from '@/lib/api'
import { queryKeys } from '@/lib/query-keys'

/** The chat a voice call is on, read by itself: the loaded chat list may not reach back to it. */
export function useCallChat(sessionId: string | null): Session | undefined {
  const { data } = useQuery({
    // Under the chat's own key, so a rename or any other change to it is read again.
    queryKey: [...queryKeys.sessions.detail(sessionId ?? ''), 'live-call'],
    queryFn: () => api.getSession(sessionId!, { messages: false }) as unknown as Promise<Session>,
    enabled: sessionId !== null,
    refetchOnMount: 'always',
  })
  return sessionId === null ? undefined : data
}
