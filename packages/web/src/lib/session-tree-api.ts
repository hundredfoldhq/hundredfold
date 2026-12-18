import { get, type BackgroundActivity, type DelegatedActivity } from "./api"

/**
 * The tree a Todo caused, as the gateway serves it.
 *
 * These types live outside `lib/api.ts` to keep that file from growing further.
 * They mirror `packages/hundredfold/src/sessions/session-tree.ts` — change both.
 *
 * `LinkedSessionWire` is deliberately left alone: `parentSessionId`,
 * `workItemId` and `workItemRole` already arrive on it through its index
 * signature (the gateway spreads the whole session), and nothing reads them off
 * the flat shape — the tree carries its own.
 */

/** One session in the tree. */
export interface SessionTreeNodeWire {
  id: string
  employee: string | null
  status: string | null
  title: string | null
  role: "execute" | "review" | "consult"
  workItemId: string | null
  isRootLink: boolean
  archived: boolean
  /** The department a scoped employee's session is bound to; null for every other session. */
  scopeDepartment?: string | null
  /** The same post-settle activity the session list carries, so the row can
   *  say what a finished turn is still waiting on the way the chat does. */
  backgroundActivity: BackgroundActivity | null
  delegatedActivity: DelegatedActivity | null
  /** Set on the node whose children the depth or count bound withheld, so the
   *  operator is told rather than shown a short tree. */
  truncated: { reason: "depth" | "count" } | null
  children: SessionTreeNodeWire[]
}

/** Identity for a session id the Todo names, in the tree or not — the session
 *  that MINTED a Todo need not be linked to it, and the rail still has to show
 *  a name instead of a raw id. */
export interface SessionDirectoryEntryWire {
  id: string
  employee: string | null
  status: string | null
  title: string | null
  archived: boolean
  missing: boolean
}

/** Why Dispatch would refuse right now, or that it would not. `code` is one `POST /dispatch` answers with. */
export type TodoDispatchWire =
  | { allowed: true }
  | { allowed: false; code: string; sessionId?: string; reason: string }

/** A root the operator detached from the Todo: expanded like any root, plus who and when. */
export interface DetachedRootWire {
  node: SessionTreeNodeWire
  detachment: { createdAt: string; createdBy: string; stopped: boolean; role: "execute" | "review" | "consult" }
}

export interface SessionTreeWire {
  roots: SessionTreeNodeWire[]
  /** Roots with an open detachment from this Todo. Not in `roots`, not in `totals`. */
  detached: DetachedRootWire[]
  /** The gateway's own answer to "would Dispatch start now"; the rail renders this, not a guess. */
  dispatch: TodoDispatchWire
  directory: Record<string, SessionDirectoryEntryWire>
  truncated: { depth: boolean; count: boolean }
  totals: { nodes: number; live: number }
  /** Client-side: when the request that brought this tree started (ms), to date its `dispatch` against the Todo's own. */
  fetchedAt?: number
}

/** One call for the whole tree. The per-node route (`/api/sessions/:id/children`)
 *  exists, but walking with it is a round trip per node with no bound on depth. */
export async function getWorkItemSessionTree(id: string): Promise<SessionTreeWire> {
  const fetchedAt = Date.now()
  return { ...(await get<SessionTreeWire>(`/api/work-items/${encodeURIComponent(id)}/sessions?tree=1`)), fetchedAt }
}

/** The query key. It begins with `work-item-sessions` on purpose: the gateway
 *  event handler already invalidates that PREFIX on session created/updated/
 *  deleted (`hooks/use-query-invalidation.ts`), so the tree follows a delegation
 *  made while the page is open without any new signalling. */
export function sessionTreeQueryKey(todoId: string): [string, string, string] {
  return ["work-item-sessions", todoId, "tree"]
}

/** The `session:` prefix a Todo's `createdBy`, comment authors and audit actors
 *  carry. Anything else is not a session reference. */
export function sessionIdFromActor(actor: string | null | undefined): string | null {
  if (typeof actor !== "string" || !actor.startsWith("session:")) return null
  return actor.slice("session:".length).trim() || null
}
