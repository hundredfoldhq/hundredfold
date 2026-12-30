import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Unlink } from '@/components/ui/icon'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useOrg } from '@/hooks/use-employees'
import { useSessions } from '@/hooks/use-sessions'
import { useSettings } from '@/routes/settings-provider'
import { LEGACY_PORTAL_NAME, PRODUCT_NAME } from '@/lib/brand'
import { api, type Employee } from '@/lib/api'
import { askConfirm } from '@/lib/ask'
import { queryKeys } from '@/lib/query-keys'
import { isTerminalSession } from '@/lib/terminal-session'
import { useOpenSession } from '@/components/chat/file-open-context'
import { FlatSessionRow, fixSessionTitle } from '@/components/chat/flat-session-row'
import { hiddenTreeSignal, isDispatchedRoot, resolveRowIdentity } from '@/components/chat/session-row-identity'
import { DetachedLine, DetachRefusal } from '@/components/chat/session-detach-row'
import { useSessionChildren } from '@/components/chat/session-detach-panel'
import { useSessionDetach, type SessionDetach } from '@/components/chat/use-session-detach'
import { useReadSessions } from '@/components/chat/use-read-sessions'
import type { PaneSessionActions } from '@/components/chat/pane-session-actions'
import { isArchivedSession, type Session } from '@/components/chat/session-signals'
import { flattenSessionForest, subtreeSessions, type SessionTreeRow } from '@/components/chat/session-tree'
import type { TreeRowMeta } from '@/components/chat/session-tree-row'
import { sessionFamily, withOwnReads, type SessionsScope } from './session-family'

/**
 * The Sessions tab: the chat's sessions as the same tree the sidebar's Tree view draws, row for row (the
 * sidebar's own row, with its avatar, status dot, fold toggle and actions menu), cut to the whole tree the chat
 * sits in or only what hangs below it, switched in place. A session that is working is marked where it sits, by its
 * pulsing status dot and the count above the tree; the row's fill stays for the pointer and the open chat alone.
 * The tree opens unfolded, so the way down to a working session from the top is on screen; folding a parent
 * says how many it hides and whether one of them is still working. A session its parent stopped listening to says so
 * under its row, with the way back; detaching one is in its row's menu.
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

/** The list the tree is cut from: every loaded session but consoles, and always the chat's own row, loaded or not. A
 *  source the sidebar does not list (telegram, a hook) stays, since it can be the parent that holds the tree together. */
function useLoadedSessions(sessionId: string, current: Session | undefined): Session[] {
  const { data } = useSessions()
  return useMemo(() => {
    const loaded = ((data ?? []) as Session[]).filter((session) => session.id === sessionId || !isTerminalSession(session))
    return current && !loaded.some((session) => session.id === current.id) ? [...loaded, current] : loaded
  }, [data, current, sessionId])
}

const NO_STRAYS: Session[] = []

/** The sessions the chat detached from that are in no list read so far, each read by itself. There is rarely one. */
function useStrays(sessionId: string, ids: readonly string[]): Session[] {
  const { data } = useQuery({
    queryKey: [...queryKeys.sessionDetach(sessionId), 'strays', ids],
    // One that cannot be read is left out, rather than taking the others with it.
    queryFn: async () => (await Promise.allSettled(ids.map((id) => api.getSession(id, { messages: false }))))
      .flatMap((read) => (read.status === 'fulfilled' ? [read.value as unknown as Session] : [])),
    enabled: ids.length > 0,
  })
  return ids.length > 0 ? data ?? NO_STRAYS : NO_STRAYS
}

/** What the tree is cut from: the loaded list, with every child of the chat in it and each one's detach state as last read. */
function useTreeSessions(sessionId: string, current: Session | undefined): Session[] {
  const loaded = useLoadedSessions(sessionId, current)
  const { known, children, detachments, parentDetached } = useSessionChildren(sessionId)
  const held = useMemo(() => new Set([...loaded, ...children].map((session) => session.id)), [loaded, children])
  const strays = useStrays(sessionId, detachments.map((row) => row.childSessionId).filter((id) => !held.has(id)))
  return useMemo(
    () => withOwnReads(loaded, sessionId, { children: children as unknown as Session[], view: known ? { detachments, parentDetached } : null, strays }),
    [loaded, sessionId, children, known, detachments, parentDetached, strays],
  )
}

