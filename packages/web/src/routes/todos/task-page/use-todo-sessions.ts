import { useQuery } from "@tanstack/react-query"
import { api, type LinkedSessionWire } from "@/lib/api"
import { isSessionWaiting } from "@/lib/session-waiting"
import { getWorkItemSessionTree, sessionTreeQueryKey, type SessionTreeWire } from "@/lib/session-tree-api"

/**
 * Everything the Todo page knows about the sessions working it.
 *
 * Lifted out of task-page.tsx, which sits on its recorded size budget. Both
 * queries key off `work-item-sessions`, which is the point: the gateway event
 * handler invalidates that PREFIX on session created/updated/deleted, so a
 * delegation made while the page is open reaches the tree with no new
 * signalling (`hooks/use-query-invalidation.ts`).
 */

const LIVE_SESSION_STATES = new Set(["running", "waiting"])

export interface TodoSessions {
  sessions: LinkedSessionWire[] | undefined
  tree: SessionTreeWire | undefined
  /** The tree is on its way: whether a session has worked on the Todo is not known yet. */
  treePending: boolean
  hasLiveSession: boolean
  /** The session to offer in the rail. The live Todo Dispatcher wins because it
   *  is the durable thread for the Todo, but any linked session is reachable —
   *  a Todo worked by another employee used to offer nothing to click. */
  railSession: LinkedSessionWire | undefined
  /** The assignee's session when it is idle between turns on an executing Todo:
   *  the case the gateway refuses Dispatch for, so the rail offers a way to
   *  resume it instead. */
  idleSession: LinkedSessionWire | undefined
}

/** A session a mention started to answer a question: it is not working the Todo.
 *  The gateway's own Dispatch, reconciler and recovery already ignore it. */
function isConsult(session: LinkedSessionWire): boolean {
  return session.workItemRole === "consult"
}

/**
 * Which linked session the rail offers.
 *
 * It used to be "the live todo-dispatcher, or nothing", so a Todo worked by any
 * other employee — or one whose dispatcher had finished — offered nothing to
 * click. The dispatcher still wins when it is live, because it is the durable
 * thread for the Todo; past that, any live session beats a finished one, and a
 * finished one is still worth reaching (an audit reads the attempt that ended).
 * A consulted session never outranks one that is working the Todo; it is offered
 * only when it is the sole kind there is.
 */
export function pickRailSession(sessions: readonly LinkedSessionWire[]): LinkedSessionWire | undefined {
  const working = sessions.filter((s) => !isConsult(s))
  const pool = working.length > 0 ? working : sessions
  const live = pool.filter((s) => LIVE_SESSION_STATES.has(s.status ?? ""))
  return live.find((s) => s.employee === "todo-dispatcher") ?? live[0] ?? pool[0]
}

/**
 * The assignee's session that is working an `executing` Todo between turns, as
 * the gateway's Dispatch check sees it: the newest execution attempt (the
 * Dispatcher routes and never works, a review or consult is not the producer),
 * idle, the assignee's own, and still able to take a message. One the operator
 * stopped keeps `idle` but takes no message, so it does not count and Dispatch
 * is the way to start the Todo again. A live worker means Dispatch is already
 * hidden, so there is nothing to offer instead.
 */
export function idleBetweenTurnsSession(
  item: { status: string; assignee?: string | null },
  sessions: readonly LinkedSessionWire[],
): LinkedSessionWire | undefined {
  if (item.status !== "executing" || !item.assignee) return undefined
  const attempts = sessions.filter((s) => (s.workItemRole ?? "execute") === "execute" && s.source !== "workflow" && s.employee !== "todo-dispatcher")
  if (attempts.some((s) => LIVE_SESSION_STATES.has(s.status ?? ""))) return undefined
  const newest = attempts[0]
  return newest?.employee === item.assignee && takesMessage(newest) ? newest : undefined
}

/** An idle session that can still be messaged: not stopped on purpose, not archived. */
function takesMessage(session: LinkedSessionWire): boolean {
  return session.status === "idle" && !session.stopped && !session.archivedAt
    && !String(session.sessionKey ?? "").startsWith("archived:")
}

/** Whether anything is working the Todo right now, for the elapsed-time clock.
 *  Dispatch does not read this: the gateway answers that (`tree.dispatch`). A
 *  consulted session answering a question does not count. */
export function hasLiveWorker(sessions: readonly LinkedSessionWire[]): boolean {
  return sessions.some((s) => !isConsult(s) && LIVE_SESSION_STATES.has(s.status ?? ""))
}

/** Whether the only work in flight is paused. Every non-consult worker is
 *  `waiting` and none is `running` (a consulted session answering a question
 *  never counts either way). Such a Todo has a live worker, but the elapsed time is time spent waiting. */
export function hasOnlyWaitingWorkers(sessions: readonly LinkedSessionWire[]): boolean {
  const workers = sessions.filter((s) => !isConsult(s))
  return hasLiveWorker(sessions) && !workers.some((s) => s.status === "running") && workers.some((s) => isSessionWaiting(s.status))
}

export function useTodoSessions(id: string | null | undefined, item?: { status: string; assignee?: string | null }): TodoSessions {
  const { data: sessions } = useQuery({
    queryKey: ["work-item-sessions", id ?? ""],
    queryFn: () => api.listWorkItemSessions(id!),
    enabled: !!id,
    staleTime: 10_000,
  })
  const { data: tree, isPending: treePending } = useQuery({
    // One key for every reader of a Todo's tree (the comment composer's session picker shares it), so opening a Todo reads
    // it once. Whom the Todo is given to still moves the Dispatch verdict, but that verdict now rides on the Todo itself
    // (`freshestDispatch`), so the tree is not read again for it.
    queryKey: sessionTreeQueryKey(id ?? ""),
    queryFn: () => getWorkItemSessionTree(id!),
    enabled: !!id,
    staleTime: 10_000,
  })
  const all = sessions ?? []
  return {
    sessions,
    tree,
    treePending,
    hasLiveSession: hasLiveWorker(all),
    railSession: pickRailSession(all),
    idleSession: item ? idleBetweenTurnsSession(item, all) : undefined,
  }
}
