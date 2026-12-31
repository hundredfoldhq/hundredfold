import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { MemoryWorld } from "./api-world.js";

let w: MemoryWorld;
let scope: typeof import("../scope.js");
let registry: typeof import("../../sessions/registry.js");
let store: typeof import("../../work-items/store.js");

beforeAll(async () => {
  const { startMemoryWorld } = await import("./api-world.js");
  w = await startMemoryWorld();
  scope = await import("../scope.js");
  registry = await import("../../sessions/registry.js");
  store = await import("../../work-items/store.js");
}, 60_000);
afterAll(async () => { await w?.h.close(); });
beforeEach(() => w.reset());

const scopeOf = (sessionId: string) => scope.sessionScope(w.h.db, registry.getSession(sessionId)!)!;
const reply = (sessionId: string) => registry.insertMessage(sessionId, "assistant", "done");
const writes = (sessionId: string) => [scopeOf(sessionId).rule, scopeOf(sessionId).writeStore];
/** As the turn runner does when a session's first turn starts. */
const start = async (sessionId: string) => (await import("../pin.js")).pinMemoryTodo(w.h.context.getConfig(), sessionId);

describe("the first rule that applies", () => {
  it("is the department of a scoped session, ahead of its Todo", async () => {
    const { session } = await w.working("walled-agent", "walled");
    expect(writes(session.id)).toEqual(["scope", "board:walled"]);
    expect(scopeOf(session.id).recall).toEqual(["board:walled", "company"]);
  });

  it("is the board of the Todo it started on, ahead of its employee", async () => {
    const { session, todo } = await w.working("support-agent", "platform");
    expect(scopeOf(session.id)).toEqual({
      writeStore: "board:platform", rule: "todo", noMemory: null, because: `this session started on ${todo}, on the Platform board`,
      recall: ["board:platform", "company"], mayName: ["company"], privates: [], marked: false, writeHidden: false, closed: false, received: [],
      todoId: todo, refusalStore: "board:platform",
    });
  });

  it("gives the company store for a Todo on the company board", async () => {
    const { session, todo } = await w.working("support-agent", null);
    expect(scopeOf(session.id)).toMatchObject({
      writeStore: "company", rule: "todo", because: `this session started on ${todo}, on the company board`, recall: ["company"], mayName: [],
    });
  });

  it("is its employee's department with no Todo", () => {
    expect(scopeOf(w.session("support-agent").id)).toMatchObject({ writeStore: "board:support", rule: "employee", todoId: null });
  });

  it("is the company with neither", () => {
    expect(scopeOf(w.session(null).id)).toMatchObject({ writeStore: "company", rule: "default", recall: ["company"], mayName: [] });
  });
});