/** Who a row's avatar and name belong to, as the sidebar resolves them. */
function useRowIdentity() {
  const { settings } = useSettings()
  const { data: org } = useOrg()
  const portalName = settings.portalName ?? PRODUCT_NAME
  // The slug matches session.employee, so it keeps the internal codename.
  const portalSlug = (settings.portalName ?? LEGACY_PORTAL_NAME).toLowerCase()
  const employeeData = useMemo(() => new Map<string, Employee>((org?.employees ?? []).map((employee) => [employee.name, employee])), [org])
  const identify = useCallback((session: Session) => resolveRowIdentity(session, { portalSlug, portalName, employeeData }), [portalSlug, portalName, employeeData])
  const fixTitle = useCallback((title: string | undefined, employee: string | undefined) => fixSessionTitle(title, employee, portalName), [portalName])
  return { employeeData, identify, fixTitle }
}

/** The row actions the sidebar's rows take, answered by the page's own session actions, so each one runs as it does from a pane's menu. */
function useRowActions(actions: PaneSessionActions) {
  const [renamingSessionId, setRenamingSessionId] = useState<string | null>(null)
  const renameCancelledRef = useRef(false)
  const updateSessionTitle = useCallback((id: string, title: string) => { void actions.rename(id, title) }, [actions])
  const handleArchive = useCallback((session: Session) => actions.archive(session.id, isArchivedSession(session)), [actions])
  const setDeleteTarget = useCallback((target: { id: string; label: string } | null) => {
    if (!target) return
    void askConfirm({ title: `Delete "${target.label}"?`, action: 'Delete', destructive: true }).then((yes) => { if (yes) actions.delete(target.id) })
  }, [actions])
  return { renamingSessionId, renameCancelledRef, setRenamingSessionId, updateSessionTitle, handleArchive, setDeleteTarget }
}

/** How much of the tree is shown, in the app's in-page tabs, with the tree as their panel. A phone's targets are 44px tall. */
function ScopeTabs({ scope, onScope, children }: { scope: SessionsScope; onScope: (scope: SessionsScope) => void; children: ReactNode }) {
  return (
    <Tabs value={scope} onValueChange={(value) => onScope(value as SessionsScope)}>
      <TabsList aria-label="Sessions shown">
        {SCOPE_OPTIONS.map((option) => <TabsTrigger key={option.value} value={option.value} className="max-md:min-h-11">{option.label}</TabsTrigger>)}
      </TabsList>
      {/* Keyed: React Aria keeps a mounted panel's first id, so one panel reused for both tabs would not be the one the selected tab names. */}
      <TabsContent key={scope} value={scope} className="flex flex-col gap-2 !px-0">{children}</TabsContent>
    </Tabs>
  )
}

export function SessionsPanel({ sessionId, current, actions }: {
  sessionId: string
  /** The chat's own record, for a chat the loaded list does not hold. */
  current?: Session
  actions: PaneSessionActions
}) {
  const [scope, setScope] = useSessionsScope()
  const sessions = useTreeSessions(sessionId, current)
  const detach = useSessionDetach(sessions)
  const family = useMemo(() => sessionFamily(sessions, sessionId, scope), [sessions, sessionId, scope])
  const [folded, setFolded] = useState<ReadonlySet<string>>(() => new Set())
  const toggleFold = useCallback((id: string) => setFolded((was) => {
    const next = new Set(was)
    if (!next.delete(id)) next.add(id)
    return next
  }), [])
  const rows = useMemo(() => flattenSessionForest(family.roots, folded), [family.roots, folded])
  const loadedIds = useMemo(() => new Set(sessions.map((session) => session.id)), [sessions])
  const readSessions = useReadSessions()
  const { employeeData, identify, fixTitle } = useRowIdentity()
  const rowActions = useRowActions(actions)
  const openSession = useOpenSession()
  return (
    <div data-inspector-sessions className="pt-1">
      <ScopeTabs scope={scope} onScope={setScope}>
        <Counts sessions={family.members.length} working={family.working.size} detached={family.members.filter((session) => detach.states.get(session.id)?.detached).length} />
        {rows.length === 0 ? (
          <p className="m-0 px-1 text-[var(--text-tertiary)]">This chat is not in the loaded session list yet.</p>
        ) : (
          <ul data-sessions-tree={scope} className="m-0 flex list-none flex-col p-0">
            {rows.map((row) => (
              <PanelRow
                key={row.node.session.id}
                row={row}
                current={row.node.session.id === sessionId}
                working={family.working.has(row.node.session.id)}
                detach={detach}
                treeMeta={treeMetaFor(row, { loadedIds, readSessions, employeeData, toggleFold })}
                identity={identify(row.node.session)}
                rowProps={{ ...rowActions, selectedId: sessionId, readSessions, pinnedSessions: actions.pinnedIds, fixTitle, onSelect: openSession, togglePin: actions.togglePin, handleDuplicate: actions.duplicate, handleStop: actions.stop }}
              />
            ))}
          </ul>
        )}
      </ScopeTabs>
    </div>
  )
}

