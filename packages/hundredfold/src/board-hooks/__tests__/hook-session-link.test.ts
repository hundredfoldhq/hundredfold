import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { useTempHome } from "./db-fixtures.js";

useTempHome("hundredfold-board-hooks-link-");

// The roster the owner is picked from: `merger` is on it, so a session of theirs linked to a Todo could be taken for its owner.
vi.mock("../../gateway/org-registry.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../gateway/org-registry.js")>()),
  orgRegistry: () => new Map([["merger", { name: "merger" }]]),
}));

type Registry = typeof import("../../sessions/registry.js");
let registry: Registry;
const spawnMock = vi.fn();
vi.mock("../../gateway/spawn-session.js", () => ({ spawnSession: (...args: unknown[]) => spawnMock(...args) }));

type Store = typeof import("../../work-items/store.js");
let store: Store;
let transitions: typeof import("../../work-items/transitions.js");
let hooks: typeof import("../index.js");
let employeeSessions: typeof import("../../work-items/employee-sessions.js");
let owner: typeof import("../../gateway/work-item-owner.js");
let selfStart: typeof import("../../gateway/todo-self-start.js");
let runs: typeof import("../run-store.js");
let db: ReturnType<typeof import("../../shared/db.js").initDb>;
let config: { hooks?: unknown[] } = {};
fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-board-hooks-link-cwd-"));

const context = { getConfig: () => config, emit: () => {}, connectors: new Map() } as never;

const reviewHook = (extra: Record<string, unknown> = {}) => ({
  name: "review-merge",
  event: "todo.status_changed",
  match: { to: "in_review" },
  action: { spawn: { employee: "merger", prompt: "{{todo.id}} is in review" } },
  ...extra,
});

/** What `spawnSession` does for a hook: a real session row with hook provenance, which the action then links. */
function spawnsRealSession(employee = "merger"): void {
  spawnMock.mockImplementation(async (_context: unknown, input: { title?: string; provenance: { source: string; sourceRef: string } }) => ({
    ok: true,
    dispatched: true,
    session: registry.createSession({ engine: "claude", source: input.provenance.source, sourceRef: input.provenance.sourceRef, employee, title: input.title }),
  }));
}

beforeAll(async () => {
  registry = await import("../../sessions/registry.js");
  store = await import("../../work-items/store.js");
  transitions = await import("../../work-items/transitions.js");
  hooks = await import("../index.js");
  employeeSessions = await import("../../work-items/employee-sessions.js");
  owner = await import("../../gateway/work-item-owner.js");
  selfStart = await import("../../gateway/todo-self-start.js");
  runs = await import("../run-store.js");
  db = (await import("../../shared/db.js")).initDb();
});

beforeEach(() => {
  config = {};
  spawnMock.mockReset();
  db.prepare("DELETE FROM board_hook_runs").run();
  hooks.installBoardHooks(context);
});
afterEach(() => hooks.stopBoardHooks());
afterAll(() => hooks.stopBoardHooks());

function executingTodo(assignee?: string): string {
  const item = store.createWorkItem({ title: "T", ...(assignee ? { assignee } : {}) });
  transitions.transition(item.id, "executing", "operator", { human: true, manual: true });
  return item.id;
}

const settled = () => vi.waitFor(() => expect(runs.listRuns({ limit: 50 }).runs[0]?.status).toBe("ok"));

describe("a hook's session on the Todo that fired it", () => {
  it("is linked to the Todo as a consultation, with the hook named on the link event and the trigger in its title", async () => {
    spawnsRealSession();
    config = { hooks: [reviewHook()] };
    const id = executingTodo("senior-developer");
    transitions.transition(id, "in_review", "operator");
    await settled();

    const runRow = runs.listRuns({ limit: 50 }).runs[0];
    const session = registry.getSession(runRow.sessionId!)!;
    expect(session).toMatchObject({ workItemId: id, workItemRole: "consult", source: "hook", title: `Hook review-merge: ${id}` });
    const link = store.listWorkItemEvents(id).filter((event) => event.kind === "session_linked");
    expect(link).toHaveLength(1);
    expect(link[0]).toMatchObject({ actor: "hook:review-merge", detail: { sessionId: session.id, role: "consult", employee: "merger", via: "hook", hook: "review-merge" } });
    expect(registry.listSessionsByWorkItem(id).map((s) => s.id)).toEqual([session.id]);
  });

  it("does not move the Todo, take its executor's place or fire another hook", async () => {
    spawnsRealSession();
    config = { hooks: [reviewHook(), reviewHook({ name: "on-link", event: "todo.delegated", match: {} }), reviewHook({ name: "on-dispatch", event: "todo.dispatched", match: {} })] };
    const id = executingTodo("senior-developer");
    transitions.transition(id, "in_review", "operator");
    await settled();
    await new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve)));
    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(store.getWorkItem(id)).toMatchObject({ status: "in_review", assignee: "senior-developer" });
  });

  it("does not make its employee the owner of an unassigned Todo", async () => {
    spawnsRealSession("merger");
    config = { hooks: [reviewHook()] };
    const id = executingTodo();
    transitions.transition(id, "in_review", "operator");
    await settled();
    expect(registry.listSessionsByWorkItem(id)).toHaveLength(1);
    expect(owner.resolveWorkItemOwner(store.getWorkItem(id)!)).toBeNull();
  });

  it("is not adopted as its employee's session on the Todo while it only consults", async () => {
    spawnsRealSession("merger");
    config = { hooks: [reviewHook()] };
    const id = executingTodo("senior-developer");
    transitions.transition(id, "in_review", "operator");
    await settled();
    expect(registry.listSessionsByWorkItem(id)).toHaveLength(1);
    expect(employeeSessions.liveEmployeeSession(id, "merger")).toBeUndefined();
    expect(db.prepare("SELECT COUNT(*) AS n FROM work_item_employee_sessions WHERE work_item_id = ?").get(id)).toEqual({ n: 0 });
  });

  it("counts as its employee's session and the Todo's owner once it starts the Todo itself", async () => {
    spawnsRealSession("merger");
    config = { hooks: [reviewHook()] };
    const id = executingTodo("merger");
    transitions.transition(id, "in_review", "operator");
    await settled();
    const hookSession = registry.listSessionsByWorkItem(id)[0];
    transitions.transition(id, "executing", "operator", { human: true, manual: true });
    expect(employeeSessions.liveEmployeeSession(id, "merger")).toBeUndefined();

    selfStart.linkSelfStartedTodo({ kind: "session", callerId: hookSession.id } as never, store.getWorkItem(id)!, `session:${hookSession.id}`);
    expect(registry.getSession(hookSession.id)).toMatchObject({ workItemId: id, workItemRole: "execute", source: "hook" });

    const start = vi.fn(() => registry.createSession({ engine: "claude", source: "web", sourceRef: "web:second", employee: "merger" }));
    expect(employeeSessions.resolveEmployeeSession(id, "merger", start)).toMatchObject({ started: false, session: { id: hookSession.id } });
    expect(start).not.toHaveBeenCalled();
    expect(owner.resolveWorkItemOwner({ ...store.getWorkItem(id)!, assignee: null })).toBe("merger");
  });

  it("leaves the run ok when the link is refused", async () => {
    spawnMock.mockResolvedValue({ ok: true, dispatched: true, session: { id: "not-in-the-registry" } });
    config = { hooks: [reviewHook()] };
    const id = executingTodo();
    transitions.transition(id, "in_review", "operator");
    await settled();
    expect(store.listWorkItemEvents(id).some((event) => event.kind === "session_linked")).toBe(false);
  });
});
