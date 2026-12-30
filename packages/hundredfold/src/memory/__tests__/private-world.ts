/** What the private stores' tests share: private boards, marks, and sessions that act for a person. All names are invented. */
import { expect } from "vitest";
import type { MemoryWorld } from "./api-world.js";

export const OTHER_OWNER = "user:somebody";

export async function privateWorld(w: MemoryWorld) {
  const fixture = await import("../../calendar/__tests__/private-boards-fixture.js");
  const { recordRequester } = await import("../../calendar/privacy/requesters.js");
  const column = (sql: string, ...values: unknown[]) => w.h.db.prepare(sql).pluck().all(...values) as string[];
  return {
    /** Private with its department's agent and the operator on it. */
    hide: (department: string) => fixture.makePrivate(w.h.db, department),
    /** Private to somebody else: no agent and not the operator. */
    hideFromAll: (department: string) => fixture.makePrivate(w.h.db, department, { personalOwner: OTHER_OWNER }),
    mark: (sessionId: string, department: string) => fixture.markSession(w.h.db, sessionId, department),
    grant: (department: string, employee: string) => fixture.grantEmployee(w.h.db, department, employee),
    /** A chat that acts for this person, as one they started. */
    actingFor(person: string, employee: string | null = "support-agent", scopeBoard: string | null = null): string {
      const session = w.session(employee);
      recordRequester(w.h.db, session.id, { person, source: "started", scopeBoard });
      return session.id;
    },
    /** A session marked with the board, for writing into its store as a member of it does. */
    member(department = "vault", employee = `${department}-agent`): string {
      const session = w.session(employee);
      fixture.markSession(w.h.db, session.id, department);
      return session.id;
    },
    marks: (sessionId: string) => column("SELECT department FROM session_private_marks WHERE session_id = ? ORDER BY department", sessionId),
    entries: () => w.h.db.prepare("SELECT * FROM memory_entries ORDER BY rowid").all() as Array<Record<string, unknown>>,
    /** Activity as it is kept, apart from which line each is and when. */
    lines: () => w.h.db.prepare("SELECT action, store, target, entry_id, rule, actor, detail FROM memory_activity ORDER BY id").all() as
      Array<Record<string, unknown>>,
    recall: (sessionId: string, store?: string, query = "rota") =>
      w.as(sessionId, "POST", "/api/memory/recall", { query, ...(store === undefined ? {} : { store }) }),
    async scope(sessionId: string) {
      const reply = await w.as(sessionId, "GET", "/api/memory/scope");
      expect(reply.status, reply.text).toBe(200);
      return reply.body;
    },
  };
}

export type PrivateWorld = Awaited<ReturnType<typeof privateWorld>>;
