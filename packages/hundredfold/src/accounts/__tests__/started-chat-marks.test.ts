import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Caller, SweepWorld } from "./project-sweep-world.js";

/**
 * specs/013-todo-calendar, FR-078: a chat that is handed private words is marked in the write that stores them, and
 * where the mark cannot be written nothing is stored. The words are a private board's project in a brief, or those of a
 * session that carries private marks and starts or wakes another.
 */

vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
vi.mock("../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => "9.9.9" }));

type World = typeof import("./project-sweep-world.js");

let world: World;
let w: SweepWorld;
let registry: typeof import("../../sessions/registry.js");
let identity: typeof import("../../mcp/identity.js");
let marks: typeof import("../../calendar/privacy/marks.js");
let stopRouting: () => void;

const PROJECT = "Pangolin regatta";

beforeAll(async () => {
  world = await import("./project-sweep-world.js");
  const personal = await import("./personal-world.js");
  w = await world.startSweepWorld();
  await personal.makePersonalEmployee(w.h, w.s.opBoard, "@operator", "ops-own");
  await personal.reloadOrg(w.h);
  registry = await import("../../sessions/registry.js");
  identity = await import("../../mcp/identity.js");
  marks = await import("../../calendar/privacy/marks.js");
  (await import("../../board-hooks/index.js")).stopBoardHooks();
  stopRouting = (await import("../../gateway/todo-comment-routing.js")).installTodoCommentRouting(w.h.context);
}, 300_000);
afterAll(async () => {
  stopRouting?.();
  await w?.h.close();
});

const op = (): Caller => world.ownerCaller(w.h, "op", w.s.op);
const ok = (caller: Caller, method: string, url: string, body?: unknown) => world.expectOk(caller.send(method, url, body), `${method} ${url}`);

async function projectOn(board: string): Promise<string> {
  const listed = await ok(op(), "GET", `/api/projects?department=${board}`);
  return (listed.projects as Array<{ ref: string }>)[0]?.ref ?? (await world.makeProject(w, board, PROJECT, "Described.")).ref;
}
const todo = async (department: string, title: string, by: Caller = op()): Promise<string> =>
  (await ok(by, "POST", "/api/work-items", { title, department })).workItem.id;
const assign = (id: string, assignee: string) => ok(op(), "POST", `/api/work-items/${id}/assign`, { assignee });

/** An agent whose chat has received the vault's content. */
async function markedAgent(employee: string): Promise<{ id: string; caller: Caller }> {
  const id = await world.startAgent(w.h, employee);
  marks.recordMarks(w.h.db, id, [w.vault]);
  return { id, caller: await world.agentCaller(w.h, employee, id) };
}

/** The same agent calling with the gateway's token and naming its session, as its shell would: the operator in all it may do. */
const byToken = (sessionId: string): Caller => ({
  name: "a session's shell",
  send: async (method, url, body) => world.replyOf(await w.h.request(method, url, {
    bearer: true, headers: { [identity.NAMED_SESSION_HEADER]: sessionId }, ...(body === undefined ? {} : { body }),
  })),
});

const marksOf = (sessionId: string): string[] => marks.boardsOfSession(w.h.db, sessionId);
/** How much is kept in the places a session is handed words. */
const kept = (): number[] => ["sessions", "messages", "queue_items", "callback_deliveries"]
  .map((table) => w.h.db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get() as number);
/** `act`, while no session can be marked with `board`. */
async function withNoMarksOf<T>(board: string, act: () => Promise<T> | T): Promise<T> {
  w.h.db.exec(`CREATE TRIGGER test_no_marks BEFORE INSERT ON session_private_marks WHEN NEW.department = '${board.replaceAll("'", "''")}' BEGIN SELECT RAISE(ABORT, 'no marks'); END`);
  try {
    return await act();
  } finally {
    w.h.db.exec("DROP TRIGGER test_no_marks");
  }
}
const sessionsOn = (todoId: string): string[] =>
  w.h.db.prepare("SELECT id FROM sessions WHERE work_item_id = ? ORDER BY created_at").pluck().all(todoId) as string[];
/** A mention's wake is made as the comment is written, so it has happened once the comment is answered. */
const comment = (by: Caller, todoId: string, body: string, parentCommentId?: string) =>
  ok(by, "POST", `/api/work-items/${todoId}/comments`, { body, ...(parentCommentId ? { parentCommentId } : {}) });

/** One brief that names a private board's project: where it is from, and the request that writes it. */
interface Briefed { board: string; send: () => ReturnType<Caller["send"]>; todoId: string }

async function briefed(board: string, title: string, assignee?: string): Promise<string> {
  const id = await todo(await projectOn(board), title);
  if (assignee) await assign(id, assignee);
  return id;
}
const dispatched = async (board: string, title: string, assignee?: string): Promise<Briefed> => {
  const todoId = await briefed(board, title, assignee);
  return { board, todoId, send: () => op().send("POST", `/api/work-items/${todoId}/dispatch`, {}) };
};

// A person's own employee is briefed only of their own board's projects, and its chats carry that mark from the write that
// makes them (call C82), so the last two cases held before the project's mark moved into the write. They keep it held.
const BRIEFS: Array<{ how: string; make: () => Promise<Briefed> }> = [
  { how: "dispatched to the Dispatcher", make: () => dispatched(w.vault, "for the dispatcher") },
  {
    how: "delegated into a new chat",
    make: async () => {
      const todoId = await briefed(w.vault, "to delegate");
      return { board: w.vault, todoId, send: () => op().send("POST", "/api/delegations", { task: "take this", employee: "insider", workItemId: todoId, idempotencyKey: "take-this" }) };
    },
  },
  { how: "dispatched to a person's own employee", make: () => dispatched(w.s.opBoard, "for their own", "ops-own") },
  {
    how: "dispatched into the chat a person's own employee already has on it",
    make: async () => {
      const made = await dispatched(w.s.opBoard, "already talked about", "ops-own");
      await comment(op(), made.todoId, "@ops-own have a look");
      expect(sessionsOn(made.todoId)).toHaveLength(1);
      return made;
    },
  },
];

describe("a brief that names a private board's project", () => {
  it.each(BRIEFS)("is not stored where the chat cannot be marked: $how", async ({ make }) => {
    const { board, send, todoId } = await make();
    const before = kept();
    const refused = await withNoMarksOf(board, send);
    expect(refused.status, refused.text).toBe(500);
    expect(kept()).toEqual(before);

    const sent = await send();
    expect(sent.status, sent.text).toBeLessThan(300);
    expect(marksOf(sent.body.sessionId)).toContain(board);
    expect(sessionsOn(todoId)).toContain(sent.body.sessionId);
  });
});

/** A start a marked agent makes: on whose board, for whom, and the request. */
const STARTS: Array<{ how: string; make: () => Promise<{ send: () => ReturnType<Caller["send"]> }> }> = [
  {
    how: "dispatched to the Dispatcher",
    make: async () => {
      const agent = await markedAgent("insider");
      const id = await todo("ops", "a marked agent's errand", agent.caller);
      return { send: () => agent.caller.send("POST", `/api/work-items/${id}/dispatch`, {}) };
    },
  },
  {
    how: "dispatched to a person's own employee",
    make: async () => {
      // Another chat of the assignee's starts its own Todo.
      const agent = await markedAgent("ops-own");
      const id = await todo(w.s.opBoard, "an errand of its own");
      await assign(id, "ops-own");
      return { send: () => agent.caller.send("POST", `/api/work-items/${id}/dispatch`, {}) };
    },
  },
  {
    how: "dispatched by a session's shell with the gateway's token",
    make: async () => {
      const agent = await markedAgent("insider");
      const id = await todo("ops", "an errand from a shell");
      return { send: () => byToken(agent.id).send("POST", `/api/work-items/${id}/dispatch`, {}) };
    },
  },
];

describe("a chat a marked session starts by dispatching", () => {
  it.each(STARTS)("carries that session's marks, or is not started: $how", async ({ make }) => {
    const { send } = await make();
    const before = kept();
    const refused = await withNoMarksOf(w.vault, send);
    expect(refused.status, refused.text).toBe(500);
    expect(kept()).toEqual(before);

    const sent = await send();
    expect(sent.status, sent.text).toBeLessThan(300);
    expect(marksOf(sent.body.sessionId)).toContain(w.vault);
  });

  it("starts a keyed delegation of a new Todo when it is sent again after the mark could not be written", async () => {
    const agent = await markedAgent("insider");
    const send = () => agent.caller.send("POST", "/api/delegations", { task: "a keyed errand", employee: "alice", idempotencyKey: "keyed" });
    const before = kept();
    expect((await withNoMarksOf(w.vault, send)).status).toBe(500);
    expect(kept()).toEqual(before);
    const sent = await send();
    expect(sent.status, sent.text).toBe(201);
    expect(marksOf(sent.body.sessionId)).toContain(w.vault);
    expect(w.h.db.prepare("SELECT COUNT(*) FROM work_items WHERE body = 'a keyed errand'").pluck().get()).toBe(1);
  });

  it.each([
    { how: "as itself", as: (agent: { id: string; caller: Caller }) => agent.caller },
    { how: "with the gateway's token", as: (agent: { id: string; caller: Caller }) => byToken(agent.id) },
  ])("carries the marks of the session that armed the dispatch for later, $how", async ({ how, as }) => {
    const agent = await markedAgent("insider");
    const id = await todo("ops", `an errand for later ${how}`, agent.caller);
    await ok(as(agent), "POST", `/api/work-items/${id}/dispatch`, { at: new Date(Date.now() + 2 * 86_400_000).toISOString() });
    expect(await fireDue(3)).toMatchObject({ fired: 1 });
    expect(sessionsOn(id)).toHaveLength(1);
    expect(marksOf(sessionsOn(id)[0]!)).toContain(w.vault);
  });

  it("starts nothing later where the arming session's marks cannot be written", async () => {
    const agent = await markedAgent("insider");
    const id = await todo("ops", "an errand never marked");
    await ok(byToken(agent.id), "POST", `/api/work-items/${id}/dispatch`, { at: new Date(Date.now() + 2 * 86_400_000).toISOString() });
    const before = kept();
    expect(await withNoMarksOf(w.vault, () => fireDue(3))).toMatchObject({ fired: 0, failed: 1 });
    expect(kept()).toEqual(before);
  });

  it("does not carry an earlier arm's marks into one the operator sets afterwards", async () => {
    const agent = await markedAgent("insider");
    const id = await todo("ops", "an errand armed twice");
    await ok(byToken(agent.id), "POST", `/api/work-items/${id}/dispatch`, { at: new Date(Date.now() + 2 * 86_400_000).toISOString() });
    await ok(op(), "POST", `/api/work-items/${id}/dispatch`, { at: new Date(Date.now() + 2 * 86_400_000).toISOString() });
    expect(await fireDue(3)).toMatchObject({ fired: 1 });
    expect(marksOf(sessionsOn(id)[0]!)).toEqual([]);
  });
});

/** Fire what is due `days` from now, with the clock there. */
async function fireDue(days: number) {
  const { fireDispatchSchedules } = await import("../../gateway/dispatch-schedule-fire.js");
  const { listDueDispatchSchedules } = await import("../../work-items/dispatch-schedule.js");
  const later = new Date(Date.now() + days * 86_400_000);
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime(later);
    return fireDispatchSchedules(listDueDispatchSchedules(w.h.db, later), w.h.context, { now: later });
  } finally {
    vi.useRealTimers();
  }
}

