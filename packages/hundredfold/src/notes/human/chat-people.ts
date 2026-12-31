import type { Database as DatabaseType } from "better-sqlite3";

/**
 * Everybody behind a chat, for notes (specs/025-notes-canvas, plan.md P7): who is counted as having written whatever an agent
 * in it writes. Each person is `@operator` or `user:<id>`, and `unrecorded` stands for somebody who cannot be named.
 *
 * The list it reads (`session_note_people`) comes with the next task. Until then nobody can say, so the answer is
 * `unrecorded`. It is never an empty list and never `nobody`: either would say that no person wrote the text.
 */
export function peopleBehindChat(_db: DatabaseType, _sessionId: string): readonly string[] {
  return ["unrecorded"];
}
