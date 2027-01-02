
import { announceFeaturesChanged } from '@/hooks/use-features'
import { useEffect, useRef } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useGateway } from '@/hooks/use-gateway'
import { queryKeys, TODO_WRITE_KEY } from '@/lib/query-keys'
import { forgetTodoPreview } from '@/lib/todo-preview'
import { noteGone } from '@/lib/kept-answer'
import { HUMAN_NOTES_KEY, HUMAN_SEARCH_KEY } from '@/routes/notes/people'
import { refreshKeptOut } from '@/routes/notes/take-on/api'
import { GLOBAL_SEARCH_KEY } from '@/components/global-search/use-global-search'
import type { GlobalSearchWire } from '@/lib/search-api'
import type { HumanNote } from '@/routes/notes/types'
import { refreshMemory } from '@/lib/memory-refresh'
import { detachReadsNaming, dropFromChildren } from '@/lib/session-detach-cache'
import { patchSessionTagStatus, refreshSessionTagOn } from '@/lib/session-tag-query'
import { patchSessionBackgroundActivity, removeFromSessionsCache } from '@/hooks/use-sessions'
import { mergeTodoIntoCaches } from '@/routes/todos/todo-edit-request'
import type { BackgroundActivity, SessionsResponse } from '@/lib/api'
import { presentCalendarNotice, type CalendarNotice } from '@/platform/notices'
import { GATEWAY_EVENTS, type GatewayEvent } from '@hundredfold/gateway-events'

/** A notification for this person's calendar changes nothing a read holds; it is only shown. */
function presentNotice(value: unknown): void {
  const notice = value as Partial<CalendarNotice> | null
  if (!notice || typeof notice.title !== 'string' || typeof notice.body !== 'string' || typeof notice.key !== 'string') return
  void presentCalendarNotice({ kind: String(notice.kind), title: notice.title, body: notice.body, key: notice.key, at: String(notice.at) })
}

/** The company mutation event: a Todo, a sprint the Todos embed, or a department. */
function handleCompanyChanged(
  qc: ReturnType<typeof useQueryClient>,
  p: Record<string, unknown>,
  pending: Set<string>,
): void {
  const entity = typeof p.entity === 'string' ? p.entity : ''
  const id = typeof p.id === 'string' ? p.id : ''
  if (entity === 'todo') {
    // Apply the safe version-aware patch synchronously; an older event can never
    // overwrite a newer cached revision. The patch alone cannot insert a created
    // Todo or prove that it still belongs under the board's other filters, so
    // every todo event ALSO schedules the debounced reconciliation pass.
    const value = p.value
    if (value && typeof value === 'object' && !Array.isArray(value) && typeof (value as { id?: unknown }).id === 'string') {
      mergeTodoIntoCaches(qc, value as { id: string; version?: number })
    }
    pending.add('todos')
    if (id) pending.add(`todo:${id}`)
  }
  if (entity === 'sprint') {
    // Every Todo row and detail embeds its sprint's name and status, and a move
    // changes a whole tree's rows: refetch the lists and every open detail.
    pending.add('todos')
    pending.add('todo-details')
  }
  // A calendar's own writes: its reads for that owner, and for whoever asked for their own.
  if (entity === 'calendar' && p.kind === 'notice') presentNotice(p.notice)
  else if (entity === 'calendar') pending.add(`calendar:${typeof p.owner === 'string' ? p.owner : ''}`)
  // Which account is the operator's decides which jobs and hooks are kept from the operator's notes.
  if (entity === 'calendar' && p.kind === 'account') pending.add('kept-out')
  // An entry written, changed or gone, by an agent or by anyone: the page reads what it shows again. A frame names no
  // text, and one with no id stands for many entries, so nothing is patched from it.
  if (entity === 'memory') pending.add('memory')
  // A project made, renamed or archived: the switcher and the filter read the list, and every Todo row names its project.
  if (entity === 'project') {
    pending.add('projects')
    pending.add('todos')
    pending.add('todo-details')
    // So does every memory row filed under one.
    pending.add('memory')
  }
  // A department's definition or scope: the board switcher, the org tree and the panel all read it. Its private
  // setting and who is on it decide which Todos the viewer reads, so the Todo reads are refetched too.
  if (entity === 'department') {
    pending.add('projects')
    pending.add('departments')
    // Each department is a memory store, and who may read it follows its setting.
    pending.add('memory-access')
    pending.add('todos')
    pending.add('todo-details')
  }
  // Loss recovery for the invoking transcript; normal session:delta stays the
  // surgical live path when the session is streaming.
  if (typeof p.sessionId === 'string' && p.sessionId) {
    qc.invalidateQueries({ queryKey: queryKeys.sessions.detail(p.sessionId) })
    qc.invalidateQueries({ queryKey: queryKeys.sessions.transcript(p.sessionId) })
  }
}