describe("a keyed Todo create sent again once the Todo has moved", () => {
  const move = (id: string, board: string, title: string) =>
    w.h.db.prepare("UPDATE work_items SET department = ?, title = ? WHERE id = ?").run(board, title, id);
  const written = (): number[] => ["work_items", "work_item_events", "work_item_create_receipts", "session_private_marks"]
    .map((table) => w.h.db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get() as number);

  it("says nothing of a Todo its caller may no longer read, and writes nothing", async () => {
    const { caller } = await markedAgent("insider");
    const body = { title: "created then moved", department: "ops", idempotencyKey: "create-moved-away" };
    const { workItem } = await ok(caller, "POST", "/api/work-items", body);
    move(workItem.id, w.s.opBoard, "Renamed out of sight");
    expect((await caller.send("GET", `/api/work-items/${workItem.id}`)).status).toBe(404);
    const before = [kept(), written()];
    const again = await caller.send("POST", "/api/work-items", body);
    expect(again.status, again.text).toBe(409);
    for (const told of [workItem.id, "Renamed out of sight", w.s.opBoard]) expect(again.text).not.toContain(told);
    // The same key asking for something else is a conflict, which names its Todo only to one who may read it.
    const changed = await caller.send("POST", "/api/work-items", { ...body, title: "something else" });
    expect([changed.status, changed.body.code], changed.text).toEqual([409, "todo_create_idempotency_conflict"]);
    expect(changed.text).not.toContain(workItem.id);
    expect([kept(), written()]).toEqual(before);
  });

  it("still answers a caller who may read the Todo", async () => {
    const body = { title: "created where its caller reads", department: "ops", idempotencyKey: "create-still-read" };
    const { workItem } = await ok(op(), "POST", "/api/work-items", body);
    move(workItem.id, w.s.opBoard, "Renamed in sight");
    const again = await op().send("POST", "/api/work-items", body);
    expect([again.status, again.body.workItem?.title, again.body.replayed], again.text).toEqual([200, "Renamed in sight", true]);
    const changed = await op().send("POST", "/api/work-items", { ...body, title: "something else" });
    expect([changed.status, changed.body.workItemId], changed.text).toEqual([409, workItem.id]);
  });
});

