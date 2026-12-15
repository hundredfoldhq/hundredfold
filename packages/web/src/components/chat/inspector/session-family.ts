/* The sessions a chat's inspector draws as a tree: the chat's own family, cut from the loaded session list.
 * Pure data, so the awkward shapes the live list can take (a parent that is not loaded, a loop) are testable
 * without rendering. The loaded list is a bounded page and nothing on the wire stops a bad `parentSessionId`,
 * so every walk here is iterative and stops on a repeat. */

import { buildSessionForest, type SessionTreeNode } from '@/components/chat/session-tree'
import type { Session } from '@/components/chat/session-signals'

/** `whole`: the tree of the top-most session the chat sits under. `children`: only what hangs below the chat itself. */
export type SessionsScope = 'whole' | 'children'

function parentOf(session: Session): string | null {
  const parent = session.parentSessionId
  if (typeof parent !== 'string') return null
  const trimmed = parent.trim()
  return trimmed.length > 0 ? trimmed : null
}

/** Whether the session has a live turn now. A session that only waits on work delegated below it is not working itself: the session doing that work is, and is the one to find in the tree. */
export function isSessionWorking(session: Session): boolean {
  return session.status === 'running'
}

/** The top-most loaded ancestor of `id` (`id` itself when it has no loaded parent). A loop ends at the first repeat. */
export function rootAncestorId(byId: ReadonlyMap<string, Session>, id: string): string {
  const seen = new Set<string>([id])
  let current = id
  for (;;) {
    const parent = parentOf(byId.get(current)!)
    if (!parent || !byId.has(parent) || seen.has(parent)) return current
    seen.add(parent)
    current = parent
  }
}

/** `id` and every loaded session below it, at any depth. */
export function subtreeIds(sessions: readonly Session[], id: string): Set<string> {
  const childrenOf = new Map<string, string[]>()
  for (const session of sessions) {
    const parent = parentOf(session)
    if (!parent || parent === session.id) continue
    const siblings = childrenOf.get(parent)
    if (siblings) siblings.push(session.id)
    else childrenOf.set(parent, [session.id])
  }
  const found = new Set<string>([id])
  const stack = [id]
  while (stack.length > 0) {
    for (const child of childrenOf.get(stack.pop()!) ?? []) {
      if (found.has(child)) continue
      found.add(child)
      stack.push(child)
    }
  }
  return found
}

export interface SessionFamily {
  /** The tree to draw, depth-first from these roots. Empty when `currentId` is not in `sessions`. */
  roots: SessionTreeNode[]
  /** Every session in the tree that is working now. */
  working: Set<string>
  /** How many sessions the tree holds. */
  size: number
}

/** The tree around `currentId` for `scope`, over the sessions loaded so far. */
export function sessionFamily(sessions: readonly Session[], currentId: string, scope: SessionsScope): SessionFamily {
  const byId = new Map<string, Session>()
  for (const session of sessions) if (!byId.has(session.id)) byId.set(session.id, session)
  if (!byId.has(currentId)) return { roots: [], working: new Set(), size: 0 }
  const top = scope === 'whole' ? rootAncestorId(byId, currentId) : currentId
  const members = [...subtreeIds([...byId.values()], top)].map((id) => byId.get(id)!)
  return {
    roots: buildSessionForest(members),
    working: new Set(members.filter(isSessionWorking).map((session) => session.id)),
    size: members.length,
  }
}
