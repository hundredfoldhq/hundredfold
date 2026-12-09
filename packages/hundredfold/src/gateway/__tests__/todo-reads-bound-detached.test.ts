import { beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { SessionTreeNode, SessionTreeResponse } from "../../sessions/session-tree.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-bound-detached-"));

let registry: typeof import("../../sessions/registry.js");
let boundTree: typeof import("../department-scope/todo-reads.js").boundTree;
let db: import("better-sqlite3").Database;

beforeAll(async () => {
  registry = await import("../../sessions/registry.js");
  boundTree = (await import("../department-scope/todo-reads.js")).boundTree;
  db = (await import("../../shared/db.js")).initDb();
});

function session(department: string | null) {
  const created = registry.createSession({ engine: "claude", source: "web", sourceRef: `b:${crypto.randomUUID()}`, connector: "web" });
  db.prepare("UPDATE sessions SET scope_department = ? WHERE id = ?").run(department, created.id);
  return created.id;
}

const node = (id: string, scopeDepartment: string | null, children: SessionTreeNode[] = []): SessionTreeNode => ({
  id, employee: null, status: "idle", title: null, role: "execute", workItemId: null, isRootLink: false, archived: false, scopeDepartment,
  backgroundActivity: null, delegatedActivity: null, truncated: null, children,
});

const detachment = { createdAt: "2026-01-01T00:00:00.000Z", createdBy: "operator", stopped: false, role: "execute" as const };

function tree(detached: SessionTreeResponse["detached"], dispatch: SessionTreeResponse["dispatch"]): SessionTreeResponse {
  const ids = new Set<string>();
  const collect = (n: SessionTreeNode) => { ids.add(n.id); n.children.forEach(collect); };
  detached.forEach((entry) => collect(entry.node));
  return {
    roots: [], detached, dispatch, truncated: { depth: false, count: false }, totals: { nodes: 0, live: 0 },
    directory: Object.fromEntries([...ids].map((id) => [id, { id, employee: null, status: "idle", title: null, archived: false, missing: false }])),
  };
}

describe("boundTree on the detached group (D6)", () => {
  it("bounds detached roots as it bounds roots: an outside session is replaced by its bound descendants and counted", () => {
    const inside = session("D");
    const outside = session("E");
    const insideChild = session("D");
    const outsideChild = session("E");
    const hoisted = session("D");

    const bound = boundTree(tree([
      { node: node(inside, "D", [node(outsideChild, "E")]), detachment },
      { node: node(outside, "E", [node(hoisted, "D")]), detachment: { ...detachment, stopped: true } },
      { node: node(insideChild, "D"), detachment },
    ], { allowed: true }), "D");

    const kept = bound.detached.map((entry) => entry.node.id);
    expect(kept).toEqual([inside, hoisted, insideChild]);
    expect(bound.detached[0].node.children).toEqual([]);
    // The hoisted descendant keeps the detachment of the root it was under.
    expect(bound.detached[1].detachment.stopped).toBe(true);
    expect(Object.keys(bound.directory).sort()).toEqual([inside, hoisted, insideChild].sort());
    expect(bound.hiddenCount).toBe(2);
  });

  it("drops a session id from outside the department from the Dispatch answer, and the words that named it", () => {
    const outside = session("E");
    const inside = session("D");
    const refused = (sessionId: string) => ({ allowed: false as const, code: "TODO_ALREADY_EXECUTING", sessionId, reason: `Todo X is already being worked by someone in session ${sessionId}` });

    const hidden = boundTree(tree([], refused(outside)), "D").dispatch;
    expect(hidden).toEqual({ allowed: false, code: "TODO_ALREADY_EXECUTING", reason: expect.not.stringContaining(outside) });
    expect(hidden).not.toHaveProperty("sessionId");

    expect(boundTree(tree([], refused(inside)), "D").dispatch).toMatchObject({ sessionId: inside });
    expect(boundTree(tree([], { allowed: true }), "D").dispatch).toEqual({ allowed: true });
  });

  it("drops a session actor from outside the department from who detached it", () => {
    const outside = session("E");
    const inside = session("D");
    const target = session("D");
    const bound = boundTree(tree([
      { node: node(target, "D"), detachment: { ...detachment, createdBy: `session:${outside}` } },
      { node: node(session("D"), "D"), detachment: { ...detachment, createdBy: `session:${inside}` } },
    ], { allowed: true }), "D");
    expect(bound.detached.map((entry) => entry.detachment.createdBy)).toEqual(["session", `session:${inside}`]);
  });
});