describe("a keyed delegation of a new Todo sent again once the Todo has moved", () => {
  const made = (task: string) => w.h.db.prepare("SELECT id FROM work_items WHERE body = ?").pluck().get(task) as string;
  const move = (id: string, board: string) => w.h.db.prepare("UPDATE work_items SET department = ? WHERE id = ?").run(board, id);

  it("says nothing of a Todo its caller may no longer read, and starts nothing", async () => {
    const agent = await markedAgent("insider");
    const send = () => agent.caller.send("POST", "/api/delegations", { task: "moved out of reach", employee: "alice", idempotencyKey: "moved-away" });
    expect((await withNoMarksOf(w.vault, send)).status).toBe(500);
    const id = made("moved out of reach");
    move(id, w.s.opBoard);
    const before = kept();
    const again = await send();
    expect(again.status, again.text).toBe(409);
    expect(again.text).not.toContain(id);
    expect(again.text).not.toContain("moved out of reach");
    expect(kept()).toEqual(before);
  });

  it("is judged as a delegation of that Todo: not to an agent off its private board", async () => {
    const send = () => op().send("POST", "/api/delegations", { task: "moved to the vault", employee: "alice", idempotencyKey: "moved-in" });
    w.h.db.exec("CREATE TRIGGER test_no_sessions BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'no sessions'); END");
    const failed = await send();
    w.h.db.exec("DROP TRIGGER test_no_sessions");
    expect(failed.status, failed.text).toBe(500);
    move(made("moved to the vault"), w.vault);
    const before = kept();
    const again = await send();
    expect(again.status, again.text).toBe(409);
    expect(kept()).toEqual(before);
  });

  const retitle = (id: string, title: string) => w.h.db.prepare("UPDATE work_items SET title = ? WHERE id = ?").run(title, id);
  type Make = (agent: Caller, key: string) => Promise<Record<string, unknown>>;
  const onTodo = async (agent: Caller, key: string) => ({ task: key, employee: "alice", workItemId: await todo("ops", key, agent) });
  const STARTED: Array<{ how: string; make: Make }> = [
    { how: "of a new Todo", make: async (_agent, key) => ({ task: key, employee: "alice", idempotencyKey: key }) },
    { how: "of a named Todo", make: async (agent, key) => ({ ...await onTodo(agent, key), idempotencyKey: key }) },
    {
      how: "landed in a chat already on the Todo",
      make: async (agent, key) => {
        const body = await onTodo(agent, key);
        await ok(agent, "POST", "/api/delegations", body);
        return { ...body, idempotencyKey: key };
      },
    },
  ];

  it.each(STARTED)("says nothing of a started one its caller may no longer read: $how", async ({ how, make }) => {
    const { caller } = await markedAgent("insider");
    const body = await make(caller, `started then moved ${how}`);
    const { workItemId: id, sessionId } = await ok(caller, "POST", "/api/delegations", body);
    move(id, w.s.opBoard);
    retitle(id, "Renamed out of sight");
    expect((await caller.send("GET", `/api/work-items/${id}`)).status).toBe(404);
    const before = kept();
    // A replay that names the Todo is refused as any request naming it is. The key alone has to be judged too.
    const { workItemId: named, ...keyAlone } = body;
    if (named) expect((await caller.send("POST", "/api/delegations", body)).status).toBe(404);
    const again = await caller.send("POST", "/api/delegations", keyAlone);
    expect(again.status, again.text).toBe(409);
    for (const told of [id, sessionId, "Renamed out of sight"]) expect(again.text).not.toContain(told);
    expect(kept()).toEqual(before);
  });

  it("still answers a started one with what stands for a caller who may read the Todo", async () => {
    const body = { task: "moved where its caller reads", employee: "alice", idempotencyKey: "still-read" };
    const { workItemId: id, sessionId } = await ok(op(), "POST", "/api/delegations", body);
    move(id, w.s.opBoard);
    retitle(id, "Renamed in sight");
    const again = await op().send("POST", "/api/delegations", body);
    expect([again.status, again.body.sessionId, again.body.title, again.body.replayed], again.text).toEqual([200, sessionId, "Renamed in sight", true]);
  });

  it("starts nothing for a bare engine once the Todo was given to a person", async () => {
    const send = () => op().send("POST", "/api/delegations", { task: "a person took it", engine: "claude", idempotencyKey: "taken-by-hand" });
    w.h.db.exec("CREATE TRIGGER test_no_sessions BEFORE INSERT ON sessions BEGIN SELECT RAISE(ABORT, 'no sessions'); END");
    const failed = await send();
    w.h.db.exec("DROP TRIGGER test_no_sessions");
    expect(failed.status, failed.text).toBe(500);
    const id = made("a person took it");
    await ok(op(), "PATCH", `/api/work-items/${id}`, { humanAssignee: `user:${w.s.op.id}`, expectedVersion: 1 });
    const before = kept();
    const again = await send();
    expect([again.status, again.body.workItemId, again.body.sessionId], again.text).toEqual([200, id, null]);
    expect(kept()).toEqual(before);
  });
});

