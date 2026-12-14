import { useCallback } from "react"
import { usePinnedSessions } from "@/hooks/use-sessions"
import { isTerminalSession } from "@/lib/terminal-session"

type SessionRow = { id?: unknown; engine?: unknown; source?: unknown }

/**
 * Whether a session is a console, from everything the page knows of it: the loaded sessions page is only the newest
 * sessions of each group, so a console may have no row there. The pinned sessions cover a pinned one, and the record
 * a pane loaded for itself (`paneRecords`) covers any console that has been opened.
 */
export function useIsConsole(
  sessionRows: ReadonlyArray<SessionRow> | undefined,
  paneRecords: Readonly<Record<string, SessionRow>>,
): (sessionId: string) => boolean {
  const { data: pinnedRows } = usePinnedSessions()
  return useCallback((sessionId) => isTerminalSession(paneRecords[sessionId])
    || [sessionRows, pinnedRows].some((rows) => rows?.some((row) => row.id === sessionId && isTerminalSession(row))),
  [paneRecords, pinnedRows, sessionRows])
}
