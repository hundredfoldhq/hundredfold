import type { Database as DatabaseType } from "better-sqlite3";
import { getSession } from "../../sessions/registry.js";
import { privateBoardsCarried, sessionsCarrying } from "./detect.js";
import type { Visibility } from "./readable.js";

/**
 * Who may read a session (FR-073, FR-078): one carrying private content, by being linked to a private Todo or by
 * having received some, is read by the members of those boards. A session always reads itself.
 */

interface SessionRef {
  id: string;
  workItemId?: string | null;
}

const ownId = (visibility: Visibility): string | undefined =>
  visibility.reader.kind === "session" ? visibility.reader.sessionId : undefined;

export function canReadSession(visibility: Visibility, session: SessionRef): boolean {
  if (!visibility.active || session.id === ownId(visibility)) return true;
  return (!session.workItemId || visibility.canReadTodo(session.workItemId)) && visibility.canReadContent({ sessions: [{ id: session.id }] });
}

/** The boards of the sessions a request names, so an agent's list may show what it asked about. */
function boardsNamed(db: DatabaseType, named: readonly string[]): Set<string> {
  const sessions = named.flatMap((id) => getSession(id) ?? []);
  return new Set(privateBoardsCarried(db, { sessions }));
}

/**
 * The sessions a list or search leaves out: those carrying a board the reader is not on, and for an agent session
 * also those carrying any private board that no session it names carries. Empty while no board is private.
 */
export function hiddenSessionIds(db: DatabaseType, visibility: Visibility, named: readonly string[] = []): string[] {
  if (!visibility.active) return [];
  const hidden = sessionsCarrying(db, visibility.hiddenBoards(boardsNamed(db, named)));
  const own = ownId(visibility);
  return hidden.filter((id) => id !== own);
}
