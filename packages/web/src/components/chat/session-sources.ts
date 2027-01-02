import type { Session } from '@/components/chat/session-signals'

/** Sources the Team directory groups, and the page may open on its own (apps' aside). The chat list's rows take every source. */
// `talk` covers stored rows: the assistant that wrote them is gone, the chats still open as web chats.
export function isVisibleSource(s: Pick<Session, 'source'>): boolean {
  return s.source === 'web' || s.source === 'terminal' || s.source === 'talk' || s.source === 'cron' || s.source === 'workflow' || s.source === 'app' || s.source === 'plugin' || s.source === 'whatsapp' || s.source === 'discord' || !s.source
}

/** Whether the page may open this chat on its own. Only the reader opens the others: Slack, Telegram, hook, calendar and
 *  other sessions outside isVisibleSource, and an app's, which start and are put away when the app likes. */
export function opensByItself(s: Pick<Session, 'source'>): boolean {
  return s.source !== 'app' && isVisibleSource(s)
}

/** The order the sidebar lists chats in, newest first. */
export function compareByRecency(a: Pick<Session, 'lastActivity' | 'createdAt'>, b: Pick<Session, 'lastActivity' | 'createdAt'>): number {
  return (b.lastActivity || b.createdAt || '').localeCompare(a.lastActivity || a.createdAt || '')
}

/** The newest chat the page may open, which is the one a fresh load of the bare route opens. */
export function newestVisibleSessionId(rows: readonly Record<string, unknown>[] | undefined): string | null {
  const visible = ((rows ?? []) as unknown as Session[]).filter(opensByItself)
  return [...visible].sort(compareByRecency)[0]?.id ?? null
}