/** Plan §3.1: which Todo counts for rule 3, a test a row. Each link is made by the gateway's own route or writer. */
describe("which Todo counts", () => {
  const delegate = async (body: Record<string, unknown>) => {
    const made = await w.h.operator("POST", "/api/delegations", { task: "do it", ...body });
    expect(made.status, made.text).toBeLessThan(300);
    return made.body as { sessionId: string; workItemId: string };
  };

  it("counts dispatch", async () => {
    (await import("../../mcp/attachment.js")).setHundredfoldAttachGate({ ok: true });
    const todo = w.todo("platform");
    const started = await w.h.operator("POST", `/api/work-items/${todo}/dispatch`, {});
    expect(started.status, started.text).toBe(201);
    // The harness runs no turns, so each route's session is started here as its runner would.
    await start(started.body.sessionId);
    expect(writes(started.body.sessionId)).toEqual(["todo", "board:platform"]);
  });

  it("counts a delegation that started the session", async () => {
    const todo = w.todo("platform");
    const { sessionId } = await delegate({ employee: "support-agent", workItemId: todo });
    await start(sessionId);
    // Delegating moves a Todo nobody had started to its delegate's department, before the session's first turn pins it.
    expect(writes(sessionId)).toEqual(["todo", `board:${store.getWorkItem(todo)!.department}`]);
  });

  it("does not count a delegation landing in a session that already had a turn", async () => {
    const todo = w.todo("platform");
    const session = w.session("support-agent");
    store.linkSession(todo, session.id, "operator", "consult");
    reply(session.id);
    store.linkSession(todo, session.id, "operator", "execute", { via: "delegation" });
    expect(writes(session.id)).toEqual(["employee", "board:support"]);
  });

  it("does not count a delegation landing during the first turn of a session that was on the Todo already", async () => {
    const todo = w.todo("platform");
    const session = w.session("support-agent");
    store.linkSession(todo, session.id, "operator", "consult");
    registry.insertMessage(session.id, "user", "look at this");
    await new Promise((resolve) => setTimeout(resolve, 5));
    store.linkSession(todo, session.id, "operator", "execute", { via: "delegation" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    reply(session.id);
    expect(writes(session.id)).toEqual(["employee", "board:support"]);
  });

  it("reads past a link event whose detail cannot be read, and finds a session's links by the index", async () => {
    const session = w.session("support-agent");
    const todo = w.todo("platform");
    store.linkSession(todo, session.id, "operator", "execute", { via: "dispatch" });
    w.h.db.prepare("INSERT INTO work_item_events (id, work_item_id, kind, detail, created_at) VALUES ('wie_unreadable', ?, 'session_linked', '{bad', '2020-01-01')").run(todo);
    try {
      await start(session.id);
      expect(scopeOf(session.id)).toMatchObject({ rule: "todo", todoId: todo });
    } finally {
      w.h.db.prepare("DELETE FROM work_item_events WHERE id = 'wie_unreadable'").run();
    }
    const { STARTED_ON_SQL } = await import("../pin.js");
    const plan = w.h.db.prepare(`EXPLAIN QUERY PLAN ${STARTED_ON_SQL}`).all({ sessionId: session.id, before: null }) as Array<{ detail: string }>;
    expect(plan.map((step) => step.detail).join(" | ")).toContain("idx_wi_events_session");
  });

  it("does not count a delegation that lands after the session's first turn set its answer", async () => {
    const session = w.session("support-agent");
    expect(writes(session.id)).toEqual(["employee", "board:support"]);
    store.linkSession(w.todo("platform"), session.id, "operator", "execute", { via: "delegation" });
    expect(writes(session.id)).toEqual(["employee", "board:support"]);
  });

  it("does not count a review delegation", async () => {
    const todo = w.todo("platform");
    const { sessionId } = await delegate({ employee: "support-agent", workItemId: todo, intent: "review" });
    expect(writes(sessionId)).toEqual(["employee", "board:support"]);
  });

  it("does not count a comment that wakes someone", async () => {
    const routing = await import("../../gateway/todo-comment-routing.js");
    const stop = routing.installTodoCommentRouting(w.h.context);
    try {
      const todo = w.todo("platform");
      const posted = await w.person("POST", `/api/work-items/${todo}/comments`, { body: "@support-agent look at this" });
      expect(posted.status, posted.text).toBeLessThan(300);
      const woken = await vi.waitFor(() => {
        const found = registry.listSessionsByWorkItem(todo).find((session) => session.employee === "support-agent");
        if (!found) throw new Error("nobody woken yet");
        return found;
      });
      expect(writes(woken.id)).toEqual(["employee", "board:support"]);
    } finally {
      stop();
    }
  });

  it("does not count a delegation to a session a mention woke, though it has not had its first turn", async () => {
    const routing = await import("../../gateway/todo-comment-routing.js");
    const stop = routing.installTodoCommentRouting(w.h.context);
    try {
      const todo = w.todo("platform");
      await w.person("POST", `/api/work-items/${todo}/comments`, { body: "@support-agent look at this" });
      const woken = await vi.waitFor(() => {
        const found = registry.listSessionsByWorkItem(todo).find((session) => session.employee === "support-agent");
        if (!found) throw new Error("nobody woken yet");
        return found;
      });
      const { sessionId } = await delegate({ employee: "support-agent", workItemId: todo });
      expect(sessionId, "the brief landed in the woken session").toBe(woken.id);
      expect(registry.getSession(woken.id)!.workItemRole).toBe("execute");
      expect(registry.getMessages(woken.id).filter((message) => message.role === "assistant")).toEqual([]);
      expect(writes(woken.id)).toEqual(["employee", "board:support"]);
    } finally {
      stop();
    }
  });

  it("does not count a Todo the session started itself", async () => {
    const session = w.session("support-agent");
    const todo = w.todo("platform", { assignee: "support-agent" });
    const moved = await w.as(session.id, "POST", `/api/work-items/${todo}/status`, { status: "executing" });
    expect(moved.status, moved.text).toBe(200);
    expect(registry.getSession(session.id)!.workItemId).toBe(todo);
    expect(writes(session.id)).toEqual(["employee", "board:support"]);
  });

  it("does not count cron's own Todo, so an employee's job files under its department and one with none under the company", async () => {
    const { runCronJob } = await import("../../cron/runner.js");
    for (const [employee, expected] of [["support-agent", ["employee", "board:support"]], [undefined, ["default", "company"]]] as const) {
      const session = w.session(employee ?? null);
      const manager = {
        route: async (_msg: unknown, _connector: unknown, opts: { onSessionReady?: (made: unknown) => void }) => {
          opts.onSessionReady?.(session);
          return { sessionId: session.id };
        },
      };
      const job = { id: `job-${session.id}`, name: "sweep", schedule: "0 * * * *", prompt: "sweep", enabled: true, ...(employee ? { employee } : {}) };
      await runCronJob(job as never, manager as never, w.h.context.getConfig(), new Map());
      expect(registry.getSession(session.id)!.workItemId, "cron linked its Todo").toBeTruthy();
      expect(writes(session.id)).toEqual(expected);
    }
  });

  it("judges a session from before this by the links it had when it first answered", async () => {
    const first = w.todo("platform");
    const session = w.session("support-agent");
    store.linkSession(first, session.id, "operator", "execute", { via: "dispatch" });
    await new Promise((resolve) => setTimeout(resolve, 5));
    reply(session.id);
    await new Promise((resolve) => setTimeout(resolve, 5));
    store.linkSession(w.todo("walled"), session.id, "operator", "execute", { via: "delegation" });
    await start(session.id);
    // The Todo is known, for what a private board must hide, and gives no store: the session may have moved it.
    expect(scopeOf(session.id)).toMatchObject({ todoId: first, rule: "employee", writeStore: "board:support" });
  });
});

/** Plan §6: scoping holds a department's own agents in; only a dedicated department (or a private board) keeps others out. */
describe("an open department's agent giving itself work in another department", () => {
  /** Run with the walled department's scope as given. */
  async function scoped(as: "scoped" | "dedicated", run: () => Promise<void>) {
    const file = path.join(process.env.HUNDREDFOLD_HOME!, "org", "walled", "department.yaml");
    const before = fs.readFileSync(file, "utf8");
    const { refreshOrg } = await import("../../gateway/org-registry.js");
    fs.writeFileSync(file, `name: walled\nscope: ${as}\n`);
    refreshOrg(w.h.context.getConfig());
    try {
      await run();
    } finally {
      fs.writeFileSync(file, before);
      refreshOrg(w.h.context.getConfig());
    }
  }
  /** A support session makes a Todo on the walled board and delegates it to its own employee. */
  async function giveItself() {
    const { session } = await w.working("support-agent", "support");
    const made = await w.as(session.id, "POST", "/api/work-items", { title: "for me", department: "walled" });
    expect(made.status, made.text).toBe(201);
    const todo = made.body.workItem.id as string;
    return { todo, delegated: await w.as(session.id, "POST", "/api/delegations", { employee: "support-agent", workItemId: todo, task: "do it" }) };
  }

  it("gets the store of a scoped department that way", async () => {
    await scoped("scoped", async () => {
      const { delegated } = await giveItself();
      expect(delegated.status, delegated.text).toBe(201);
      await start(delegated.body.sessionId);
      expect(writes(delegated.body.sessionId)).toEqual(["todo", "board:walled"]);
    });
  });

  it("gets no session on a dedicated department's Todo", async () => {
    await scoped("dedicated", async () => {
      const { todo, delegated } = await giveItself();
      expect(delegated.status, delegated.text).toBeGreaterThanOrEqual(400);
      expect(registry.listSessionsByWorkItem(todo)).toEqual([]);
    });
  });

  it("gets no session with no employee on one either, made there or under one there", async () => {
    await scoped("dedicated", async () => {
      const { session } = await w.working("support-agent", "support");
      for (const place of [{ department: "walled" }, { parentId: w.todo("walled") }]) {
        const made = await w.as(session.id, "POST", "/api/work-items", { title: "for nobody", ...place });
        const delegated = await w.as(session.id, "POST", "/api/delegations", { engine: "claude", workItemId: made.body.workItem.id, task: "do it" });
        expect([delegated.status, delegated.body.code], delegated.text).toEqual([409, "department-boundary"]);
        expect(registry.listSessionsByWorkItem(made.body.workItem.id)).toEqual([]);
      }
    });
  });

  it("has no memory in one started there with no employee before the department was made dedicated", async () => {
    const kept = await w.person("POST", "/api/memory/entries", { store: "walled", text: "walled heron fact" });
    expect(kept.status, kept.text).toBe(201);
    const { session } = await w.working("support-agent", "support");
    const ids: string[] = [];
    for (const place of [{ department: "walled" }, { parentId: w.todo("walled") }]) {
      const made = await w.as(session.id, "POST", "/api/work-items", { title: "for nobody", ...place });
      const delegated = await w.as(session.id, "POST", "/api/delegations", { engine: "claude", workItemId: made.body.workItem.id, task: "do it" });
      expect(delegated.status, delegated.text).toBe(201);
      ids.push(delegated.body.sessionId as string);
    }
    // One had its first turn by then, and the other has it after.
    await start(ids[0]!);
    await scoped("dedicated", async () => {
      await start(ids[1]!);
      for (const id of ids) {
        const because = "this session works on a Todo of a dedicated department that is not its own";
        expect((await w.as(id, "GET", "/api/memory/scope")).body).toMatchObject({ writeStore: null, rule: "unavailable", because, recall: [], mayName: [] });
        const refusal = { error: "Memory is not available to this session, because it works on a Todo of a dedicated department that is not its own.", code: "not_allowed" };
        for (const [url, body] of [["recall", { query: "heron" }], ["recall", { query: "heron", store: "company" }], ["entries", { text: "x" }], ["entries", { text: "x", store: "company" }]] as const) {
          const answer = await w.as(id, "POST", `/api/memory/${url}`, body);
          expect([answer.status, answer.body]).toEqual([403, refusal]);
        }
        expect((await w.as(id, "GET", `/api/memory/entries/${kept.body.id}`)).body).toEqual(refusal);
      }
      expect(w.refusals().map((line) => line.store)).toEqual(Array(10).fill("board:walled"));
    });
  });

  it("loses its memory once the department is made dedicated, which the department's own agents keep", async () => {
    const outsider = (await w.working("support-agent", "walled")).session.id;
    const late = w.session("support-agent").id;
    store.linkSession(w.todo("walled"), late, "operator", "execute", { via: "dispatch" });
    const own = (await w.working("walled-agent", "walled")).session.id;
    expect([writes(outsider), writes(late), writes(own)]).toEqual([["todo", "board:walled"], ["employee", "board:support"], ["scope", "board:walled"]]);
    await scoped("dedicated", async () => {
      expect([writes(outsider), writes(late), writes(own)]).toEqual([["unavailable", null], ["unavailable", null], ["scope", "board:walled"]]);
    });
    expect(writes(outsider)).toEqual(["todo", "board:walled"]);
  });

  it("has no memory when the dedicated department's board is private too, marked or not", async () => {
    const outsider = (await w.working("support-agent", "walled")).session.id;
    (await import("../../calendar/__tests__/private-boards-fixture.js")).makePrivate(w.h.db, "walled");
    await scoped("dedicated", async () => {
      expect(scopeOf(outsider)).toMatchObject({ writeStore: null, noMemory: "dedicated", recall: [], privates: [], refusalStore: "board:walled" });
    });
  });
});

describe("a pin that is not a first turn's start", () => {
  const linked = () => {
    const session = w.session("support-agent");
    store.linkSession(w.todo("platform"), session.id, "operator", "execute", { via: "dispatch" });
    return session.id;
  };

  it("gives no store from the Todo to a session asked about before its first turn", () => {
    expect(writes(linked())).toEqual(["employee", "board:support"]);
  });

  it("gives none to a session with a recorded turn, though it has no reply and no engine-reach mark", async () => {
    const id = linked();
    w.h.db.prepare("UPDATE sessions SET total_turns = 1 WHERE id = ?").run(id);
    await start(id);
    expect(writes(id)).toEqual(["employee", "board:support"]);
  });
});

describe("the pinned Todo", () => {
  it("is set as the session's first turn starts, and only while memory is on", async () => {
    const { pinMemoryTodo } = await import("../pin.js");
    const session = w.session("support-agent");
    const todo = w.todo("platform");
    store.linkSession(todo, session.id, "operator", "execute", { via: "dispatch" });
    const pinned = () => w.h.db.prepare("SELECT todo_id FROM session_memory_scope WHERE session_id = ?").get(session.id);
    pinMemoryTodo({ ...w.h.context.getConfig(), memory: { enabled: false } }, session.id);
    expect(pinned()).toBeUndefined();
    pinMemoryTodo(w.h.context.getConfig(), session.id);
    expect(pinned()).toEqual({ todo_id: todo });
  });

  it("records the board the Todo is on, a root's for a sub-Todo and none for the company's", async () => {
    const pinned = (id: string) => (scopeOf(id), w.h.db.prepare("SELECT todo_id, todo_board FROM session_memory_scope WHERE session_id = ?").get(id));
    const root = w.todo("platform");
    const child = w.todo(null, { parentId: root });
    // A sub-Todo may carry another department than its board's, which is its root's.
    w.h.db.prepare("UPDATE work_items SET department = 'support' WHERE id = ?").run(child);
    const session = w.session("support-agent");
    store.linkSession(child, session.id, "operator", "execute", { via: "dispatch" });
    await start(session.id);
    expect(pinned(session.id)).toEqual({ todo_id: child, todo_board: "platform" });
    const company = await w.working("support-agent", null);
    expect(pinned(company.session.id)).toEqual({ todo_id: company.todo, todo_board: null });
    expect(pinned(w.session("support-agent").id)).toEqual({ todo_id: null, todo_board: null });
  });

  it("keeps the board it started on once the Todo is deleted", async () => {
    const { session, todo } = await w.working("support-agent", "platform");
    expect(writes(session.id)).toEqual(["todo", "board:platform"]);
    w.h.db.pragma("foreign_keys = OFF");
    w.h.db.prepare("DELETE FROM work_items WHERE id = ?").run(todo);
    w.h.db.pragma("foreign_keys = ON");
    expect(writes(session.id)).toEqual(["todo", "board:platform"]);
  });
});

/** A session cannot choose its store by moving its Todo, and neither can anyone else. Each move is the gateway's own route. */
describe("a Todo that moves to another board", () => {
  const boardOf = async (todo: string) => (await import("../../work-items/board-of.js")).boardOfTodo(store.getWorkItem(todo)!);
  const started = async () => {
    const made = await w.working("support-agent", "support");
    expect(writes(made.session.id)).toEqual(["todo", "board:support"]);
    return { id: made.session.id, todo: made.todo };
  };
  /** The Todo is on the platform board now, and the session still reads and writes support's. */
  const stayed = async ({ id, todo }: { id: string; todo: string }) => {
    expect(await boardOf(todo)).toBe("platform");
    expect(scopeOf(id)).toMatchObject({
      writeStore: "board:support", rule: "todo", recall: ["board:support", "company"],
      because: `this session started on ${todo}, on the Support board`,
    });
    const written = await w.write(id, "the key is under the mat");
    expect(w.h.db.prepare("SELECT store FROM memory_entries WHERE id = ?").pluck().get(written)).toBe("board:support");
  };
  const ok = (reply: { status: number; text: string }) => expect(reply.status, reply.text).toBeLessThan(300);

  it.each(["the session itself", "a person"])("leaves the session where it was when %s assigns it to another department's agent", async (who) => {
    const made = await started();
    const send = who === "a person" ? w.person : (method: string, url: string, body: unknown) => w.as(made.id, method, url, body);
    ok(await send("POST", `/api/work-items/${made.todo}/assign`, { assignee: "platform-agent" }));
    await stayed(made);
  });

  it("leaves it there when the running session delegates its own Todo to another department", async () => {
    const made = await started();
    ok(await w.as(made.id, "POST", "/api/delegations", { task: "do it", employee: "platform-agent", workItemId: made.todo }));
    await stayed(made);
  });

  it("leaves it there when the Todo is moved under another board's Todo", async () => {
    const made = await started();
    ok(await w.person("PUT", `/api/work-items/${made.todo}/parent`, { parentId: w.todo("platform"), confirm: true }));
    await stayed(made);
  });

  it("leaves it there when the Todo is moved to another department", async () => {
    const made = await started();
    ok(await w.person("POST", `/api/work-items/${made.todo}/department`, { department: "platform", confirm: true }));
    await stayed(made);
  });

  it("gives a new session on the moved Todo the new board", async () => {
    const made = await started();
    ok(await w.person("POST", `/api/work-items/${made.todo}/department`, { department: "platform", confirm: true }));
    const next = w.session("platform-agent");
    store.linkSession(made.todo, next.id, "operator", "execute", { via: "dispatch" });
    await start(next.id);
    expect(writes(next.id)).toEqual(["todo", "board:platform"]);
  });

  const privately = async (department: string) => (await import("../../calendar/__tests__/private-boards-fixture.js")).makePrivate(w.h.db, department);
  /** As a session is once its link has gone elsewhere: only the pin still knows the Todo. */
  const unlink = (sessionId: string) => w.h.db.prepare("UPDATE sessions SET work_item_id = NULL WHERE id = ?").run(sessionId);
  const move = (todo: string, department: string) => w.h.db.prepare("UPDATE work_items SET department = ? WHERE id = ?").run(department, todo);

  it("is marked once its linked Todo is on a private board, and writes there though it may not read it", async () => {
    const made = await started();
    move(made.todo, "vault");
    await privately("vault");
    expect(scopeOf(made.id)).toMatchObject({
      writeStore: "board:vault", rule: "mark", writeHidden: true, recall: ["board:support", "company"], privates: [],
    });
  });

  it("goes by its own rules when the private board it started on is one it may not read and it carries no mark", async () => {
    await privately("vault");
    const { session, todo } = await w.working("support-agent", "vault");
    expect(scopeOf(session.id)).toMatchObject({ rule: "mark", writeStore: "board:vault", writeHidden: true });
    move(todo, "support");
    unlink(session.id);
    // Unlinked with no mark recorded: rule 3's store is not readable, so rule 4 applies (FR-005a).
    expect(scopeOf(session.id)).toMatchObject({ rule: "employee", writeStore: "board:support", marked: false });
  });
});

describe("private stores", () => {
  const fixture = () => import("../../calendar/__tests__/private-boards-fixture.js");
  const privately = async (department: string, personalOwner?: string) =>
    (await fixture()).makePrivate(w.h.db, department, personalOwner ? { personalOwner } : {});
  const mark = async (sessionId: string, department: string, at?: string) => {
    (await fixture()).markSession(w.h.db, sessionId, department);
    if (at) w.h.db.prepare("UPDATE session_private_marks SET first_at = ? WHERE session_id = ? AND department = ?").run(at, sessionId, department);
  };
  const grant = async (department: string, employee: string) => (await fixture()).grantEmployee(w.h.db, department, employee);

  it("puts the mark ahead of every rule: the session writes to the marked board's store", async () => {
    await privately("vault");
    const session = w.session("vault-agent");
    await mark(session.id, "vault");
    expect(scopeOf(session.id)).toMatchObject({
      writeStore: "board:vault", rule: "mark", because: "this session works with private content", marked: true, writeHidden: false,
      recall: ["board:vault", "company"], mayName: [], privates: ["board:vault"], refusalStore: "board:vault",
    });
  });

  it("gives a marked session that is no member its write store unnamed, and nothing of it to recall", async () => {
    await privately("vault");
    const session = w.session("support-agent");
    await mark(session.id, "vault");
    expect(scopeOf(session.id)).toMatchObject({
      writeStore: "board:vault", writeHidden: true, recall: ["board:support", "company"], mayName: [], privates: [],
    });
  });

  it("recalls no private store of an employee of a private department until it is named (FR-005a)", async () => {
    await privately("vault");
    const session = w.session("vault-agent");
    expect(scopeOf(session.id)).toMatchObject({
      writeStore: "board:vault", rule: "employee", marked: false, recall: ["company"], mayName: ["company"], privates: ["board:vault"],
    });
  });

  it("writes, with two marks, to the board whose every reader may read the other", async () => {
    await privately("vault");
    await privately("platform");
    // Everyone on platform is on vault, and not everyone on vault is on platform: what was read on vault may not go to vault's readers.
    await grant("vault", "platform-agent");
    const session = w.session("platform-agent");
    await mark(session.id, "vault", "2026-01-01T00:00:00.000Z");
    await mark(session.id, "platform", "2026-02-01T00:00:00.000Z");
    expect(scopeOf(session.id)).toMatchObject({ writeStore: "board:platform", recall: ["board:platform", "board:vault", "company"] });
  });

  it("writes, when both fit, to the board it was marked with first, whatever the names sort as", async () => {
    await privately("vault");
    await privately("platform");
    await grant("vault", "platform-agent");
    await grant("platform", "vault-agent");
    const session = w.session("platform-agent");
    await mark(session.id, "vault", "2026-01-01T00:00:00.000Z");
    await mark(session.id, "platform", "2026-02-01T00:00:00.000Z");
    expect(scopeOf(session.id).writeStore).toBe("board:vault");
  });

  it("has nowhere to write with marks of two boards neither of which may take the other's", async () => {
    // Each department's agent is on its own board and not on the other's.
    await privately("vault");
    await privately("platform");
    const session = w.session("support-agent");
    await mark(session.id, "vault");
    await mark(session.id, "platform");
    expect(scopeOf(session.id)).toMatchObject({
      writeStore: null, rule: "mark", noMemory: null, recall: ["board:support", "company"], refusalStore: "board:platform",
    });
  });

  it("turns private while a session works on it: marked through its link, on the next request", async () => {
    const { session } = await w.working("support-agent", "vault");
    expect(scopeOf(session.id)).toMatchObject({ rule: "todo", writeStore: "board:vault", marked: false, recall: ["board:vault", "company"] });
    await privately("vault");
    expect(scopeOf(session.id)).toMatchObject({ rule: "mark", writeStore: "board:vault", writeHidden: true, recall: ["board:support", "company"] });
  });

  it("gives a session acting for a user their personal store to name, and a scoped one only its department's", async () => {
    await privately("vault", "@operator");
    const chat = w.session("support-agent");
    const scoped = w.session("walled-agent");
    const { recordRequester } = await import("../../calendar/privacy/requesters.js");
    for (const id of [chat.id, scoped.id]) recordRequester(w.h.db, id, { person: "@operator", source: "started", scopeBoard: null });
    expect(scopeOf(chat.id).privates).toEqual(["board:vault"]);
    expect(scopeOf(chat.id).recall).toEqual(["board:support", "company"]);
    expect(scopeOf(scoped.id).privates).toEqual([]);
  });

  it("is nothing at all for a held session", async () => {
    const { recordHold } = await import("../../sessions/held/held-sessions.js");
    const session = w.session("support-agent");
    recordHold(w.h.db, session.id, { person: "user:someone", toolset: "held-chat", tools: [] });
    expect(scope.sessionScope(w.h.db, session)).toBeNull();
  });
});
