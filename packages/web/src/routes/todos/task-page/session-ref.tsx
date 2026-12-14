import { createContext, useContext, useMemo } from "react"
import { ArrowUpRight } from "@/components/ui/icon"
import type { Employee } from "@/lib/api"
import { useOpenSession } from "@/components/chat/file-open-context"
import { SessionLink } from "@/components/chat/session-link"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { sessionIdFromActor, type DetachedRootWire, type SessionDirectoryEntryWire } from "@/lib/session-tree-api"
import {
  SESSION_WAITING_COLOR,
  SESSION_WAITING_LABEL,
  isSessionWaiting,
  sessionWaitingTitle,
} from "@/lib/session-waiting"
import { displayNameOf } from "../util"

/**
 * A session named on a Todo, rendered as something you can get to.
 *
 * Every surface on the Todo page that knew a session's id threw it away: the
 * rail printed `createdBy` through a helper that falls back to the raw key, so
 * a Todo minted by a session showed `session:<uuid>` as text; the audit line
 * called it "A session"; the comment thread did the same. Only a LIVE
 * todo-dispatcher was clickable. The identity was in hand every time.
 *
 * The directory arrives by context rather than by prop because the three
 * surfaces that need it — the rail, the audit whisper, the comment thread —
 * sit at unrelated depths, and `activity.tsx` and `task-page.tsx` are both at
 * their recorded size budgets: threading a prop through them is lines those
 * files do not have.
 */

const SessionDirectory = createContext<Record<string, SessionDirectoryEntryWire> | undefined>(undefined)
/** The roots detached from this Todo, so a comment one of them wrote can say so. */
const DetachedRoots = createContext<ReadonlySet<string>>(new Set())

export function SessionDirectoryProvider({
  directory,
  detached,
  children,
}: {
  directory: Record<string, SessionDirectoryEntryWire> | undefined
  detached?: readonly DetachedRootWire[]
  children: React.ReactNode
}) {
  const ids = useMemo(() => new Set((detached ?? []).map((d) => d.node.id)), [detached])
  return (
    <SessionDirectory.Provider value={directory}>
      <DetachedRoots.Provider value={ids}>{children}</DetachedRoots.Provider>
    </SessionDirectory.Provider>
  )
}

export function useSessionDirectory(): Record<string, SessionDirectoryEntryWire> | undefined {
  return useContext(SessionDirectory)
}

/** Live states are the ones worth a state dot. `running` pulses; `waiting` is
 *  returned above as an amber dot that stays still. Matches the rail's existing
 *  dispatch chip rather than introducing a second vocabulary for the same thing. */
const LIVE = new Set(["running", "waiting"])

export interface SessionRefProps {
  sessionId: string
  byName: Map<string, Employee>
  /** Compact form for an inline audit or comment line: name only, no avatar. */
  inline?: boolean
  /** Text to show in place of the session's name, when the surrounding line
   *  already says whose it is. */
  label?: string
}

/** The name to show when the directory has no entry — a shortened id beats
 *  inventing a label, and still identifies the session in a log. */
function shortId(sessionId: string): string {
  return `Session ${sessionId.slice(0, 8)}`
}

export function sessionRefLabel(
  sessionId: string,
  directory: Record<string, SessionDirectoryEntryWire> | undefined,
  byName: Map<string, Employee>,
): string {
  const entry = directory?.[sessionId]
  if (!entry || entry.missing) return shortId(sessionId)
  if (entry.employee) return displayNameOf(entry.employee, byName)
  return entry.title?.trim() || shortId(sessionId)
}

/** An actor string that MAY name a session: `children` is what to show when it
 *  does not. Both call sites — the audit whisper and the comment thread — sit in
 *  files at their size budget, so the branch lives here rather than in each. */
export function SessionActor({
  actor,
  byName,
  children,
}: {
  actor: string | null | undefined
  byName: Map<string, Employee>
  children: React.ReactNode
}) {
  const sessionId = sessionIdFromActor(actor)
  if (!sessionId) return <>{children}</>
  return <SessionRef sessionId={sessionId} byName={byName} inline />
}

/** A "session" link to the session that wrote a comment: on a stored Blocked reason, and in a
 *  comment card's header when that session no longer exists. Absent when the gateway did not record one (older comments, and comments
 *  written from the browser). */
export function CommentSessionLink({ sessionId, byName }: { sessionId: string | undefined; byName: Map<string, Employee> }) {
  if (!sessionId) return null
  return (
    <span className="text-[10.5px] text-[var(--text-quaternary)]">
      <SessionRef sessionId={sessionId} byName={byName} inline label="session" />
      <DetachedBadge sessionId={sessionId} />
    </span>
  )
}

