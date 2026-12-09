import type { MouseEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useOrg } from '@/hooks/use-employees'
import { useSessions } from '@/hooks/use-sessions'
import { api } from '@/lib/api'
import { cleanPreview } from '@/lib/clean-preview'
import { queryKeys } from '@/lib/query-keys'
import { useOpenSession } from './file-open-context'
import { sessionPath } from './chat-route-helpers'

/**
 * A session named inside the transcript (the target of a `send_to_session`, the
 * sender of a relay), drawn as the name the sidebar gives it and as a link that
 * opens it the way every other session link does: in the chat's own tab system.
 *
 * The name comes from the cached session list. A session outside the loaded
 * page is read once by id; one the gateway answers 404 for is gone, and a link
 * to a gone session is worse than text, so it degrades to plain text.
 */

function shortId(sessionId: string): string {
  return `Session ${sessionId.slice(0, 8)}`
}

function str(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

export interface SessionNameState {
  label: string
  employee?: string
  /** The gateway says this session no longer exists. */
  gone: boolean
}

type SessionRow = Record<string, unknown> | undefined

function employeeNameOf(employee: string | undefined, employees: { name: string; displayName?: string }[]): string {
  if (!employee) return ''
  return employees.find((entry) => entry.name === employee)?.displayName || employee
}

function nameOf(row: SessionRow, employees: { name: string; displayName?: string }[], fallbackLabel: string | undefined, sessionId: string | undefined): SessionNameState {
  const employee = str(row?.employee) || undefined
  const fallback = fallbackLabel || (sessionId ? shortId(sessionId) : 'Another session')
  return { label: cleanPreview(str(row?.title)) || employeeNameOf(employee, employees) || fallback, employee, gone: false }
}

/** The session's row: from the cached list, else read once by id (enabled only for a session the list lacks). */
function useSessionRow(sessionId: string | undefined): { row: SessionRow; gone: boolean } {
  const sessions = useSessions()
  const listed = sessionId ? sessions.data?.find((session) => session.id === sessionId) : undefined
  const byId = useQuery({
    queryKey: [...queryKeys.sessions.detail(sessionId ?? ''), 'name'] as const,
    queryFn: () => api.getSession(sessionId as string, { messages: false }),
    enabled: Boolean(sessionId) && !listed && sessions.isSuccess,
    retry: false,
    staleTime: 60_000,
  })
  const row = listed ?? byId.data
  return { row, gone: !row && (byId.error as { status?: number } | null)?.status === 404 }
}

/** What to call a session: its title, else its employee's name, else the sender's own label, else a short id. */
export function useSessionName(sessionId: string | undefined, fallbackLabel?: string): SessionNameState {
  const { row, gone } = useSessionRow(sessionId)
  const org = useOrg()
  const employees = Array.isArray(org.data?.employees) ? org.data.employees : []
  return { ...nameOf(row, employees, fallbackLabel, sessionId), gone }
}

interface SessionLinkProps {
  sessionId: string
  /** Shown while the session's name is not known, and when it has none. */
  fallbackLabel?: string
  className?: string
}

const LINK_CLASS = 'min-w-0 max-w-full cursor-pointer truncate rounded-[4px] border-none bg-transparent p-0 text-left font-[inherit] text-[inherit] underline decoration-[var(--separator)] underline-offset-2 outline-none transition-colors hover:decoration-[var(--text-tertiary)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]'

export function SessionLink({ sessionId, fallbackLabel, className = '' }: SessionLinkProps) {
  const openSession = useOpenSession()
  const { label, gone } = useSessionName(sessionId, fallbackLabel)

  if (gone) {
    return (
      <span data-testid={`session-link-gone-${sessionId}`} title="This session no longer exists" className={`min-w-0 truncate text-[var(--text-quaternary)] ${className}`}>
        {label}
      </span>
    )
  }
  // A real link: a plain click opens the session in the app's tab system; a modified click
  // (new browser tab, new window) keeps the browser's own behaviour for the same address.
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    openSession(sessionId)
  }
  return (
    <a
      href={sessionPath(sessionId)}
      onClick={onClick}
      data-testid={`session-link-${sessionId}`}
      data-session-id={sessionId}
      data-pane-focus-preserving
      className={`${LINK_CLASS} ${className}`}
    >
      {label}
    </a>
  )
}