/** The reads of one owner's calendar. A read that named no owner may be that one's, so it is read again too. */
function invalidateCalendar(qc: ReturnType<typeof useQueryClient>, owner: string): void {
  void qc.invalidateQueries({
    queryKey: ['work-items', 'calendar'],
    predicate: (query) => owner === '' || query.queryKey[2] === owner || query.queryKey[2] === null,
  })
  // An open Todo says whether and when it is planned, which the calendar's change may have moved: its page reads that again.
  void qc.invalidateQueries({ queryKey: ['work-item'], predicate: (query) => query.queryKey[2] === 'schedule' })
}

/** What a search is showing, without a note its reader has lost. */
const withoutNote = (found: GlobalSearchWire | undefined, note: unknown): GlobalSearchWire | undefined =>
  found && { ...found, results: found.results.filter((one) => one.kind !== 'note' || one.id !== note) }

/** The clients that owe the people's notes one more read, once the read that is out has come back. */
const readsOwed = new WeakSet<ReturnType<typeof useQueryClient>>()

/**
 * Reads the people's notes again after a change to one. A read already out is let finish, since changes can come faster
 * than a slow line answers and starting over at each would never show the list, and is followed by one more, as what it
 * brings may be from before the change. A note that has gone does not wait: a read from before that could name it.
 */
function readNotesAgain(qc: ReturnType<typeof useQueryClient>, gone: boolean): void {
  const notes = { queryKey: HUMAN_NOTES_KEY }
  if (gone) {
    // A first read still out may have been answered before this change, and would be kept as fresh: it is asked again.
    void qc.cancelQueries({ ...notes, predicate: (query) => query.state.data === undefined })
    return void qc.invalidateQueries(notes)
  }
  if (!qc.isFetching(notes)) return void qc.invalidateQueries(notes)
  if (readsOwed.has(qc)) return
  readsOwed.add(qc)
  const unsubscribe = qc.getQueryCache().subscribe(() => {
    if (qc.isFetching(notes)) return
    unsubscribe()
    readsOwed.delete(qc)
    void qc.invalidateQueries(notes)
  })
}

/**
 * Subscribes to WebSocket events and invalidates React Query caches.
 * Mount once at app root (in client-providers.tsx).
 */
