import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react'
import { ListTree } from '@/components/ui/icon'
import { OptionPills } from '@/components/ui/option-pills'
import { useOrg } from '@/hooks/use-employees'
import { useSessions } from '@/hooks/use-sessions'
import { cleanPreview } from '@/lib/clean-preview'
import { cn } from '@/lib/utils'
import { sessionPath } from '@/components/chat/chat-route-helpers'
import { useOpenSession } from '@/components/chat/file-open-context'
import { getStatusDot, StatusDot, type Session } from '@/components/chat/session-signals'
import { flattenSessionForest } from '@/components/chat/session-tree'
import { TreeGuides, treeRowPadding } from '@/components/chat/session-tree-row'
import { InspectorSectionBlock as Section, type InspectorReveal as Reveal } from './inspector-frame'
import { sessionFamily, type SessionsScope } from './session-family'

/**
 * The chat's sessions as a tree (the Sessions button's target): the whole tree it sits in, or only what hangs
 * below it, switched in place. A session that is working is marked where it sits, and the tree never folds,
 * so the way down to it from the top is always on screen.
 */

export const SESSIONS_SCOPE_KEY = 'hundredfold-inspector-sessions-scope'

const SCOPE_OPTIONS: { value: SessionsScope; label: string }[] = [
  { value: 'whole', label: 'Whole tree' },
  { value: 'children', label: 'Children only' },
]

function readScope(): SessionsScope {
  try {
    return localStorage.getItem(SESSIONS_SCOPE_KEY) === 'children' ? 'children' : 'whole'
  } catch {
    return 'whole'
  }
}

function useSessionsScope(): [SessionsScope, (scope: SessionsScope) => void] {
  const [scope, setScope] = useState(readScope)
  const choose = (next: SessionsScope) => {
    setScope(next)
    try {
      localStorage.setItem(SESSIONS_SCOPE_KEY, next)
    } catch {
      // Storage blocked: the choice still holds until the page is left.
    }
  }
  return [scope, choose]
}

/** The list the tree is cut from, with the chat's own row added when the loaded page does not hold it. */
function useLoadedSessions(current: Session | undefined): Session[] {
  const { data } = useSessions()
  return useMemo(() => {
    const loaded = (data ?? []) as Session[]
    return current && !loaded.some((session) => session.id === current.id) ? [...loaded, current] : loaded
  }, [data, current])
}

export function SessionsSection({ sessionId, current, reveal, variant }: {
  sessionId: string
  /** The chat's own record, for a chat the loaded list does not hold. */
  current?: Session
  reveal: Reveal
  variant: 'desktop' | 'mobile'
}) {
  const [scope, setScope] = useSessionsScope()
  const sessions = useLoadedSessions(current)
  const family = useMemo(() => sessionFamily(sessions, sessionId, scope), [sessions, sessionId, scope])
  const rows = useMemo(() => flattenSessionForest(family.roots, new Set()), [family.roots])
  const workingCount = family.working.size
  return (
    <Section
      id="sessions"
      title="Sessions"
      icon={<ListTree aria-hidden />}
      count={family.size}
      summary={workingCount > 0 ? <WorkingCount count={workingCount} /> : undefined}
      defaultOpen
      sessionId={sessionId}
      reveal={reveal}
    >
      <OptionPills label="Sessions shown" options={SCOPE_OPTIONS} selected={scope} onSelect={(value) => setScope(value as SessionsScope)} className="mb-2" />
      {rows.length === 0 ? (
        <p className="m-0 px-2 text-[var(--text-tertiary)]">This chat is not in the loaded session list yet.</p>
      ) : (
        <ul data-sessions-tree={scope} className="m-0 flex list-none flex-col p-0">
          {rows.map(({ node, depth }) => (
            <SessionRow key={node.session.id} session={node.session} depth={depth} current={node.session.id === sessionId} working={family.working.has(node.session.id)} variant={variant} />
          ))}
        </ul>
      )}
    </Section>
  )
}

function WorkingCount({ count }: { count: number }) {
  return (
    <span data-sessions-working-count className="flex shrink-0 items-center gap-1 text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--system-blue)]">
      <span aria-hidden className="size-1.5 rounded-full bg-current animate-[hundredfold-pulse_1.4s_infinite] motion-reduce:animate-none" />
      {count} working
    </span>
  )
}

/** What a row calls its session: the title, else the employee's name, else a short id; and the employee's name apart, when a title took the first place. */
function useRowWords(session: Session): { label: string; employeeName: string; titled: boolean } {
  const { data: org } = useOrg()
  const employee = typeof session.employee === 'string' ? session.employee : ''
  const employeeName = (Array.isArray(org?.employees) ? org.employees.find((entry) => entry.name === employee)?.displayName : undefined) || employee
  const title = cleanPreview(typeof session.title === 'string' ? session.title : '')
  return { label: title || employeeName || `Session ${session.id.slice(0, 8)}`, employeeName, titled: title !== '' }
}

/** Opens the session in the chat's own tab system; a modified press keeps the browser's own behaviour for the same address. */
function useRowOpen(sessionId: string) {
  const openSession = useOpenSession()
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    openSession(sessionId)
  }
}

const ROW_CLASS = 'flex min-h-11 items-center gap-2 rounded-[var(--radius-md)] py-1 pr-2 text-[var(--text-primary)] no-underline transition-colors hover:bg-[var(--fill-secondary)] md:min-h-8'

function SessionRow({ session, depth, current, working, variant }: { session: Session; depth: number; current: boolean; working: boolean; variant: 'desktop' | 'mobile' }) {
  const ref = useRef<HTMLAnchorElement>(null)
  // The chat's own row is where the eye should land when the section opens on a long tree.
  useEffect(() => { if (current) ref.current?.scrollIntoView?.({ block: 'nearest' }) }, [current])
  const { label, employeeName, titled } = useRowWords(session)
  const onClick = useRowOpen(session.id)
  // Read state is the sidebar's concern; here only what the session is doing is told.
  const dot = getStatusDot(session, new Set([session.id]))
  return (
    <li className="relative" data-session-row={session.id} data-session-working={working ? '' : undefined}>
      <TreeGuides depth={depth} variant={variant} />
      <a
        ref={ref}
        href={sessionPath(session.id)}
        onClick={onClick}
        data-pane-focus-preserving
        aria-current={current ? 'true' : undefined}
        title={label}
        style={{ paddingLeft: treeRowPadding(depth, variant) + 4 }}
        className={cn(ROW_CLASS, current && 'bg-[var(--fill-secondary)] font-[var(--weight-semibold)]', working && 'bg-[var(--accent-fill)]')}
      >
        <span className="grid size-3 shrink-0 place-items-center">
          {dot ? <StatusDot color={dot.color} pulse={dot.pulse} title={dot.label} className="size-2" /> : null}
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[length:var(--text-footnote)]">{label}</span>
          {titled && employeeName ? <span className="truncate text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{employeeName}</span> : null}
        </span>
        {working ? <span className="sr-only">working</span> : null}
      </a>
    </li>
  )
}
