import type { ViewMode } from '@/lib/view-mode'

/** What the caller of a delete knows about the session: `console` when it is a console, which no loaded row may say
 *  (a pinned or searched console beyond the sessions page). */
export interface SessionDeleteOptions {
  console?: boolean
}

export interface PaneSessionActions {
  pinnedIds: ReadonlySet<string>
  rename: (sessionId: string, title: string) => Promise<void>
  togglePin: (sessionId: string) => void
  duplicate: (sessionId: string) => void
  archive: (sessionId: string, archived: boolean) => void
  stop: (sessionId: string) => void
  copyId: (sessionId: string) => void
  delete: (sessionId: string, options?: SessionDeleteOptions) => void
  openBeside?: () => void
  setViewMode?: (sessionId: string, mode: ViewMode) => void
  copyCliResume?: (sessionId: string, command: string) => void
  shareDebugLog?: () => void
  clearDebugLog?: () => void
}
