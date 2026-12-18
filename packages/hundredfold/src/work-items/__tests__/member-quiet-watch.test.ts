import { beforeAll, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-quiet-watch-"));

// Deliveries are claimed in the real outbox; only the HTTP hop to the message route is stood in for.
const delivered: string[] = [];
vi.mock("../../sessions/callbacks.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../sessions/callbacks.js")>()),
  deliverClaimedSessionDelivery: vi.fn(async (id: string) => { delivered.push(id); return "accepted"; }),
}));

/**
 * The 15-minute quiet watch on a board member's Todo that their own employee holds: it nudges that employee's own session once, and when the nudge does not
 * move it there is nobody above the Todo to tell, so it says so on the Todo. A company employee's session is told nothing, and nothing is started in its place.
 */

let store: typeof import("../store.js");
let transitions: typeof import("../transitions.js");
let watch: typeof import("../quiet-watch.js");
let registry: typeof import("../../sessions/registry.js");
let comments: typeof import("../comments.js");
let db: import("better-sqlite3").Database;

beforeAll(async () => {
  store = await import("../store.js");
  transitions = await import("../transitions.js");
  watch = await import("../quiet-watch.js");
  registry = await import("../../sessions/registry.js");
  comments = await import("../comments.js");
  db = (await import("../../shared/db.js")).initDb();
});

const MINE = "members-own-scribe";
const COMPANY = "company-employee";
const MIN = 60_000;

describe("the quiet watch on a member's Todo", () => {
  it("nudges their own employee's session once, then comments on the Todo, and tells no company employee's session", () => {
    const base = Date.now();
    const sessionOn = (employee: string, workItemId: string | null) => {
      const session = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:q-${Math.random()}`, employee } as never);
      db.prepare("UPDATE sessions SET status = 'idle', work_item_id = ?, work_item_role = ?, last_activity = ? WHERE id = ?")
        .run(workItemId, workItemId ? "execute" : null, new Date(base).toISOString(), session.id);
      return session.id;
    };
    const todo = store.createWorkItem({ title: "A member's Todo", status: "backlog", source: "session", assignee: MINE });
    transitions.transition(todo.id, "executing", "member:u1");
    const own = sessionOn(MINE, todo.id);
    // A company employee's session exists, idle, and is linked to nothing of the member's.
    const company = sessionOn(COMPANY, null);
    let offset = 0;
    const redispatch = vi.fn(() => ({ status: "executing" as const }));
    const deps = { isEmployee: (name: string) => name === MINE || name === COMPANY, redispatch, now: () => base + offset };

    offset = 16 * MIN;
    watch.sweepQuietTodos(deps);
    expect(delivered.map((id) => registry.getSessionDelivery(id)!.targetSessionId)).toEqual([own]);

    offset = 32 * MIN;
    watch.sweepQuietTodos(deps);
    // Nobody above it: no second delivery, no start, and the Todo says so.
    expect(delivered.map((id) => registry.getSessionDelivery(id)!.targetSessionId)).toEqual([own]);
    expect(redispatch).not.toHaveBeenCalled();
    const said = comments.listComments(todo.id).comments.filter((comment) => comment.author === watch.QUIET_WATCH_ACTOR);
    expect(said).toHaveLength(1);
    expect(said[0]!.body).toContain("nobody was told");
    expect(delivered.map((id) => registry.getSessionDelivery(id)!.targetSessionId)).not.toContain(company);
  });
});