export function useQueryInvalidation() {
  const qc = useQueryClient()
  const { subscribe, connectionSeq } = useGateway()
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const maxTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const pendingRef = useRef<Set<string>>(new Set())
  const scheduleFlushRef = useRef<() => void>(() => {})
  const previousConnectionSeqRef = useRef(connectionSeq)

  useEffect(() => {
    function clearTimers() {
      if (timerRef.current) clearTimeout(timerRef.current)
      if (maxTimerRef.current) clearTimeout(maxTimerRef.current)
      timerRef.current = null
      maxTimerRef.current = null
    }

    function flush() {
      clearTimers()
      // A Todo mutation (drag commit, editor save, status change) holds an
      // optimistic view of the todo caches — a refetch landing mid-flight could
      // clobber it. Defer ONLY the todo keys and retry after the next quiet
      // window; every other category flushes now.
      const deferTodos = qc.isMutating({ mutationKey: TODO_WRITE_KEY }) > 0
      const kept = new Set<string>()
      for (const key of pendingRef.current) {
        if (key === 'todos' || key === 'todo-details' || key.startsWith('todo:')) {
          if (deferTodos) {
            kept.add(key)
          } else if (key === 'todos') {
            qc.invalidateQueries({ queryKey: ['work-items'] })
            qc.invalidateQueries({ queryKey: ['work-item-tree'] })
            qc.invalidateQueries({ queryKey: ['departments'] })
          } else if (key === 'todo-details') {
            qc.invalidateQueries({ queryKey: ['work-item'] })
          } else {
            const id = key.slice('todo:'.length)
            qc.invalidateQueries({ queryKey: ['work-item', id] })
            qc.invalidateQueries({ queryKey: ['work-item-comments', id] })
            qc.invalidateQueries({ queryKey: ['work-item-attachments', id] })
            // The sessions tree and its Dispatch verdict (held, done) follow the Todo's own state.
            qc.invalidateQueries({ queryKey: ['work-item-sessions', id] })
            // Mention previews are served from a batch cache outside React
            // Query, so the query key alone would refetch straight back out of
            // it. Dropping the id there is what makes the refetch reach the
            // gateway; every other Todo's preview is left as it was.
            forgetTodoPreview(id)
            qc.invalidateQueries({ queryKey: ['work-item-preview', id] })
          }
          continue
        }
        if (key.startsWith('calendar:')) {
          invalidateCalendar(qc, key.slice('calendar:'.length))
          continue
        }
        if (key.startsWith('session-detach:')) {
          qc.invalidateQueries({ queryKey: queryKeys.sessionDetach(key.slice('session-detach:'.length)) })
          continue
        }
        if (key.startsWith('cron-run:')) {
          const jobId = key.slice('cron-run:'.length)
          qc.invalidateQueries({ queryKey: ['cron-runs', jobId] })
          qc.invalidateQueries({ queryKey: queryKeys.cron.all })
          qc.invalidateQueries({ queryKey: queryKeys.cron.jobs })
          continue
        }
        switch (key) {
          case 'sessions':
            qc.invalidateQueries({ queryKey: queryKeys.sessions.all })
            // What a status waits on follows the same changes; only an open popup is fetching.
            qc.invalidateQueries({ queryKey: queryKeys.sessionWaitsAll })
            break
          case 'session-waits':
            // 'sessions' in the same flush has already asked for it.
            if (!pendingRef.current.has('sessions')) qc.invalidateQueries({ queryKey: queryKeys.sessionWaitsAll })
            break
          case 'work-item-sessions':
            qc.invalidateQueries({ queryKey: ['work-item-sessions'] })
            break
          case 'cron':
            // The cron routes query a raw ['cron-jobs'] key that ['cron'] does
            // not prefix-match, so the visible list needs its own invalidation.
            qc.invalidateQueries({ queryKey: queryKeys.cron.all })
            qc.invalidateQueries({ queryKey: queryKeys.cron.jobs })
            break
          case 'skills':
            qc.invalidateQueries({ queryKey: queryKeys.skills.all })
            break
          case 'org':
            qc.invalidateQueries({ queryKey: queryKeys.org.all })
            // A department's members come from the roster, so an org change stales them too.
            qc.invalidateQueries({ queryKey: ['departments'] })
            break
          case 'projects':
            qc.invalidateQueries({ queryKey: ['projects'] })
            break
          case 'departments':
            qc.invalidateQueries({ queryKey: ['departments'] })
            break
          case 'kept-out':
            refreshKeptOut(qc)
            break
          case 'memory':
            // 'memory-access' in the same flush reads everything this would.
            if (!pendingRef.current.has('memory-access')) refreshMemory(qc)
            break
          case 'memory-access':
            refreshMemory(qc, true)
            break
          case 'engines':
            qc.invalidateQueries({ queryKey: queryKeys.engines.all })
            break
          case 'config':
            qc.invalidateQueries({ queryKey: queryKeys.config })
            break
          case 'status':
            qc.invalidateQueries({ queryKey: queryKeys.status })
            break
          case 'hooks':
            // The hook list, the run log and an open run's detail all follow a run.
            qc.invalidateQueries({ queryKey: queryKeys.hooks.all })
            break
        }
      }
      pendingRef.current = kept
      if (kept.size > 0) scheduleFlush()
    }

    function scheduleFlush() {
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = setTimeout(flush, 1000)
      if (!maxTimerRef.current) maxTimerRef.current = setTimeout(flush, 2000)
    }

    scheduleFlushRef.current = scheduleFlush
    const unsub = subscribe((frame: GatewayEvent) => {
      const { event, payload } = frame
      const p = payload as Record<string, unknown> | undefined
      // A `~` chip that names this session, if one is on screen; nothing else refetches for it.
      refreshSessionTagOn(qc, event, p?.sessionId)

      // A grant on some host was asked for, started or ended. The Work page reads again; nothing else holds grants.
      if (event === 'work-grants:changed') {
        void qc.invalidateQueries({ queryKey: queryKeys.workGrants.all })
        return
      }

      switch (event) {
        case 'pins:changed':
          qc.invalidateQueries({ queryKey: queryKeys.pins })
          return
        case 'notes:changed':
          qc.invalidateQueries({ queryKey: queryKeys.notes.all })
          if (typeof p?.path === 'string' && p.path) {
            qc.invalidateQueries({ queryKey: queryKeys.notes.document(p.path) })
          }
          return
        case 'human-notes:changed':
          // Lost, or deleted: its title leaves memory now, not when the list has been read again.
          if (p?.action === 'gone') {
            const without = (notes: HumanNote[] | undefined) => notes?.filter((note) => note.id !== p.id)
            qc.setQueryData<HumanNote[]>(HUMAN_NOTES_KEY, without)
            qc.setQueriesData<HumanNote[]>({ queryKey: HUMAN_SEARCH_KEY }, without)
            noteGone(p.id)
          }
          readNotesAgain(qc, p?.action === 'gone')
          // A search that is showing can name it, and may now find other words in it.
          if (p?.action === 'gone') qc.setQueriesData<GlobalSearchWire>({ queryKey: GLOBAL_SEARCH_KEY }, (found) => withoutNote(found, p.id))
          void qc.invalidateQueries({ queryKey: GLOBAL_SEARCH_KEY })
          return
        case 'session:started':
        case 'session:created':
          // A freshly created session (e.g. a delegated child) joins the same
          // list/linked-Todo caches as a started one.
          pendingRef.current.add('sessions')
          pendingRef.current.add('work-item-sessions')
          break
        case 'company:changed':
          if (p) handleCompanyChanged(qc, p, pendingRef.current)
          break
        case 'session:terminal-wait':
        case 'session:updated':
          pendingRef.current.add('sessions')
          pendingRef.current.add('work-item-sessions')
          if (p?.sessionId) {
            qc.invalidateQueries({ queryKey: queryKeys.sessions.detail(p.sessionId as string) })
            // A detach is told this way too. Only a chat on screen that names the session reads its children again.
            for (const chat of detachReadsNaming(qc, p.sessionId as string)) pendingRef.current.add(`session-detach:${chat}`)
          }
          break
        case GATEWAY_EVENTS.scheduledMessagesUpdated:
          // The context inspector lists the pending sends beside the strip's own list: both read again.
          if (p?.sessionId) qc.invalidateQueries({ queryKey: queryKeys.sessions.inspector(p.sessionId as string) })
          return
        case 'session:compacted':
          // The session's context size just changed under any figure a view cached.
          if (p?.sessionId) {
            qc.invalidateQueries({ queryKey: queryKeys.sessions.contextUsage(p.sessionId as string) })
          }
          return
        case 'session:archived':
          // The gateway archived it on its own (a Todo finished): leave the merged list now, as after a manual archive.
          if (p?.sessionId) {
            removeFromSessionsCache(qc, [p.sessionId as string])
            for (const chat of detachReadsNaming(qc, p.sessionId as string)) pendingRef.current.add(`session-detach:${chat}`)
          }
          pendingRef.current.add('sessions')
          pendingRef.current.add('work-item-sessions')
          break
        case 'session:deleted':
          // Drop it from the merged list now; merge-on-refetch would otherwise
          // keep it as a previously-loaded extra.
          if (p?.sessionId) {
            removeFromSessionsCache(qc, [p.sessionId as string])
            dropFromChildren(qc, [p.sessionId as string])
          }
          pendingRef.current.add('sessions')
          pendingRef.current.add('work-item-sessions')
          if (p?.sessionId) {
            qc.invalidateQueries({ queryKey: queryKeys.sessions.detail(p.sessionId as string) })
          }
          break
        case 'session:background':
          // Surgical cache patch only — no invalidation/refetch storm. These
          // fire on every background-activity change (including cleared=null).
          // A delegated child is the exception: its runtime state contributes
          // to transitive parent summaries, so refresh the session collection
          // after the existing debounce. Top-level sessions stay patch-only.
          if (p?.sessionId) {
            const cached = qc.getQueryData<SessionsResponse>(queryKeys.sessions.all)
            const changedSession = cached?.sessions.find((session) => session.id === p.sessionId)
            const hasParent = typeof changedSession?.parentSessionId === 'string' && changedSession.parentSessionId.length > 0
            patchSessionBackgroundActivity(
              qc,
              p.sessionId as string,
              (p.backgroundActivity as BackgroundActivity | null) ?? null,
              typeof p.transportState === 'string' ? p.transportState : undefined,
              typeof p.status === 'string' ? p.status : undefined,
            )
            patchSessionTagStatus(qc, p.sessionId as string, typeof p.status === 'string' ? p.status : undefined)
            // The Todo page's session tree names what a finished turn is still
            // waiting on, so it follows this activity too. Only a tree that is
            // on screen asks for it, which keeps the no-storm rule above.
            const treeOpen = qc.getQueryCache().findAll({ queryKey: ['work-item-sessions'], type: 'active' }).length > 0
            if (treeOpen) pendingRef.current.add('work-item-sessions')
            // The "waiting on" popup lists this session's monitors and tasks, which the
            // session patch above does not carry. Same rule: only a popup that is open asks.
            const waitsOpen = qc.getQueryCache().findAll({ queryKey: queryKeys.sessionWaitsAll, type: 'active' }).length > 0
            if (waitsOpen) pendingRef.current.add('session-waits')
            if (hasParent) pendingRef.current.add('sessions')
            if (hasParent || treeOpen || waitsOpen) break
          }
          return
        case 'session:completed':
        case GATEWAY_EVENTS.sessionStopped:
          pendingRef.current.add('sessions')
          pendingRef.current.add('work-item-sessions')
          if (p?.sessionId) {
            qc.invalidateQueries({ queryKey: queryKeys.sessions.detail(p.sessionId as string) })
          }
          break
        case 'cron:reloaded':
          pendingRef.current.add('cron')
          pendingRef.current.add('kept-out')
          break
        case GATEWAY_EVENTS.cronRunFinished:
          pendingRef.current.add(`cron-run:${payload.jobId}`)
          break
        case 'skills:changed':
          pendingRef.current.add('skills')
          break
        case 'org:changed':
          // A turn (e.g. the onboarding genie hatching an employee) rewrote org/.
          // Refetch the org/employee list so the new employee shows in the sidebar
          // live, without a manual page refresh.
          pendingRef.current.add('org')
          break
        case 'config:reloaded':
          announceFeaturesChanged()
          pendingRef.current.add('config')
          pendingRef.current.add('engines')
          pendingRef.current.add('status')
          // Hooks live in config.yaml: an edit or an enabled toggle changes the list.
          pendingRef.current.add('hooks')
          pendingRef.current.add('kept-out')
          break
        case GATEWAY_EVENTS.hooksRun:
          pendingRef.current.add('hooks')
          break
        case 'engines:updated':
          pendingRef.current.add('engines')
          break
        default:
          return // No invalidation for unknown events
      }

      // Trailing quiet-window debounce with a hard ceiling: sustained gateway
      // traffic still reconciles pending caches every two seconds.
      scheduleFlush()
    })

    return () => {
      unsub()
      clearTimers()
      if (scheduleFlushRef.current === scheduleFlush) scheduleFlushRef.current = () => {}
    }
  }, [subscribe, qc])

  useEffect(() => {
    if (connectionSeq === previousConnectionSeqRef.current) return
    previousConnectionSeqRef.current = connectionSeq
    pendingRef.current.add('todos')
    // A project made, renamed or archived while the socket was down sent no event this tab heard.
    pendingRef.current.add('projects')
    pendingRef.current.add('memory')
    qc.invalidateQueries({ queryKey: queryKeys.sessions.all })
    qc.invalidateQueries({ queryKey: queryKeys.workGrants.all })
    // Who can read a note, and which notes there are.
    qc.invalidateQueries({ queryKey: HUMAN_NOTES_KEY })
    qc.invalidateQueries({ queryKey: GLOBAL_SEARCH_KEY })
    refreshKeptOut(qc)
    scheduleFlushRef.current()
  }, [connectionSeq, qc])
}
