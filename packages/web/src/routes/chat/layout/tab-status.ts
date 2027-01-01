import { getSessionActivity, hasBackgroundActivity, isRecentError, type Session } from '@/components/chat/session-signals'
import { isSessionWaiting } from '@/lib/session-waiting'

/**
 * A chat tab's state (FR-055), read from the same session record the chat sidebar paints its dot from, so
 * the two never disagree and nothing new is polled. Running, waiting and failed are one activity; the
 * queue depth and the unread count sit beside it, since a running chat can have messages queued behind
 * it and an unread reply can sit on a failed one. Every state is said in words as well as drawn
 * (`tabAccessibleName`), so none of them is colour alone.
 */

export type TabActivity = 'running' | 'waiting' | 'failed' | null

export interface TabStatus {
  activity: TabActivity
  /** Messages waiting behind the session's turn (the queued bar's count). */
  queued: number
  /** Replies that finished while the tab was not in front (tab-unread.ts). */
  unread: number
}

export const QUIET_TAB_STATUS: TabStatus = { activity: null, queued: 0, unread: 0 }

function activityOf(session: Session, now: number): TabActivity {
  if (session.status === 'running' || hasBackgroundActivity(session)) return 'running'
  if (isSessionWaiting(session.status)) return 'waiting'
  return isRecentError(session.status, getSessionActivity(session), now) ? 'failed' : null
}

export function tabStatusOf(session: Session | undefined, unread: number, now: number = Date.now()): TabStatus {
  if (!session) return { ...QUIET_TAB_STATUS, unread }
  const queued = typeof session.queueDepth === 'number' && session.queueDepth > 0 ? session.queueDepth : 0
  return { activity: activityOf(session, now), queued, unread }
}

/** The words a tab's state adds to its name: its activity, then what is queued, then what is unread. */
export function tabStatusPhrases(status: TabStatus): string[] {
  return [
    ...(status.activity ? [status.activity] : []),
    ...(status.queued > 0 ? [`${status.queued} queued`] : []),
    ...(status.unread > 0 ? [`${status.unread} unread`] : []),
  ]
}

export interface TabNameExtras {
  voice?: boolean
  pinned?: boolean
  preview?: boolean
  /** The Todo whose group the tab is drawn in. */
  group?: string | null
}

/** A tab's accessible name: its title, then every state it is drawn in, as a screen reader should hear it. */
export function tabAccessibleName(title: string, status: TabStatus, extras: TabNameExtras = {}): string {
  return [
    title,
    ...(extras.voice ? ['in voice mode'] : []),
    ...tabStatusPhrases(status),
    ...(extras.pinned ? ['pinned'] : []),
    ...(extras.preview ? ['preview'] : []),
    ...(extras.group ? [`in ${extras.group}`] : []),
  ].join(', ')
}
