import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { Caller, SweepWorld } from "./project-sweep-world.js";

/**
 * specs/013-todo-calendar, FR-078: a chat that is handed the words of a status move, its note or the reason of a block, is
 * marked for whoever wrote them in the write that makes or delivers it, and where the mark cannot be written nothing of
 * the chat is stored.
 */

vi.mock("../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => "9.9.9" }));

type World = typeof import("./project-sweep-world.js");

let world: World;
let w: SweepWorld;
let registry: typeof import("../../sessions/registry.js");
let identity: typeof import("../../mcp/identity.js");
let marks: typeof import("../../calendar/privacy/marks.js");
let store: typeof import("../../work-items/store.js");

beforeAll(async () => {
  world = await import("./project-sweep-world.js");
  w = await world.startSweepWorld();
  registry = await import("../../sessions/registry.js");
  identity = await import("../../mcp/identity.js");
  marks = await import("../../calendar/privacy/marks.js");
  store = await import("../../work-items/store.js");
  (await import("../../board-hooks/index.js")).stopBoardHooks();
  (await import("../../decisions/service.js")).setDecisionContextProvider(() => w.h.context);
}, 300_000);
afterAll(async () => {
  await w?.h.close();
});

const op = (): Caller => world.ownerCaller(w.h, "op", w.s.op);
const ok = (caller: Caller, method: string, url: string, body?: unknown) => world.expectOk(caller.send(method, url, body), `${method} ${url}`);

interface Agent { id: string; caller: Caller }

/** An agent whose chat has received the vault's content. */
async function markedAgent(employee = "insider"): Promise<Agent> {
  const id = await world.startAgent(w.h, employee);
  marks.recordMarks(w.h.db, id, [w.vault]);
  return { id, caller: await world.agentCaller(w.h, employee, id) };
}

/** The same agent calling with the gateway's token and naming its session, as its shell would. */
const byToken = (sessionId: string): Caller => ({
  name: "a session's shell",
  send: async (method, url, body) => world.replyOf(await w.h.request(method, url, {
    bearer: true, headers: { [identity.NAMED_SESSION_HEADER]: sessionId }, ...(body === undefined ? {} : { body }),
  })),
});

const HOW = [
  { how: "as itself", as: (agent: Agent) => agent.caller },
  { how: "with the gateway's token", as: (agent: Agent) => byToken(agent.id) },
];

const marksOf = (sessionId: string): string[] => marks.boardsOfSession(w.h.db, sessionId);
/** How much is kept in the places a chat is handed words. */
const kept = (): number[] => ["sessions", "messages", "queue_items", "callback_deliveries"]
  .map((table) => w.h.db.prepare(`SELECT COUNT(*) FROM ${table}`).pluck().get() as number);
/** The same for the chats hooks start, where what fired the hook writes to a chat of its own. */
const keptForHooks = (): number[] => [
  "SELECT COUNT(*) FROM sessions",
  "SELECT COUNT(*) FROM messages WHERE session_id IN (SELECT id FROM sessions WHERE source = 'hook')",
  "SELECT COUNT(*) FROM queue_items",
  "SELECT COUNT(*) FROM callback_deliveries",
].map((query) => w.h.db.prepare(query).pluck().get() as number);
/** `act`, while no session can be marked with the vault. */
async function withNoMarks<T>(act: () => Promise<T> | T): Promise<T> {
  w.h.db.exec(`CREATE TRIGGER test_no_marks BEFORE INSERT ON session_private_marks WHEN NEW.department = '${w.vault.replaceAll("'", "''")}' BEGIN SELECT RAISE(ABORT, 'no marks'); END`);
  try {
    return await act();
  } finally {
    w.h.db.exec("DROP TRIGGER test_no_marks");
  }
}

const todo = (title: string, extra: Record<string, unknown> = {}): string =>
  store.createWorkItem({ title, department: "ops", status: "executing", ...extra }).id;
const move = (by: Caller, id: string, status: string, extra: Record<string, unknown> = {}) =>
  ok(by, "POST", `/api/work-items/${id}/status`, { status, ...extra });
const comment = (by: Caller, id: string, body: string) => ok(by, "POST", `/api/work-items/${id}/comments`, { body });

describe("a chat a board hook starts on a status move", () => {
  beforeAll(async () => {
    w.h.context.config.hooks = [{ name: "moved", event: "todo.status_changed", action: { spawn: { employee: "alice", prompt: "somebody moved it" } } }];
    (await import("../../board-hooks/index.js")).installBoardHooks(w.h.context);
  });
  afterAll(async () => {
    (await import("../../board-hooks/index.js")).stopBoardHooks();
    w.h.context.config.hooks = [];
  });

  const hookSessions = (): string[] => w.h.db.prepare("SELECT id FROM sessions WHERE source = 'hook'").pluck().all() as string[];
  /** The chats the hook has started, once every run of it has ended. */
  async function hookChats(act: () => Promise<unknown>): Promise<string[]> {
    await world.settleHooks();
    const before = new Set(hookSessions());
    await act();
    await world.settleHooks();
    return hookSessions().filter((id) => !before.has(id));
  }
  /** `act` fires the hook once with no mark writable, which starts nothing, and once more, whose chat is marked. */
  async function carriedOrNotStarted(act: () => Promise<unknown>, again: () => Promise<unknown>): Promise<void> {
    await world.settleHooks();
    const before = keptForHooks();
    expect(await withNoMarks(() => hookChats(act))).toEqual([]);
    expect(keptForHooks()).toEqual(before);
    const started = await hookChats(again);
    expect(started).toHaveLength(1);
    expect(marksOf(started[0]!)).toContain(w.vault);
  }

  it.each(HOW)("carries the marks of the session whose note the move carries, moved $how", async ({ how, as }) => {
    const agent = await markedAgent();
    const handedIn = (title: string) => {
      const id = todo(`${title} ${how}`);
      return () => move(as(agent), id, "in_review", { note: "words to carry" });
    };
    await carriedOrNotStarted(handedIn("unmarked"), handedIn("marked"));
  });

  it("carries the marks of the session whose question blocks the Todo", async () => {
    const asks = async (title: string) => {
      const askerId = await world.startAgent(w.h, "insider");
      marks.recordMarks(w.h.db, askerId, [w.vault]);
      const id = todo(title, { assignee: "insider" });
      store.linkSession(id, askerId);
      const caller = await world.agentCaller(w.h, "insider", askerId);
      return () => ok(caller, "POST", "/api/decisions", { workItemId: id, question: "Which way?", options: [{ label: "Left" }, { label: "Right" }] });
    };
    // The ask itself writes no mark: the asker's chat has its own already.
    await carriedOrNotStarted(await asks("asked unmarked"), await asks("asked marked"));
  });

  it.each(HOW)("carries the marks of the session whose comment is the reason of a block, moved $how", async ({ how, as }) => {
    const agent = await markedAgent();
    const blocks = async (title: string) => {
      const id = todo(`${title} ${how}`);
      await comment(as(agent), id, "@operator this waits on you");
      return () => move(as(agent), id, "blocked");
    };
    await carriedOrNotStarted(await blocks("stuck unmarked"), await blocks("stuck marked"));
  });

  it("carries the marks of the session whose words an undone close hands on again", async () => {
    const agent = await markedAgent();
    const reopened = async (title: string) => {
      const id = todo(title);
      await comment(byToken(agent.id), id, "@operator this waits on you");
      await move(byToken(agent.id), id, "blocked");
      await ok(op(), "PUT", `/api/work-items/${id}/status`, { status: "done" });
      return () => ok(op(), "PUT", `/api/work-items/${id}/status`, { status: "blocked", undoClose: true });
    };
    await carriedOrNotStarted(await reopened("closed unmarked"), await reopened("closed marked"));
  });

  it.each([
    { how: "by the status route", cancel: (by: Caller, id: string) => move(by, id, "cancelled", { note: "words to carry" }) },
    { how: "by the archive route", cancel: (by: Caller, id: string) => ok(by, "POST", `/api/work-items/${id}/archive`, { note: "words to carry" }) },
  ])("carries the marks of the session a cancel with a note names, $how", async ({ how, cancel }) => {
    const agent = await markedAgent();
    const cancels = (title: string) => {
      const id = todo(`${title} ${how}`);
      return () => cancel(byToken(agent.id), id);
    };
    await carriedOrNotStarted(cancels("dropped unmarked"), cancels("dropped marked"));
  });

  it("carries no mark where the move carries no words", async () => {
    const agent = await markedAgent();
    const id = todo("moved silently");
    const started = await hookChats(() => move(byToken(agent.id), id, "backlog"));
    expect(started).toHaveLength(1);
    expect(marksOf(started[0]!)).toEqual([]);
  });
});

describe("what a settled child's note is handed to", () => {
  /** A parent alice owns, with a child a marked session has just handed in with a note. */
  async function settled(as: (agent: Agent) => Caller, status: "executing" | "blocked", title: string, ownerChat: boolean) {
    const agent = await markedAgent();
    const parent = store.createWorkItem({ title, department: "ops", status, assignee: "alice", source: "session" }).id;
    let owner: string | undefined;
    if (ownerChat) {
      owner = await world.startAgent(w.h, "alice");
      store.linkSession(parent, owner);
      if (status === "blocked") w.h.db.prepare("UPDATE work_items SET status = 'blocked' WHERE id = ?").run(parent);
    }
    // Another child handed in first, by a chat with nothing private: each note's writer counts, not the first alone.
    const plain = await world.agentCaller(w.h, "insider", await world.startAgent(w.h, "insider"));
    await move(plain, todo(`${title}, the other child`, { parentId: parent, assignee: "insider" }), "in_review", { note: "nothing private" });
    const child = todo(`${title}, the child`, { parentId: parent, assignee: "insider" });
    await move(as(agent), child, "in_review", { note: "the child's secret words" });
    return { parent, child, owner };
  }

  /** The flush, wired as the gateway wires it. */
  async function flush(parentId: string): Promise<void> {
    const { flushChildSettles } = await import("../../work-items/child-settle-wake.js");
    const { redispatchTodo } = await import("../../gateway/todo-redispatch.js");
    flushChildSettles(parentId, {
      isEmployee: (name) => name === "alice" || name === "insider",
      redispatch: ((id: string, reason: string, wordsOf?: readonly string[]) => redispatchTodo(id, w.h.context, reason, wordsOf)) as never,
    });
  }
  const pending = (parentId: string): number =>
    w.h.db.prepare("SELECT COUNT(*) FROM work_item_child_settles WHERE parent_id = ? AND outcome IS NULL").pluck().get(parentId) as number;

  it.each(HOW)("marks the owner's chat the wake goes into, moved $how, and tells it nothing until it can", async ({ how, as }) => {
    const { parent, owner } = await settled(as, "executing", `woken ${how}`, true);
    const before = kept();
    await withNoMarks(() => flush(parent).catch(() => undefined));
    expect(kept()).toEqual(before);
    expect(pending(parent)).toBe(2);
    expect(marksOf(owner!)).toEqual([]);

    await flush(parent);
    expect(w.h.db.prepare("SELECT payload FROM callback_deliveries WHERE target_session_id = ?").pluck().get(owner)).toContain("the child's secret words");
    expect(marksOf(owner!)).toContain(w.vault);
  });

  it.each(HOW)("marks the chat started where the owner has none, moved $how, and starts none until it can", async ({ how, as }) => {
    const { parent } = await settled(as, "executing", `restarted ${how}`, false);
    const started = (): string[] => w.h.db.prepare("SELECT id FROM sessions WHERE work_item_id = ?").pluck().all(parent) as string[];
    const before = kept();
    await withNoMarks(() => flush(parent));
    expect(kept()).toEqual(before);
    expect(pending(parent)).toBe(2);

    await flush(parent);
    expect(started()).toHaveLength(1);
    expect(registry.getMessages(started()[0]!).map((message) => message.content).join("\n")).toContain("the child's secret words");
    expect(marksOf(started()[0]!)).toContain(w.vault);
  });

  describe("and the comment left where nobody is woken", () => {
    beforeAll(async () => {
      w.h.context.config.hooks = [{ name: "said", event: "todo.commented", action: { spawn: { employee: "alice", prompt: "somebody commented" } } }];
    });
    afterAll(async () => {
      (await import("../../board-hooks/index.js")).stopBoardHooks();
      w.h.context.config.hooks = [];
    });

    it.each(HOW)("keeps whose words it holds, moved $how, for whoever it is handed to", async ({ how, as }) => {
      const { parent } = await settled(as, "blocked", `recorded ${how}`, false);
      (await import("../../board-hooks/index.js")).installBoardHooks(w.h.context);
      await world.settleHooks();
      const hookSessions = (): string[] => w.h.db.prepare("SELECT id FROM sessions WHERE source = 'hook'").pluck().all() as string[];
      const before = new Set(hookSessions());
      await flush(parent);
      await world.settleHooks();
      (await import("../../board-hooks/index.js")).stopBoardHooks();
      const started = hookSessions().filter((id) => !before.has(id));
      expect(started).toHaveLength(1);
      expect(marksOf(started[0]!)).toContain(w.vault);
    });
  });
});

describe("a review note posted by the move sent again", () => {
  beforeAll(async () => {
    w.h.context.config.hooks = [{ name: "noted", event: "todo.commented", action: { spawn: { employee: "alice", prompt: "somebody commented" } } }];
    (await import("../../board-hooks/index.js")).installBoardHooks(w.h.context);
  });
  afterAll(async () => {
    (await import("../../board-hooks/index.js")).stopBoardHooks();
    w.h.context.config.hooks = [];
  });

  const hookSessions = (): string[] => w.h.db.prepare("SELECT id FROM sessions WHERE source = 'hook'").pluck().all() as string[];

  it.each([
    { how: "by the operator", again: async () => op(), method: "PUT" },
    { how: "from another chat's shell", again: async () => byToken(await world.startAgent(w.h, "insider")), method: "POST" },
  ])("keeps the marks of the session that made the move, sent again $how", async ({ how, again, method }) => {
    const agent = await markedAgent();
    const id = todo(`note posted late, ${how}`);
    await comment(op(), id, "nothing private");
    await world.settleHooks();
    const send = (by: Caller, verb: string) => by.send(verb, `/api/work-items/${id}/status`, { status: "in_review", note: "words to carry" });

    // The move commits and its note's comment cannot be written.
    w.h.db.exec("CREATE TRIGGER test_no_writer BEFORE INSERT ON work_item_comment_meta WHEN NEW.marks_of IS NOT NULL BEGIN SELECT RAISE(ABORT, 'no writer'); END");
    try {
      expect((await send(byToken(agent.id), "POST")).status).toBe(500);
    } finally {
      w.h.db.exec("DROP TRIGGER test_no_writer");
    }
    expect(store.getWorkItem(id)?.status).toBe("in_review");

    const before = new Set(hookSessions());
    const sent = await send(await again(), method);
    expect(sent.status, sent.text).toBe(200);
    await world.settleHooks();
    const started = hookSessions().filter((session) => !before.has(session));
    expect(started).toHaveLength(1);
    expect(marksOf(started[0]!)).toContain(w.vault);
  });
});

describe("the board a settled child's words are on", () => {
  /** An agent's chat on a parent on `board`, with a child made for `department` that the operator has handed in. */
  async function handedIn(employee: string, board: string, department: string, ownerChat = true) {
    const parent = store.createWorkItem({ title: `parent on ${board}`, department: board, status: "executing", assignee: employee, source: "session" }).id;
    const owner = ownerChat ? await world.startAgent(w.h, employee) : undefined;
    if (owner) store.linkSession(parent, owner);
    const child = (await ok(op(), "POST", "/api/work-items", { title: "the child", department, parentId: parent })).workItem.id as string;
    await move(op(), child, "executing");
    await move(op(), child, "in_review", { note: "the child's words" });
    return { parent, child, owner };
  }
  const outsider = async (): Promise<Caller> => world.agentCaller(w.h, "alice", await world.startAgent(w.h, "alice"));
  const told = (sessionId: string): unknown => w.h.db.prepare("SELECT payload FROM callback_deliveries WHERE target_session_id = ?").pluck().get(sessionId);

  async function flush(parentId: string): Promise<void> {
    const { flushChildSettles } = await import("../../work-items/child-settle-wake.js");
    const { redispatchTodo } = await import("../../gateway/todo-redispatch.js");
    flushChildSettles(parentId, {
      isEmployee: (name) => name === "alice" || name === "insider",
      redispatch: (id, reason, wordsOf) => redispatchTodo(id, w.h.context, reason, wordsOf),
    });
  }

  it("is its parent's: under an open parent a child made for a private department is open", async () => {
    const { parent, child, owner } = await handedIn("alice", "ops", w.vault);
    expect((await (await outsider()).send("GET", `/api/work-items/${child}`)).status).toBe(200);
    await flush(parent);
    expect(told(owner!)).toContain("the child's words");
    expect(marksOf(owner!)).toEqual([]);
  });

  it("is its parent's: under a private parent the wake is marked for it, and tells nothing until it can", async () => {
    const { parent, child, owner } = await handedIn("insider", w.vault, "ops");
    expect((await (await outsider()).send("GET", `/api/work-items/${child}`)).status).toBe(404);
    const before = kept();
    await withNoMarks(() => flush(parent).catch(() => undefined));
    expect(kept()).toEqual(before);
    await flush(parent);
    expect(told(owner!)).toContain("the child's words");
    expect(marksOf(owner!)).toEqual([w.vault]);
  });

  it("is its parent's: a chat started for a private parent is closed to whoever is off it", async () => {
    const { parent } = await handedIn("insider", w.vault, "ops", false);
    await flush(parent);
    const started = w.h.db.prepare("SELECT id FROM sessions WHERE work_item_id = ?").pluck().get(parent) as string;
    expect(registry.getMessages(started).map((message) => message.content).join("\n")).toContain("the child's words");
    expect(marksOf(started)).toEqual([w.vault]);
    expect((await (await outsider()).send("GET", `/api/sessions/${started}`)).status).toBe(404);
  });

  /** A child handed in under an open parent, then moved under a private Todo and retitled before the parent is told. */
  async function movedAway(status: "executing" | "blocked", ownerChat: boolean) {
    const made = await handedIn("alice", "ops", "ops", ownerChat);
    const sibling = todo(`the sibling that stays, ${status}`, { parentId: made.parent, assignee: "insider" });
    await move(op(), sibling, "in_review");
    if (status === "blocked") w.h.db.prepare("UPDATE work_items SET status = 'blocked' WHERE id = ?").run(made.parent);
    const secret = (await ok(op(), "POST", "/api/work-items", { title: "private root", department: w.vault })).workItem.id as string;
    await ok(op(), "PUT", `/api/work-items/${made.child}/parent`, { parentId: secret, confirm: true });
    await ok(op(), "PATCH", `/api/work-items/${made.child}`, { title: "written on the vault", expectedVersion: store.getWorkItem(made.child)!.version });
    return { ...made, sibling };
  }

  it("is where the child is when the parent is told: a child moved to a private board is left out of the wake", async () => {
    const { parent, child, sibling, owner } = await movedAway("executing", true);
    await flush(parent);
    expect(told(owner!)).toContain(sibling);
    expect(told(owner!)).not.toContain(child);
    expect(told(owner!)).not.toContain("written on the vault");
  });

  it("is where the child is when the parent is told: and out of the comment left on a blocked parent", async () => {
    const { parent, child, sibling } = await movedAway("blocked", false);
    await flush(parent);
    const left = (w.h.db.prepare("SELECT body FROM work_item_comments WHERE work_item_id = ?").pluck().all(parent) as string[]).join("\n");
    expect(left).toContain(sibling);
    expect(left).not.toContain(child);
    expect(left).not.toContain("written on the vault");
  });

  it("is where the child is when the parent is told: and out of the brief a restarted parent is given", async () => {
    const { parent, child, sibling } = await movedAway("executing", false);
    await flush(parent);
    const started = w.h.db.prepare("SELECT id FROM sessions WHERE work_item_id = ?").pluck().get(parent) as string;
    const brief = registry.getMessages(started).map((message) => message.content).join("\n");
    expect(brief).toContain(sibling);
    expect(brief).not.toContain(child);
    expect(brief).not.toContain("written on the vault");
  });
});
