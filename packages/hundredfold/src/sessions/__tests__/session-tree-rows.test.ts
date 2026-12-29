import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Session } from "../../shared/types.js";

/** A Todo's session tree reads its own sessions and not the registry: the answer has to be what the whole registry gave. */

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-session-tree-rows-"));

let reg: typeof import("../registry.js");
let tree: typeof import("../session-tree.js");
let index: typeof import("../delegated-activity.js");
let detachments: typeof import("../../work-items/todo-detachments.js");
let createWorkItem: typeof import("../../work-items/store.js").createWorkItem;
let db: ReturnType<typeof import("../../shared/db.js").initDb>;

beforeAll(async () => {
  reg = await import("../registry.js");
  tree = await import("../session-tree.js");
  index = await import("../delegated-activity.js");
  detachments = await import("../../work-items/todo-detachments.js");
  createWorkItem = (await import("../../work-items/store.js")).createWorkItem;
  db = (await import("../../shared/db.js")).initDb();
});

beforeEach(() => {
  db.exec("DELETE FROM sessions");
});

let made = 0;
function add(set: Record<string, string | null> = {}): string {
  const key = `rows:${++made}`;
  const { id } = reg.createSession({ engine: "codex", source: "web", sourceRef: key, sessionKey: key, connector: "web", prompt: key, title: key, employee: `worker-${made % 5}` });
  // A last activity of its own, so that the order has one answer.
  const all: Record<string, string | null> = { last_activity: new Date(Date.UTC(2026, 0, 1) + made * 1000).toISOString(), ...set };
  for (const [column, value] of Object.entries(all)) db.prepare(`UPDATE sessions SET ${column} = ? WHERE id = ?`).run(value, id);
  return id;
}

const todo = (createdBy = "operator") => createWorkItem({ title: "A Todo", source: "human", createdBy }).id;
const detach = (todoId: string, sessionId: string) => db.prepare(
  "INSERT INTO work_item_session_detachments (id, work_item_id, session_id, role, created_at, created_by, stopped) VALUES (?, ?, ?, 'execute', '2026-01-03T00:00:00.000Z', 'operator', 0)",
).run(`detached-${++made}`, todoId, sessionId);
const isWorking = (session: Session) => session.status === "running" || session.status === "waiting";
const activityOf = (sessions: readonly Session[], find?: (id: string) => Session | undefined) => {
  const below = index.buildDelegatedActivityIndex(sessions, new Set(sessions.filter(isWorking).map((session) => session.id)), find);
  return { backgroundActivity: () => null, delegatedActivity: (session: Session) => below.get(session.id) ?? null };
};
const allowed = () => ({ allowed: true }) as const;
const read = (id: string, canSee?: (session: Session) => boolean) => tree.readTodoSessionTree(id, activityOf, allowed, canSee);

/** The tree as it was read before: from every session there is. */
function fromWholeRegistry(id: string, named: readonly string[], canSee: (session: Session) => boolean) {
  const sessions = reg.listSessions({ includeArchived: true }).filter(canSee);
  const open = detachments.openTodoDetachments(id);
  return tree.buildSessionTree({
    todoId: id, sessions, activity: activityOf(sessions), detachments: open, dispatch: { allowed: true },
    referencedSessionIds: [...named, ...open.map((entry) => entry.sessionId)],
  });
}

/** A repeatable random number from 0 to 1 (mulberry32). */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("the rows a Todo's session tree is read from", () => {
  it.each(Array.from({ length: 25 }, (_, seed) => seed))("give the tree the whole registry gave (graph %i)", (seed) => {
    const next = random(seed + 1);
    const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)]!;
    const creator = add();
    const id = todo(`session:${creator}`);
    const other = todo();
    const ids: string[] = [creator];
    for (let n = 0; n < 70; n += 1) {
      ids.push(add({
        // Mostly under a recent one, so that some chains go past the depth bound.
        parent_session_id: next() < 0.8 ? pick(ids.slice(-6)) : null,
        work_item_id: next() < 0.12 ? id : next() < 0.1 ? other : null,
        status: pick(["idle", "idle", "idle", "running", "waiting", "error"]),
        archived_at: next() < 0.4 ? "2026-01-02T00:00:00.000Z" : null,
        workflow_kind: next() < 0.05 ? "phase" : null,
        ...(next() < 0.06 ? { source: "terminal" } : {}),
      }));
    }
    // A cycle, and a parent that is gone.
    db.prepare("UPDATE sessions SET parent_session_id = ? WHERE id = ?").run(ids[40]!, ids[20]!);
    db.prepare("UPDATE sessions SET parent_session_id = 'gone' WHERE id = ?").run(ids[30]!);
    const linked = reg.listSessions({ includeArchived: true }).filter((session) => session.workItemId === id);
    for (const session of linked.slice(0, 2)) detach(id, session.id);
    const hidden = new Set(ids.filter(() => next() < 0.08));
    const canSee = (session: Session) => !hidden.has(session.id);

    const { dispatch: _dispatch, ...now } = read(id, canSee);
    const { dispatch: _before, ...before } = fromWholeRegistry(id, [creator], canSee);
    expect(now).toEqual(before);
    expect(now.totals.nodes + now.detached.length).toBeGreaterThan(0);
  });

  it("count a worker below the last level drawn, and through sessions that are archived", () => {
    const id = todo();
    const root = add({ work_item_id: id });
    const archived = { archived_at: "2026-01-02T00:00:00.000Z" };
    let parent = root;
    for (let level = 0; level < tree.SESSION_TREE_MAX_DEPTH + 4; level += 1) parent = add({ parent_session_id: parent, ...archived });
    add({ parent_session_id: parent, status: "running" });
    add({ parent_session_id: parent, status: "waiting", ...archived });
    expect(read(id).roots[0]?.delegatedActivity?.activeSessions).toBe(2);
    expect(read(id).truncated.depth).toBe(true);
  });

  it("scan no session but those still in the lists, however many are archived", () => {
    const id = todo();
    const root = add({ work_item_id: id });
    add({ parent_session_id: root, status: "running", archived_at: "2026-01-02T00:00:00.000Z" });
    // Statistics that make reading everything in date order look cheap, as a long-lived registry's can.
    for (let n = 0; n < 300; n += 1) add({ archived_at: "2026-01-02T00:00:00.000Z" });
    db.exec("ANALYZE");
    const prepare = vi.spyOn(db, "prepare");
    const found = read(id);
    const asked = prepare.mock.calls.map(([sql]) => sql).filter((sql) => /\b(FROM|JOIN) sessions\b/.test(sql));
    prepare.mockRestore();
    expect(found.roots[0]?.children).toHaveLength(1);
    expect(found.roots[0]?.delegatedActivity?.activeSessions).toBe(1);
    const plans = asked.flatMap((sql) => db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...(sql.includes("?") ? ["[]"] : [])) as { detail: string }[]);
    expect(plans.length).toBeGreaterThan(0);
    expect(plans.map((plan) => plan.detail).filter((detail) => /SCAN sessions/.test(detail) && !detail.includes("idx_sessions_live"))).toEqual([]);
  });
});