/** What the sidebar's row is told about where the session sits. A tree cut at the chat by the scope is not an orphan: its parent is loaded, only not shown. */
function treeMetaFor(
  { node, depth, collapsed }: SessionTreeRow,
  { loadedIds, readSessions, employeeData, toggleFold }: { loadedIds: ReadonlySet<string>; readSessions: Set<string>; employeeData: Map<string, Employee>; toggleFold: (id: string) => void },
): TreeRowMeta {
  const parent = typeof node.session.parentSessionId === 'string' ? node.session.parentSessionId.trim() : ''
  const cutByScope = node.rootKind === 'orphan' && loadedIds.has(parent)
  const rootKind = depth === 0 && !cutByScope ? node.rootKind : undefined
  return {
    depth,
    collapsed,
    hasChildren: node.children.length > 0,
    descendantCount: node.descendantCount,
    rootKind,
    dispatchedRoot: rootKind === 'root' && isDispatchedRoot(node.session, employeeData),
    hiddenSignal: collapsed ? hiddenTreeSignal(subtreeSessions(node).slice(1), readSessions) : null,
    onToggle: toggleFold,
  }
}

type SharedRowProps = Omit<Parameters<typeof FlatSessionRow>[0], 'session' | 'avatarName' | 'displayName' | 'tree' | 'detach'>

function PanelRow({ row, current, working, detach, treeMeta, identity, rowProps }: {
  row: SessionTreeRow
  current: boolean
  working: boolean
  detach: SessionDetach
  treeMeta: TreeRowMeta
  identity: { avatarName: string; displayName: string }
  rowProps: SharedRowProps
}) {
  const ref = useRef<HTMLLIElement>(null)
  // The chat's own row is where the eye should land when the tab opens on a long tree.
  useEffect(() => { if (current) ref.current?.scrollIntoView?.({ block: 'nearest' }) }, [current])
  const { session } = row.node
  const state = detach.states.get(session.id)
  const menu = detach.menuFor(session.id)
  return (
    <li
      ref={ref}
      data-session-row={session.id}
      data-detach-row
      data-session-working={working ? '' : undefined}
      aria-current={current ? 'true' : undefined}
      className="rounded-[var(--radius-md)]"
    >
      <FlatSessionRow session={session} avatarName={identity.avatarName} displayName={identity.displayName} tree={treeMeta} detach={menu} {...rowProps} />
      {state?.detached ? <DetachedLine state={state} title={rowProps.fixTitle(session.title, session.employee)} depth={row.depth} pending={detach.pending} onReattach={menu?.run} /> : null}
      {detach.refusal?.childId === session.id ? <DetachRefusal message={detach.refusal.message} depth={row.depth} onDismiss={detach.dismissRefusal} /> : null}
      {working ? <span className="sr-only">working</span> : null}
    </li>
  )
}

/** How many sessions the tree holds, folded or not, and how many of them are working or no longer heard by the one above. */
function Counts({ sessions, working, detached }: { sessions: number; working: number; detached: number }) {
  return (
    <p className="m-0 flex flex-wrap items-center gap-x-2 px-1 text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
      <span className="tabular-nums">{sessions} {sessions === 1 ? 'session' : 'sessions'}</span>
      {working > 0 ? <WorkingCount count={working} /> : null}
      {detached > 0 ? (
        <span data-sessions-detached-count className="flex shrink-0 items-center gap-1 tabular-nums">
          <Unlink aria-hidden className="size-3" />
          {detached} detached
        </span>
      ) : null}
    </p>
  )
}

function WorkingCount({ count }: { count: number }) {
  return (
    <span data-sessions-working-count className="flex shrink-0 items-center gap-1 font-[var(--weight-medium)] text-[var(--system-blue)]">
      <span aria-hidden className="size-1.5 rounded-full bg-current animate-[hundredfold-pulse_1.4s_infinite] motion-reduce:animate-none" />
      {count} working
    </span>
  )
}
