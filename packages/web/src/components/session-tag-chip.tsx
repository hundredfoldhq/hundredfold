import { useQuery } from "@tanstack/react-query"
import { api } from "@/lib/api"
import { queryKeys } from "@/lib/query-keys"
import { useOpenSession } from "@/components/chat/file-open-context"
import { useOrg } from "@/hooks/use-employees"
import { SESSION_WAITING_COLOR, SESSION_WAITING_LABEL, isSessionWaiting } from "@/lib/session-waiting"

/* The chip a `~1f6a1e8b` in a comment becomes: the session's employee and its status, like the
 * `@name` chip but for one exact session. The prefix is looked up by id, so the chip follows the
 * session's status as the gateway reports changes, and a prefix that names no session (or several) stays
 * the plain text it was written as: the page never highlights a tag the gateway would not deliver. */

export interface TaggedSession {
  id: string
  employee: string | null
  title: string | null
  status: string | null
}

/** The one session this prefix names, as the gateway resolves a tag (by id, two matches are ambiguous), or null. Its key is
 *  outside the blanket session invalidations: only this session's own events refresh it (see `refreshSessionTag`). */
function useTaggedSession(prefix: string): TaggedSession | null | undefined {
  const { data, isPending } = useQuery({
    queryKey: queryKeys.sessionTag(prefix),
    queryFn: async () => {
      const found = await api.sessionsByIdPrefix(prefix)
      if (found.length !== 1 || typeof found[0].id !== "string") return null
      const [record] = found
      return {
        id: record.id as string,
        employee: typeof record.employee === "string" && record.employee ? record.employee : null,
        title: typeof record.title === "string" ? record.title : null,
        status: typeof record.status === "string" ? record.status : null,
      } satisfies TaggedSession
    },
    staleTime: 5 * 60_000,
  })
  return isPending ? undefined : data
}

function StatusDot({ status }: { status: string | null }) {
  if (isSessionWaiting(status)) {
    return <span role="img" className="size-1.5 flex-none rounded-full" style={{ background: SESSION_WAITING_COLOR }} aria-label={SESSION_WAITING_LABEL} />
  }
  if (status === "running") {
    return <span role="img" className="size-1.5 flex-none rounded-full bg-[var(--system-blue)] motion-safe:animate-[hundredfold-pulse_1.4s_ease-in-out_infinite]" aria-label="Working" />
  }
  return null
}

export function SessionTagChip({ prefix }: { prefix: string }) {
  const openSession = useOpenSession()
  const org = useOrg()
  const session = useTaggedSession(prefix)
  // Not looked up yet, or no such session: the tag is text until something says otherwise.
  if (!session) return <>{`~${prefix}`}</>
  const display = session.employee ? (org.data?.employees.find((e) => e.name === session.employee)?.displayName ?? session.employee) : "Session"
  return (
    <button
      type="button"
      data-testid="session-tag"
      data-session-id={session.id}
      title={`~${prefix}${session.title ? ` · ${session.title}` : ""}`}
      onClick={() => openSession(session.id)}
      className="focus-outline inline-flex items-center gap-1 whitespace-nowrap rounded-[var(--radius-sm)] bg-[var(--accent-fill)] px-1 align-baseline font-medium text-[var(--accent-soft-foreground)] outline-none"
    >
      <span aria-hidden>~</span>
      {display}
      <StatusDot status={session.status} />
      {session.status && session.status !== "running" && !isSessionWaiting(session.status) && (
        <span className="text-[11px] font-normal" data-testid="session-tag-status">{session.status}</span>
      )}
    </button>
  )
}
