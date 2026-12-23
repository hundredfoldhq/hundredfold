/* Which sessions a parent has stopped listening to, read off the session rows themselves. Pure data: every row
 * carries what it detached from (`detachments`, as a parent) and whether the session it reports to detached from it
 * (`parentDetached`, as a child), so a tree of rows can say it without asking for each one. */

import type { Session } from '@/components/chat/session-signals'
import { DetachError, type ParentDetached, type SessionDetachment } from '@/lib/session-detach-api'

export interface Detached {
  /** ISO time the parent stopped listening. */
  at: string
  /** Updates the parent was not sent since; null when the parent's own row is not loaded to say. */
  missed: number | null
}

export interface DetachState {
  /** The session that detaches, or that detached and can re-attach. */
  parentId: string
  /** False when a session further up than the direct parent is the one that detached. */
  direct: boolean
  /** What to call that session in a sentence. */
  parentLabel: string
  detached: Detached | null
}

function detachmentsOf(session: Session): SessionDetachment[] {
  return Array.isArray(session.detachments) ? (session.detachments as SessionDetachment[]) : []
}

function parentDetachedOf(session: Session): ParentDetached | null {
  const value = session.parentDetached as ParentDetached | null | undefined
  return value && typeof value.parentSessionId === 'string' ? value : null
}

function parentIdOf(session: Session): string | null {
  const id = typeof session.parentSessionId === 'string' ? session.parentSessionId.trim() : ''
  return id && id !== session.id ? id : null
}

type ChildRecord = SessionDetachment & { parentId: string }

/**
 * Each session's detach state, for the sessions that report to one above them; a session with nothing above it has no
 * entry. A session can have been let go by its parent or by one further up, and the parent's is the one told.
 */
export function detachStates(sessions: readonly Session[]): Map<string, DetachState> {
  const titles = new Map<string, string>()
  const byChild = new Map<string, ChildRecord[]>()
  for (const session of sessions) {
    if (session.title) titles.set(session.id, session.title)
    for (const row of detachmentsOf(session)) {
      const record = { ...row, parentId: session.id }
      byChild.get(row.childSessionId)?.push(record) ?? byChild.set(row.childSessionId, [record])
    }
  }
  const states = new Map<string, DetachState>()
  for (const session of sessions) {
    const state = stateOf(session, byChild.get(session.id) ?? [], titles)
    if (state) states.set(session.id, state)
  }
  return states
}

function stateOf(session: Session, records: readonly ChildRecord[], titles: ReadonlyMap<string, string>): DetachState | null {
  const parentId = parentIdOf(session)
  const own = parentDetachedOf(session)
  if (own) {
    const record = records.find((row) => row.parentId === own.parentSessionId)
    return { parentId: own.parentSessionId, direct: true, parentLabel: 'its parent', detached: { at: own.createdAt, missed: record?.suppressed ?? null } }
  }
  const record = records.find((row) => row.parentId === parentId) ?? records[0]
  if (record) {
    const direct = record.parentId === parentId
    const parentLabel = direct ? 'its parent' : titles.get(record.parentId) ?? 'a chat above it'
    return { parentId: record.parentId, direct, parentLabel, detached: { at: record.createdAt, missed: record.suppressed } }
  }
  return parentId ? { parentId, direct: true, parentLabel: 'its parent', detached: null } : null
}

/** A time as the notices and tooltips write it. */
export function detachedWhen(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? iso : date.toLocaleString()
}

/** The whole of it in a sentence or two, for a tooltip: when, and what the parent was not told. */
export function detachedSentence({ detached, parentLabel }: Pick<DetachState, 'parentLabel'> & { detached: Detached }): string {
  const since = `Detached ${detachedWhen(detached.at)}.`
  if (!detached.missed) return since
  return `${since} ${detached.missed} ${detached.missed === 1 ? 'update was' : 'updates were'} not sent to ${parentLabel}.`
}

const listed = (items: readonly string[]): string => (items.length < 2 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`)

/** Why a detach or re-attach did not happen, said to the person who pressed it. The gateway words its refusals for the session that asks. */
export function detachRefusal(error: unknown, detach: boolean): string {
  const verb = detach ? "Can't detach" : "Can't re-attach"
  if (error instanceof DetachError) {
    if (error.blockingTodos.length > 0) return `${verb}: its parent is waiting on ${listed(error.blockingTodos)} and would never hear it finish.`
    if (error.status === 404) return `${verb}: it no longer reports to its parent.`
  }
  return `${verb}: ${error instanceof Error && error.message ? error.message : 'the request failed'}`
}
