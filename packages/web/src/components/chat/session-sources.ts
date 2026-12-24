import type { Session } from '@/components/chat/session-signals'

/** Sources the sidebar renders (others, e.g. slack/telegram, are shown elsewhere). */
// `talk` covers stored rows: the assistant that wrote them is gone, the chats still open as web chats.
export function isVisibleSource(s: Pick<Session, 'source'>): boolean {
  return s.source === 'web' || s.source === 'terminal' || s.source === 'talk' || s.source === 'cron' || s.source === 'workflow' || s.source === 'app' || s.source === 'plugin' || s.source === 'whatsapp' || s.source === 'discord' || !s.source
}

/** Whether the page may open this chat on its own. An app's sessions are listed, but they start and are put away when the
 *  app likes: only the reader opens one. */
export function opensByItself(s: Pick<Session, 'source'>): boolean {
  return s.source !== 'app'
}

/** The order the sidebar lists chats in, newest first. */
export function compareByRecency(a: Pick<Session, 'lastActivity' | 'createdAt'>, b: Pick<Session, 'lastActivity' | 'createdAt'>): number {
  return (b.lastActivity || b.createdAt || '').localeCompare(a.lastActivity || a.createdAt || '')
}

/** The newest chat the sidebar would list and the page may open, which is the one a fresh load of the bare route opens. */
export function newestVisibleSessionId(rows: readonly Record<string, unknown>[] | undefined): string | null {
  const visible = ((rows ?? []) as unknown as Session[]).filter((session) => isVisibleSource(session) && opensByItself(session))
  return [...visible].sort(compareByRecency)[0]?.id ?? null
}