describe("a chat a marked session's comment wakes", () => {
  const woken = (todoId: string, employee: string): string | undefined =>
    sessionsOn(todoId).find((id) => registry.getSession(id)?.employee === employee);

  it("carries its marks when the mention starts the chat", async () => {
    const agent = await markedAgent("insider");
    const id = await todo("ops", "mentioning somebody new");
    await comment(agent.caller, id, "@alice what do you make of it?");
    expect(marksOf(woken(id, "alice")!)).toContain(w.vault);
  });

  it("is not started where the mark cannot be written", async () => {
    const agent = await markedAgent("insider");
    const id = await todo("ops", "mentioning with no marks");
    const before = kept();
    await withNoMarksOf(w.vault, () => comment(agent.caller, id, "@alice unmarked words"));
    expect(kept()).toEqual(before);
  });

  it("carries its marks when the mention lands in a chat already on the Todo", async () => {
    const agent = await markedAgent("insider");
    const id = await todo("ops", "mentioning somebody again");
    await comment(op(), id, "@alice first");
    const theirs = woken(id, "alice")!;
    expect(marksOf(theirs)).toEqual([]);

    const before = kept();
    await withNoMarksOf(w.vault, () => comment(agent.caller, id, "@alice unmarked words"));
    expect(kept()).toEqual(before);

    await comment(agent.caller, id, "@alice and again");
    expect(marksOf(theirs)).toContain(w.vault);
  });

  it("carries its marks when it answers that chat's comment", async () => {
    const agent = await markedAgent("insider");
    const id = await todo("ops", "answering somebody");
    const theirs = await world.startAgent(w.h, "alice");
    const asked = await comment(await world.agentCaller(w.h, "alice", theirs), id, "a question");
    await comment(agent.caller, id, "an answer", asked.comment.id);
    expect(marksOf(theirs)).toContain(w.vault);
  });

  it("carries the marks of the session a mention made with the gateway's token names", async () => {
    const agent = await markedAgent("insider");
    const id = await todo("ops", "mentioning from a shell");
    const before = kept();
    await withNoMarksOf(w.vault, () => comment(byToken(agent.id), id, "@alice unmarked words"));
    expect(kept()).toEqual(before);
    const said = await comment(byToken(agent.id), id, "@alice from a shell");
    expect(marksOf(woken(id, "alice")!)).toContain(w.vault);
    // It authors nothing: the comment is the operator's, with no session of its own.
    expect(said.comment.author).toBe("operator");
    expect(said.comment.sessionId).toBeUndefined();
  });

  it("carries them to a chat tagged, and with the note a move into review carries", async () => {
    const agent = await markedAgent("insider");
    const tagged = await world.startAgent(w.h, "alice");
    const id = await todo("ops", "tagging from a shell");
    await comment(byToken(agent.id), id, `~${tagged.slice(0, 8)} see this`);
    expect(marksOf(tagged)).toContain(w.vault);

    const other = await todo("ops", "a note from a shell");
    await ok(byToken(agent.id), "POST", `/api/work-items/${other}/status`, { status: "in_review", note: "@alice over to you" });
    expect(marksOf(woken(other, "alice")!)).toContain(w.vault);
  });

  it("says on the thread that a reply was not delivered where the mark cannot be written", async () => {
    const agent = await markedAgent("insider");
    const id = await todo("ops", "answering with no marks");
    const theirs = await world.startAgent(w.h, "alice");
    const asked = await comment(await world.agentCaller(w.h, "alice", theirs), id, "a question");
    const before = kept();
    await withNoMarksOf(w.vault, () => comment(agent.caller, id, "unmarked answer", asked.comment.id));
    expect(kept()).toEqual(before);
    expect(w.h.db.prepare("SELECT COUNT(*) FROM work_item_comments WHERE work_item_id = ? AND body LIKE '**Reply not delivered.**%'").pluck().get(id)).toBe(1);
  });

  it("carries the marks of the session an operator's ~ tag came from", async () => {
    const agent = await markedAgent("insider");
    const id = await todo("ops", "tagging a chat");
    const theirs = await world.startAgent(w.h, "alice");
    const { addComment } = await import("../../work-items/comments.js");
    addComment({ workItemId: id, author: "operator", authorKind: "operator", sessionId: agent.id, body: `~${theirs.slice(0, 8)} see this` });
    expect(marksOf(theirs)).toContain(w.vault);
  });
});