/** Says that the session named beside it has been detached from the Todo; nothing otherwise. */
export function DetachedBadge({ sessionId }: { sessionId: string }) {
  const detached = useContext(DetachedRoots)
  if (!detached.has(sessionId)) return null
  return (
    <span data-testid={`comment-detached-${sessionId}`} title="This session has been detached from the Todo" className="ml-1.5 rounded-[9px] bg-[var(--fill-tertiary)] px-[6px] py-[1px] font-medium">
      detached
    </span>
  )
}

/** Named but unreachable: a link to a session that is gone is worse than text. */
function MissingRef({ sessionId, label }: { sessionId: string; label: string }) {
  return (
    <span data-testid={`session-ref-missing-${sessionId}`} className="text-[var(--text-quaternary)]" title="This session no longer exists">
      {label}
    </span>
  )
}

function InlineRef({ sessionId, label, onOpen }: { sessionId: string; label: string; onOpen: () => void }) {
  return (
    <button
      type="button"
      data-testid={`session-ref-${sessionId}`}
      data-session-id={sessionId}
      onClick={onOpen}
      className="focus-outline rounded-[5px] underline decoration-[var(--separator)] underline-offset-2 outline-none hover:decoration-[var(--text-tertiary)]"
    >
      {label}
    </button>
  )
}

/** The leading glyph: the employee's avatar when there is one, a neutral disc
 *  otherwise — a session without an employee is still a real session. */
function RefGlyph({ employee }: { employee: string | null | undefined }) {
  if (!employee) return <span className="size-1.5 flex-none rounded-full bg-[var(--fill-primary)]" aria-hidden />
  return <EmployeeAvatar name={employee} size={20} fontSize={11} className="bg-[var(--fill-secondary)]" />
}

/** What the session is doing right now, if anything worth a glance. */
function RefState({ entry }: { entry: SessionDirectoryEntryWire | undefined }) {
  if (entry?.archived) return <span className="flex-none text-[11.5px] text-[var(--text-quaternary)]">Archived</span>
  if (isSessionWaiting(entry?.status)) {
    // Paused, not running: amber and still, so it never reads as progress.
    return (
      <span
        className="size-1.5 flex-none rounded-full"
        style={{ background: SESSION_WAITING_COLOR }}
        aria-label={SESSION_WAITING_LABEL}
        title={sessionWaitingTitle()}
      />
    )
  }
  if (!LIVE.has(entry?.status ?? "")) return null
  return (
    <span
      className="size-1.5 flex-none rounded-full bg-[var(--system-blue)] motion-safe:animate-[hundredfold-pulse_1.4s_ease-in-out_infinite]"
      aria-label="Working"
    />
  )
}

export function SessionRef({ sessionId, byName, inline, label: labelOverride }: SessionRefProps) {
  const openSession = useOpenSession()
  const directory = useSessionDirectory()
  const entry = directory?.[sessionId]
  const label = labelOverride ?? sessionRefLabel(sessionId, directory, byName)
  const onOpen = () => openSession(sessionId)

  if (entry?.missing) return <MissingRef sessionId={sessionId} label={label} />
  if (inline) return <InlineRef sessionId={sessionId} label={label} onOpen={onOpen} />

  return (
    <button
      type="button"
      data-testid={`session-ref-${sessionId}`}
      data-session-id={sessionId}
      onClick={onOpen}
      className="focus-outline group/ref flex min-w-0 items-center gap-[7px] rounded-[7px] text-left outline-none"
    >
      <RefGlyph employee={entry?.employee} />
      <span className="min-w-0 truncate">{label}</span>
      <RefState entry={entry} />
      <ArrowUpRight
        size={12}
        aria-hidden
        className="flex-none text-[var(--text-quaternary)] opacity-0 transition-opacity group-hover/ref:opacity-100"
      />
    </button>
  )
}

/** A session as a chip in the Activity feed: its avatar, the app's own session
 *  link (which opens the chat in its tabs) and what it is doing now. */
export function SessionChip({ sessionId, byName }: { sessionId: string; byName: Map<string, Employee> }) {
  const directory = useSessionDirectory()
  const entry = directory?.[sessionId]
  const label = sessionRefLabel(sessionId, directory, byName)
  return (
    <span data-testid={`session-chip-${sessionId}`} className="inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full bg-[var(--fill-tertiary)] py-0.5 pl-1.5 pr-2 align-middle text-[12px] font-medium text-[var(--text-secondary)]">
      {entry?.missing ? <MissingRef sessionId={sessionId} label={label} /> : (
        <>
          <RefGlyph employee={entry?.employee} />
          <SessionLink sessionId={sessionId} fallbackLabel={label} />
          <RefState entry={entry} />
        </>
      )}
    </span>
  )
}
