import { useQuery } from '@tanstack/react-query'
import { get } from '@/lib/api'
import { queryKeys } from '@/lib/query-keys'

/**
 * The context inspector's own read: `GET /api/sessions/:id/inspector` on the gateway
 * (specs/014-hero-ui/contracts/http.md); change both. The context meter reads
 * `context-usage` (lib/api-context-usage.ts) and the session tree reads `children`, so neither
 * is here. Unknown sections arrive as null or `[]`, and the inspector hides them.
 */

export interface InspectorTodo {
  id: string
  title: string
  status: string
}

export interface InspectorAttachment {
  name: string
  /** A gateway file address (`/api/files/<id>`), which the `view:` tab kind accepts. */
  url: string
  kind: 'image' | 'file'
  size: number | null
}

export interface ScheduledSend {
  id: string
  at: string
  preview: string
}

export interface SessionInspectorWire {
  sessionId: string
  todos: { main: InspectorTodo | null; others: InspectorTodo[] }
  engine: {
    engine: string
    model: string | null
    effort: string | null
    fallback: { active: boolean; chain: string[] } | null
    /** The declared Claude account the chat runs on; null on its own login, and on any other engine. */
    profile: string | null
  }
  attachments: InspectorAttachment[]
  skills: string[]
  mcpServers: string[]
  spendUsd: number | null
  /** This chat's pending send-later messages, earliest first. Null for a caller the scheduled-messages route would refuse; the section is hidden for it, as for an empty list. */
  scheduledSends: ScheduledSend[] | null
}

/** Under the session's detail key, so every event that refreshes the session refreshes this too. */
export const inspectorQueryKey = (sessionId: string) => queryKeys.sessions.inspector(sessionId)

export const inspectorApi = {
  get: (sessionId: string) => get<SessionInspectorWire>(`/api/sessions/${encodeURIComponent(sessionId)}/inspector`),
}

export function useSessionInspector(sessionId: string | null) {
  return useQuery({
    queryKey: inspectorQueryKey(sessionId ?? ''),
    queryFn: () => inspectorApi.get(sessionId!),
    enabled: sessionId !== null,
    staleTime: 15_000,
  })
}

/** The session's Todos for a header: the main one first, then the others. */
export function headerTodos(data: SessionInspectorWire | undefined): InspectorTodo[] {
  if (!data) return []
  return data.todos.main ? [data.todos.main, ...data.todos.others] : data.todos.others
}