describe("a chat a todo.commented hook starts", () => {
  beforeAll(async () => {
    w.h.context.config.hooks = [{ name: "wake", event: "todo.commented", action: { spawn: { employee: "alice", prompt: "somebody commented" } } }];
    (await import("../../board-hooks/index.js")).installBoardHooks(w.h.context);
  });
  afterAll(async () => {
    (await import("../../board-hooks/index.js")).stopBoardHooks();
    w.h.context.config.hooks = [];
  });

  /** The chats the hook has started, once every run of it has ended. */
  async function hookChats(say: () => Promise<unknown>): Promise<string[]> {
    const before = new Set(hookSessions());
    await say();
    await world.settleHooks();
    return hookSessions().filter((id) => !before.has(id));
  }
  const hookSessions = (): string[] => w.h.db.prepare("SELECT id FROM sessions WHERE source = 'hook'").pluck().all() as string[];

  it.each([
    { how: "as itself", as: (agent: { id: string; caller: Caller }) => agent.caller },
    { how: "with the gateway's token", as: (agent: { id: string; caller: Caller }) => byToken(agent.id) },
  ])("carries the marks of the session that commented $how, or is not started", async ({ how, as }) => {
    const agent = await markedAgent("insider");
    const id = await todo("ops", `a thread with a hook, said ${how}`);
    const before = kept();
    expect(await withNoMarksOf(w.vault, () => hookChats(() => comment(as(agent), id, "unmarked words")))).toEqual([]);
    expect(kept()).toEqual(before);

    const started = await hookChats(() => comment(as(agent), id, "words to carry"));
    expect(started).toHaveLength(1);
    expect(marksOf(started[0]!)).toContain(w.vault);
  });
});

/** A decision `asker` (alice's chat executing the Todo) asked and then left: the answer is for the Todo's owner. */
async function askedAndLeft(title: string, markAsker = false): Promise<{ todoId: string; askerId: string; decisionId: string }> {
  const store = await import("../../work-items/store.js");
  const todoId = store.createWorkItem({ title, department: "ops", assignee: "alice", status: "executing" }).id;
  const askerId = await world.startAgent(w.h, "alice");
  store.linkSession(todoId, askerId);
  if (markAsker) marks.recordMarks(w.h.db, askerId, [w.vault]);
  const asked = await ok(await world.agentCaller(w.h, "alice", askerId), "POST", "/api/decisions", {
    workItemId: todoId, question: "Which way?", options: [{ label: "Left" }, { label: "Right" }],
  });
  return { todoId, askerId, decisionId: asked.decision.id };
}

describe("a decision answer delivered to the Todo's owner", () => {
  beforeAll(async () => {
    (await import("../../decisions/service.js")).setDecisionContextProvider(() => w.h.context);
  });
  const answer = (by: Caller, decisionId: string) => ok(by, "POST", `/api/decisions/${decisionId}/answer`, { surface: "chat", option: 1 });
  const ownerChat = (todoId: string, askerId: string): string | undefined => sessionsOn(todoId).find((id) => id !== askerId);

  it("carries the marks of the session the gateway's token names, and is not stored until it can", async () => {
    const agent = await markedAgent("insider");
    const { todoId, askerId, decisionId } = await askedAndLeft("answered from a shell");
    registry.archiveSession(askerId);
    const before = kept();
    // The asker's own card is marked with the answer itself, so only the owner's chat is kept from being marked.
    w.h.db.exec(`CREATE TRIGGER test_no_owner_marks BEFORE INSERT ON session_private_marks WHEN NEW.session_id <> '${askerId}' BEGIN SELECT RAISE(ABORT, 'no marks'); END`);
    try {
      await answer(byToken(agent.id), decisionId);
    } finally {
      w.h.db.exec("DROP TRIGGER test_no_owner_marks");
    }
    expect(kept()).toEqual(before);

    // The retry at boot knows whose answer it was.
    const { redeliverPendingOwnerAnswers } = await import("../../decisions/service.js");
    expect(redeliverPendingOwnerAnswers(w.h.context)).toBe(1);
    expect(marksOf(ownerChat(todoId, askerId)!)).toContain(w.vault);
  });

  it("carries them when the chat is started at once", async () => {
    const agent = await markedAgent("insider");
    const { todoId, askerId, decisionId } = await askedAndLeft("answered and delivered at once");
    registry.archiveSession(askerId);
    await answer(byToken(agent.id), decisionId);
    expect(marksOf(ownerChat(todoId, askerId)!)).toContain(w.vault);
  });

  it("carries the asker's marks into a new chat, whose question the message repeats", async () => {
    const { todoId, askerId, decisionId } = await askedAndLeft("asked by a marked chat", true);
    registry.archiveSession(askerId);
    await answer(op(), decisionId);
    expect(marksOf(ownerChat(todoId, askerId)!)).toContain(w.vault);
  });

  it("carries the asker's marks into a chat the owner already has, or tells it nothing", async () => {
    const { todoId, askerId, decisionId } = await askedAndLeft("asked by a marked chat, owner busy", true);
    const theirs = await world.startAgent(w.h, "alice");
    (await import("../../work-items/store.js")).linkSession(todoId, theirs);
    (await import("../../work-items/employee-sessions.js")).swapEmployeeSession(todoId, "alice", null, theirs);
    registry.archiveSession(askerId);
    const before = kept();
    const refused = await withNoMarksOf(w.vault, () => op().send("POST", `/api/decisions/${decisionId}/answer`, { surface: "chat", option: 1 }));
    expect(refused.status, refused.text).toBe(500);
    expect(kept()).toEqual(before);
    await answer(op(), decisionId);
    expect(marksOf(theirs)).toContain(w.vault);
  });
});
