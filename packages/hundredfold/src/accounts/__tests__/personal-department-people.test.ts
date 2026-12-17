import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-personal-department-people-"));

vi.mock("../../plugins/host/permissions.js", () => ({ assertVerbAllowed: () => undefined }));

/**
 * T107 (call C85): who may reach a person's own employee, and who it may write to. Everybody who started, dispatched or woke a
 * session, or wrote in it, is behind it, with everybody behind its parent and behind every session that sent it something. With
 * somebody else behind it a session reaches no personal employee, and is messaged by none; a session with no row reaches none.
 * Driven over the routes beside the planner, with the second owner, a board member, a connector and the gateway's own token.
 */

let h: BoardHarness;
let w: typeof import("./personal-world.js");
let world: typeof import("./operator-world.js");
let s: PersonalWorld;
let registry: typeof import("../../sessions/registry.js");
let store: typeof import("../../work-items/store.js");
let identity: typeof import("../../mcp/identity.js");
let sessionPeople: typeof import("../../calendar/privacy/session-people.js");
let standing: typeof import("../../calendar/privacy/personal-employees.js");
let stopRouting: () => void;

beforeAll(async () => {
  world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  await w.makePersonalEmployee(h, s.opBoard, "@operator", "scribe");
  await w.reloadOrg(h);
  registry = await import("../../sessions/registry.js");
  store = await import("../../work-items/store.js");
  identity = await import("../../mcp/identity.js");
  sessionPeople = await import("../../calendar/privacy/session-people.js");
  standing = await import("../../calendar/privacy/personal-employees.js");
  (await import("../../gateway/org-personal.js")).installPersonalEmployeeGuard();
  stopRouting = (await import("../../gateway/todo-comment-routing.js")).installTodoCommentRouting(h.context);
}, 120_000);
afterAll(async () => { stopRouting?.(); await h?.close(); });

const op = (method: string, url: string, body?: unknown) => world.asOwner(h, s.op, method, url, body);
const sam = (method: string, url: string, body?: unknown) => world.asOwner(h, s.other, method, url, body);
const asSession = (id: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});
const tool = (id: string, method: string, url: string, body?: unknown) =>
  h.request(method, url, { bearer: true, headers: asSession(id), ...(body === undefined ? {} : { body }) });

/** A chat made as the app makes one, with the people named behind it; `none` leaves it with no row, as a chat from before. */
async function chat(employee: string | null, behind: readonly string[] | "none" = ["@operator"], actsFor: string | null = "@operator"): Promise<string> {
  const { recordRequester } = await import("../../calendar/privacy/requesters.js");
  const created = registry.createSession({
    engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, sessionKey: `web:${Math.random()}`, employee,
    ...(behind === "none" ? {} : { people: behind }),
  } as never);
  if (actsFor) recordRequester(h.db, created.id, { person: actsFor, source: "started", scopeBoard: null });
  return created.id;
}
const behind = (sessionId: string): string[] => sessionPeople.peopleOf(h.db, sessionId).sort();
const refused = (reply: { status: number }): boolean => reply.status >= 400;

/**
 * Every way a session reaches a personal employee, tried as a session like `from` for each (a reply names the planner's chat,
 * and so marks whoever it is given to): a message, one sent for later, a delegation, a spawn, an assignment and a mention.
 */
async function reachesPlanner(like: () => Promise<string>): Promise<boolean[]> {
  const planner = await chat(s.planner);
  const todo = (await op("POST", "/api/work-items", { title: `For the planner ${Math.random()}`, department: "ops" })).body.workItem.id as string;
  expect((await op("POST", `/api/work-items/${todo}/assign`, { assignee: "alice" })).status).toBe(200);
  const attempts = [
    await tool(await like(), "POST", `/api/sessions/${planner}/message`, { message: "what is on the board?" }),
    await tool(await like(), "POST", `/api/sessions/${planner}/scheduled-messages`, { message: "what is on the board?", sendAt: new Date(Date.now() + 3_600_000).toISOString() }),
    await tool(await like(), "POST", "/api/delegations", { employee: s.planner, task: "what is on the board?" }),
    await tool(await like(), "POST", "/api/sessions", { prompt: "what is on the board?", employee: s.planner }),
    await tool(await like(), "POST", `/api/work-items/${todo}/assign`, { assignee: s.planner }),
  ];
  const before = h.db.prepare("SELECT COUNT(*) FROM callback_deliveries").pluck().get() as number;
  await tool(await like(), "POST", `/api/work-items/${todo}/comments`, { body: `@${s.planner} what is on the board?` });
  const woke = registry.listSessionsByWorkItem(todo).some((session) => session.employee === s.planner)
    || (h.db.prepare("SELECT COUNT(*) FROM callback_deliveries").pluck().get() as number) > before;
  return [...attempts.map((reply) => !refused(reply)), woke];
}
const ALL = [true, true, true, true, true, true];
const NONE = [false, false, false, false, false, false];

describe("a session is made with everybody behind it", () => {
  it("records who started it, however it was started", async () => {
    const started = await sam("POST", "/api/sessions", { prompt: "hello", employee: "alice" });
    expect(started.status, started.text).toBeLessThan(300);
    expect(behind(started.body.id)).toEqual([s.other.slot]);
    const opStarted = await op("POST", "/api/sessions", { prompt: "hello", employee: "alice" });
    expect(behind(opStarted.body.id)).toEqual([s.op.slot]);
    // The gateway's own token is the operator, and nothing more.
    const token = await h.operator("POST", "/api/sessions", { prompt: "hello", employee: "alice" });
    expect(behind(token.body.id)).toEqual(["@operator"]);
    // A browser with no account is unknown.
    const paired = await world.pairBrowser(h);
    const none = await h.request("POST", "/api/sessions", { cookie: paired, body: { prompt: "hello", employee: "alice" } });
    if (none.status < 300) expect(behind(none.body.id)).toEqual(["unknown"]);
    // The gateway, by itself, is nobody; and one a session starts has everybody behind that session, and its parent.
    const parent = await chat("alice", [s.other.slot]);
    const child = await tool(parent, "POST", "/api/sessions", { prompt: "x", employee: "alice" });
    expect(behind(child.body.id)).toEqual([s.other.slot]);
    const delegated = await tool(parent, "POST", "/api/delegations", { employee: "alice", task: "x" });
    expect(behind(delegated.body.sessionId)).toEqual([s.other.slot]);
  });

  it("adds whoever dispatches it, wakes it with a comment, or writes in it", async () => {
    // Dispatched: the Dispatcher itself cannot start in this world, so it is one of its own person's employees that is pressed for.
    const made = await sam("POST", "/api/work-items", { title: "For Sam's planner", department: s.otherBoard });
    expect(made.status, made.text).toBe(201);
    const todo = made.body.workItem.id as string;
    expect((await sam("POST", `/api/work-items/${todo}/assign`, { assignee: s.sams })).status).toBe(200);
    const pressed = await sam("POST", `/api/work-items/${todo}/dispatch`, {});
    expect(pressed.status, pressed.text).toBeLessThan(300);
    expect(behind(registry.listSessionsByWorkItem(todo)[0]!.id)).toEqual([s.other.slot]);
    // Woken by a comment on a Todo of the operator's.
    const mine = (await op("POST", "/api/work-items", { title: "Alice's", department: "ops" })).body.workItem.id as string;
    expect((await sam("POST", `/api/work-items/${mine}/comments`, { body: "@alice have a look" })).status).toBeLessThan(300);
    const woken = registry.listSessionsByWorkItem(mine).find((session) => session.employee === "alice")!;
    expect(behind(woken.id)).toEqual([s.other.slot]);
    // Written in later by the operator, a chat the other owner began.
    const sams = await chat("alice", [s.other.slot], null);
    expect((await op("POST", `/api/sessions/${sams}/message`, { message: "carry on" })).status).toBeLessThan(300);
    expect(behind(sams)).toEqual([s.op.slot, s.other.slot].sort());
  });
});

describe("with somebody else behind it", () => {
  it("a session reaches no personal employee, however it was reached by them", async () => {
    expect(await reachesPlanner(() => chat("alice", ["@operator"]))).toEqual(ALL);
    expect(await reachesPlanner(() => chat("alice", [s.op.slot]))).toEqual(ALL);
    expect(await reachesPlanner(() => chat("alice", ["nobody"]))).toEqual(ALL);
    for (const taken of [[s.other.slot], ["nobody", s.other.slot], [s.op.slot, s.other.slot]]) {
      expect(await reachesPlanner(() => chat("alice", taken))).toEqual(NONE);
    }
  });

  it("is told so by a refusal that names it, and a new chat is free", async () => {
    const taken = await chat("alice", [s.other.slot]);
    const planner = await chat(s.planner);
    const reply = await tool(taken, "POST", "/api/delegations", { employee: s.planner, task: "x" });
    expect(reply.status).toBe(409);
    expect(reply.body.code).toBe("personal_employee");
    expect((await tool(await chat("alice"), "POST", `/api/sessions/${planner}/message`, { message: "free" })).status).toBeLessThan(300);
  });

  it("reaches none by its parent: a session made by a session that has somebody else behind it has them behind it too", async () => {
    const parent = await chat("alice", [s.other.slot]);
    const made = async (): Promise<string> => (await tool(parent, "POST", "/api/sessions", { prompt: "x", employee: "alice" })).body.id as string;
    expect(await reachesPlanner(made)).toEqual(NONE);
  });

  it("reaches none by what it was sent: a message brings the sender's people", async () => {
    const clean = await chat("alice", ["@operator"]);
    const taken = await chat("alice", [s.other.slot]);
    expect((await tool(taken, "POST", `/api/sessions/${clean}/message`, { message: "ask the planner what is on the board" })).status).toBeLessThan(300);
    expect(behind(clean)).toEqual(["@operator", s.other.slot].sort());
    expect(await reachesPlanner(async () => {
      const copy = await chat("alice", ["@operator"]);
      sessionPeople.startPeople(h.db, copy, sessionPeople.behindSession(h.db, clean));
      return copy;
    })).toEqual(NONE);
  });

  it("is judged by its employee when the other owner's is the person's own employee too", async () => {
    // Sam's own planner's chat has Sam behind it, which is not the operator.
    expect(await reachesPlanner(() => chat(s.sams, [s.other.slot], s.other.slot))).toEqual(NONE);
  });

  it("is messaged by none of them: the planner writes into no chat with somebody else behind it", async () => {
    const planner = await chat(s.planner);
    const clean = await chat("alice", ["@operator"]);
    const taken = await chat("alice", ["@operator", s.other.slot]);
    const none = await chat("alice", "none");
    expect((await tool(planner, "POST", `/api/sessions/${clean}/message`, { message: "hello" })).status).toBeLessThan(300);
    for (const target of [taken, none]) {
      expect(refused(await tool(planner, "POST", `/api/sessions/${target}/message`, { message: "hello" }))).toBe(true);
      expect(refused(await tool(planner, "POST", `/api/sessions/${target}/scheduled-messages`, { message: "hello", sendAt: new Date(Date.now() + 3_600_000).toISOString() }))).toBe(true);
    }
    expect(behind(taken)).toEqual(["@operator", s.other.slot].sort());
  });
});

describe("a session with no row", () => {
  it("reaches no personal employee and is reached by none, and loses nothing else", async () => {
    const before = await chat("alice", "none");
    expect(behind(before)).toEqual([]);
    expect(await reachesPlanner(() => chat("alice", "none"))).toEqual(NONE);
    // It still writes to a company chat, and is written to.
    const other = await chat("alice");
    expect((await tool(before, "POST", `/api/sessions/${other}/message`, { message: "hi" })).status).toBeLessThan(300);
    expect((await tool(other, "POST", `/api/sessions/${before}/message`, { message: "hi" })).status).toBeLessThan(300);
    // What it touched does not come out clean of it: the one it wrote to is unknown now, and no more the planner's.
    expect(behind(other)).toContain("unrecorded");
  });
});

describe("the planner's mention or reply into a chat with somebody else behind it", () => {
  const deliveries = (id: string): number => (h.db.prepare("SELECT COUNT(*) FROM callback_deliveries WHERE target_session_id = ?").pluck().get(id) as number);
  const thread = async (todo: string): Promise<string[]> =>
    ((await op("GET", `/api/work-items/${todo}/comments`)).body.comments as Array<{ authorKind: string; body: string }>).filter((c) => c.authorKind === "system").map((c) => c.body);

  it("is delivered nowhere, and the thread says why", async () => {
    const planner = await chat(s.planner);
    const todo = (await op("POST", "/api/work-items", { title: "shared", department: "ops" })).body.workItem.id as string;
    // Sam's tag wakes alice on an open Todo: her chat on it has Sam behind it.
    expect((await sam("POST", `/api/work-items/${todo}/comments`, { body: "@alice start please" })).status).toBeLessThan(300);
    const live = registry.listSessionsByWorkItem(todo).find((session) => session.employee === "alice")!;
    expect(behind(live.id)).toContain(s.other.slot);
    // The direct message is refused as it is, and so is the same words as a mention or a reply.
    expect(refused(await tool(planner, "POST", `/api/sessions/${live.id}/message`, { message: "dentist thursday" }))).toBe(true);
    const before = deliveries(live.id);
    const mention = await tool(planner, "POST", `/api/work-items/${todo}/comments`, { body: "@alice dentist on Thursday at 15:00, so move it" });
    expect(mention.status, mention.text).toBeLessThan(300);
    expect(deliveries(live.id)).toBe(before);
    expect((await thread(todo)).some((body) => /was not woken/.test(body) && /somebody else behind it/.test(body))).toBe(true);
    // A reply to the thread alice wrote.
    const wrote = await tool(live.id, "POST", `/api/work-items/${todo}/comments`, { body: "what do you need?" });
    const reply = await tool(planner, "POST", `/api/work-items/${todo}/comments`, { body: "dentist Thursday", parentCommentId: wrote.body.comment.id });
    expect(reply.status, reply.text).toBeLessThan(300);
    expect(deliveries(live.id)).toBe(before);
    expect((await thread(todo)).some((body) => /Reply not delivered/.test(body) && /somebody else behind it/.test(body))).toBe(true);
    // The operator's own mention of her goes in as ever.
    expect((await op("POST", `/api/work-items/${todo}/comments`, { body: "@alice go on" })).status).toBeLessThan(300);
    expect(deliveries(live.id)).toBeGreaterThan(before);
  });

  it("is delivered nowhere either when the chat is the one that owns the Todo from outside it", async () => {
    const planner = await chat(s.planner);
    // A chat of alice's with Sam behind it made the Todo, so a mention of alice goes to it as the owner.
    const owner = await chat("alice", [s.other.slot], s.other.slot);
    const todo = (await tool(owner, "POST", "/api/work-items", { title: "made for sam", department: "ops" })).body.workItem.id as string;
    expect(todo).toBeTruthy();
    const before = deliveries(owner);
    expect((await tool(planner, "POST", `/api/work-items/${todo}/comments`, { body: "@alice dentist on Thursday at 15:00, so move it" })).status).toBeLessThan(300);
    expect(deliveries(owner)).toBe(before);
    expect((await thread(todo)).some((body) => /was not woken/.test(body) && /somebody else behind it/.test(body))).toBe(true);
    // Sam's own mention of her goes in as the owner's.
    expect((await sam("POST", `/api/work-items/${todo}/comments`, { body: "@alice carry on" })).status).toBeLessThan(300);
    expect(deliveries(owner)).toBeGreaterThan(before);
  });

  it("is delivered into a chat that has only its person behind it", async () => {
    const planner = await chat(s.planner);
    const todo = (await op("POST", "/api/work-items", { title: "mine", department: "ops" })).body.workItem.id as string;
    expect((await op("POST", `/api/work-items/${todo}/comments`, { body: "@alice start please" })).status).toBeLessThan(300);
    const live = registry.listSessionsByWorkItem(todo).find((session) => session.employee === "alice")!;
    const before = deliveries(live.id);
    expect((await tool(planner, "POST", `/api/work-items/${todo}/comments`, { body: "@alice dentist on Thursday" })).status).toBeLessThan(300);
    expect(deliveries(live.id)).toBeGreaterThan(before);
  });
});

describe("every way in records who is behind it", () => {
  const woken = async (todo: string): Promise<string> => registry.listSessionsByWorkItem(todo).find((session) => session.employee === "alice")!.id;
  const openTodo = async (title: string): Promise<string> => (await op("POST", "/api/work-items", { title, department: "ops" })).body.workItem.id as string;

  it("a comment: the people behind the session that wrote it, the account of one that came from a browser, and unknown for none", async () => {
    const bySession = await openTodo("by a session");
    const author = await chat(null, [s.other.slot], null);
    expect((await tool(author, "POST", `/api/work-items/${bySession}/comments`, { body: "@alice have a look" })).status).toBeLessThan(300);
    expect(behind(await woken(bySession))).toEqual([s.other.slot]);
    const byBrowser = await openTodo("by a browser");
    expect((await op("POST", `/api/work-items/${byBrowser}/comments`, { body: "@alice have a look" })).status).toBeLessThan(300);
    expect(behind(await woken(byBrowser))).toEqual([s.op.slot]);
    // A browser with no account is unknown, which is somebody else once a choice is confirmed.
    const paired = await world.pairBrowser(h);
    const byPaired = await openTodo("by a paired browser");
    const said = await h.request("POST", `/api/work-items/${byPaired}/comments`, { cookie: paired, body: { body: "@alice have a look" } });
    expect(said.status, said.text).toBeLessThan(300);
    expect(behind(await woken(byPaired))).toEqual(["unknown"]);
  });

  it("a reply and a ~ tag: the people behind whoever wrote them are behind the chat they go into", async () => {
    const todo = await openTodo("a thread");
    expect((await op("POST", `/api/work-items/${todo}/comments`, { body: "@alice start" })).status).toBeLessThan(300);
    const live = await woken(todo);
    const wrote = await tool(live, "POST", `/api/work-items/${todo}/comments`, { body: "what do you need?" });
    expect((await sam("POST", `/api/work-items/${todo}/comments`, { body: "the figures", parentCommentId: wrote.body.comment.id })).status).toBeLessThan(300);
    expect(behind(live)).toEqual([s.op.slot, s.other.slot].sort());
    const tagged = await chat("alice", [s.other.slot], null);
    expect((await op("POST", `/api/work-items/${todo}/comments`, { body: `~${tagged.slice(0, 8)} look at this` })).status).toBeLessThan(300);
    expect(behind(tagged)).toEqual([s.op.slot, s.other.slot].sort());
  });

  it("a delegation that lands in a live session brings its delegator's people to it", async () => {
    const todo = await openTodo("a landing");
    expect((await op("POST", `/api/work-items/${todo}/comments`, { body: "@alice start" })).status).toBeLessThan(300);
    const live = await woken(todo);
    const delegator = await chat(null, [s.other.slot], null);
    const landed = await tool(delegator, "POST", "/api/delegations", { employee: "alice", task: "carry on", workItemId: todo });
    expect(landed.status, landed.text).toBeLessThan(300);
    expect(landed.body.sessionId).toBe(live);
    expect(behind(live)).toEqual([s.op.slot, s.other.slot].sort());
  });

  it("a session made under a parent has the people behind the parent beside the one who made it", async () => {
    const parent = await chat("alice", [s.other.slot], null);
    const made = await op("POST", "/api/sessions", { prompt: "x", employee: "alice", parentSessionId: parent });
    expect(made.status, made.text).toBeLessThan(300);
    expect(behind(made.body.id as string)).toEqual([s.op.slot, s.other.slot].sort());
  });

  it("a console opened from a chat has the person who opened it and the chat's people behind it", async () => {
    const parent = await chat("alice", [s.other.slot], null);
    const opened = await op("POST", "/api/terminals", { hostId: "local", parentSessionId: parent });
    expect(opened.status, opened.text).toBe(201);
    expect(behind(opened.body.id as string)).toEqual([s.op.slot, s.other.slot].sort());
  });
});

describe("who stands for whom, asked when it is needed", () => {
  const planners = async (like: () => Promise<string>): Promise<number> =>
    (await tool(await like(), "POST", "/api/delegations", { employee: s.planner, task: "what is on the board" })).status;

  it("a disabled account stands for nobody, and the same account standing again brings it back", async () => {
    const mine = () => chat("alice", [s.op.slot]);
    expect(await planners(mine)).toBeLessThan(300);
    h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(s.op.id);
    try {
      expect(await planners(mine)).toBe(409);
    } finally {
      h.db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(s.op.id);
    }
    expect(await planners(mine)).toBeLessThan(300);
  });

  it("@operator is the operator's and nobody else's: it does not reach the other owner's employee", async () => {
    const operators = () => chat("alice", ["@operator"]);
    const samsOwn = () => chat("alice", [s.other.slot]);
    const reachesSams = async (like: () => Promise<string>): Promise<number> =>
      (await tool(await like(), "POST", "/api/delegations", { employee: s.sams, task: "what is on the board" })).status;
    expect(await reachesSams(operators)).toBe(409);
    expect(await reachesSams(samsOwn)).toBeLessThan(300);
  });

  it("its own board holds nothing back only while its person is an active owner", async () => {
    const marks = await import("../../calendar/privacy/marks.js");
    const theirs = await chat(s.sams, [s.other.slot], s.other.slot);
    expect(marks.carriesOnlyItsOwnBoard(h.db, theirs)).toBe(true);
    h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(s.other.id);
    try {
      expect(marks.carriesOnlyItsOwnBoard(h.db, theirs)).toBe(false);
      expect(marks.boardsHeldBack(h.db, theirs)).toEqual(marks.boardsOfSession(h.db, theirs));
    } finally {
      h.db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(s.other.id);
    }
    expect(marks.carriesOnlyItsOwnBoard(h.db, theirs)).toBe(true);
  });

  it("a copy is the person's to make: a personal employee may not make one, so the route's employee argument is a second line behind that refusal", async () => {
    const planner = await chat(s.planner);
    const colleague = await chat("alice", ["@operator"]);
    // Copying is a standing place (it takes every mark), so the mark gate refuses it before the route is reached: the route's
    // own check of what the copy would act for (`requesterFromCaller` with the source's employee) cannot be reached by a session.
    const copy = await tool(planner, "POST", `/api/sessions/${colleague}/duplicate`, {});
    expect([copy.status, copy.body.code]).toEqual([403, "private_mark"]);
  });
});

describe("a refusal says why", () => {
  it("tells the planner why its own child's chat is closed to it, and a chat it may not read stays not found", async () => {
    const planner = await chat(s.planner);
    const started = await tool(planner, "POST", "/api/sessions", { prompt: "ask operations", employee: "alice" });
    const child = started.body.id as string;
    expect((await sam("POST", `/api/sessions/${child}/message`, { message: "look at this" })).status).toBeLessThan(300);
    for (const [url, body] of [
      [`/api/sessions/${child}/message`, { message: "anything?" }],
      [`/api/sessions/${child}/scheduled-messages`, { message: "anything?", sendAt: new Date(Date.now() + 3_600_000).toISOString() }],
    ] as const) {
      const closed = await tool(planner, "POST", url, body);
      expect([url, closed.status, closed.body.code]).toEqual([url, 409, "personal_employee"]);
      expect(closed.body.error).toMatch(/somebody else behind it/);
      expect(closed.body.error).toMatch(/new chat/);
    }
    // A chat of the other owner's that it may not read is not there for it, and says nothing of why.
    const theirs = await chat("alice", [s.other.slot], s.other.slot);
    (await import("../../calendar/privacy/marks.js")).recordMarks(h.db, theirs, [s.otherBoard]);
    const hidden = await tool(planner, "POST", `/api/sessions/${theirs}/message`, { message: "hello" });
    expect([hidden.status, hidden.body.error]).toEqual([404, "Not found"]);
  });

  it("tells the planner, delegating to a colleague already working a Todo, why that session cannot take the brief", async () => {
    // The colleague's session on the Todo has the other owner behind it, so the brief would land in a chat the planner may not write into.
    const todo = (await op("POST", "/api/work-items", { title: `Brief ${Math.random()}`, department: "ops" })).body.workItem.id as string;
    // The planner is the one delegating from it, so it is the Todo's assignee.
    h.db.prepare("UPDATE work_items SET assignee = ? WHERE id = ?").run(s.planner, todo);
    const working = await chat("alice", ["@operator", s.other.slot]);
    h.db.prepare("UPDATE sessions SET work_item_id = ?, status = 'waiting' WHERE id = ?").run(todo, working);
    const planner = await chat(s.planner);
    const closed = await tool(planner, "POST", "/api/delegations", { workItemId: todo, employee: "alice", task: "what is on the board?" });
    expect([closed.status, closed.body.code, closed.body.workItemId]).toEqual([409, "personal_employee", todo]);
    expect(closed.body.error).toBe(
      `alice's session on Todo ${todo} cannot be written into: that chat has somebody else behind it, or dates from before the gateway recorded who writes in a chat, `
      + "and a personal employee messages no such chat. Start a new chat for it, which is free; delegate with freshSession: true to start another",
    );
    // Without a personal employee in the way it is the private-board wording, which says nothing of who is behind the chat.
    const alone = await chat("alice", ["@operator"]);
    h.db.prepare("UPDATE sessions SET work_item_id = NULL WHERE id = ?").run(working);
    h.db.prepare("UPDATE sessions SET work_item_id = ?, status = 'waiting' WHERE id = ?").run(todo, alone);
    const clear = await tool(planner, "POST", "/api/delegations", { workItemId: todo, employee: "alice", task: "what is on the board?" });
    expect(clear.body.code).not.toBe("personal_employee");
  });

  it("tells whoever asks to reach a personal employee with somebody else behind them what the rule is", async () => {
    const taken = await chat("alice", ["@operator", s.other.slot]);
    const refusedDelegation = await tool(taken, "POST", "/api/delegations", { employee: s.planner, task: "x" });
    expect([refusedDelegation.status, refusedDelegation.body.code]).toEqual([409, "personal_employee"]);
    expect(refusedDelegation.body.error).toMatch(/nobody else behind it/);
    expect(refusedDelegation.body.error).toMatch(/somebody else behind it/);
    expect(refusedDelegation.body.error).toMatch(/Start a new chat and ask from there/);
  });
});

describe("a remote connector's account", () => {
  const toPlanner = async (from: string): Promise<number> =>
    (await tool(from, "POST", "/api/delegations", { employee: s.planner, task: "what is on the board" })).status;

  it("is the email it was verified by, which is the account that has it now: used before the account, it recovers with it", async () => {
    const { ensureRemoteMcpAnchor } = await import("../../gateway/remote-mcp/principal.js");
    const email = h.db.prepare("SELECT email FROM users WHERE id = ?").pluck().get(s.op.id) as string;
    // Used before its account was made: nobody has the email.
    h.db.prepare("UPDATE users SET email = ? WHERE id = ?").run("was-olive@example.test", s.op.id);
    const anchor = ensureRemoteMcpAnchor(email, "claude");
    expect(behind(anchor.id)).toEqual([`email:${email}`]);
    const started = await tool(anchor.id, "POST", "/api/delegations", { employee: "alice", task: "x" });
    expect(started.status, started.text).toBeLessThan(300);
    const child = started.body.sessionId as string;
    expect(behind(child)).toEqual([`email:${email}`]);
    expect([await toPlanner(anchor.id), await toPlanner(child)]).toEqual([409, 409]);
    // The account is made (the email is Olive's, and she is the confirmed operator): the same rows, now hers.
    h.db.prepare("UPDATE users SET email = ? WHERE id = ?").run(email, s.op.id);
    ensureRemoteMcpAnchor(email, "claude");
    expect(behind(anchor.id)).toEqual([`email:${email}`]);
    expect([await toPlanner(anchor.id), await toPlanner(child)].map((status) => status < 300)).toEqual([true, true]);
    // The email belongs to the other owner: neither works.
    h.db.prepare("UPDATE users SET email = ? WHERE id = ?").run("was-olive@example.test", s.op.id);
    h.db.prepare("UPDATE users SET email = ? WHERE id = ?").run(email, s.other.id);
    try {
      expect([await toPlanner(anchor.id), await toPlanner(child)]).toEqual([409, 409]);
    } finally {
      h.db.prepare("UPDATE users SET email = ? WHERE id = ?").run(s.other.email, s.other.id);
      h.db.prepare("UPDATE users SET email = ? WHERE id = ?").run(email, s.op.id);
    }
  });
});

describe("a chat from before the table, written in once", () => {
  /** A chat as one from before the upgrade: nothing in the table for it, and that is the whole of what it has. */
  const oldChat = (): Promise<string> => chat("alice", "none");
  /** What a write must leave: the writer, and the doubt that was there before. */
  const staysDoubted = async (id: string, writer: string): Promise<void> => {
    expect(behind(id)).toEqual([writer, "unrecorded"].sort());
    expect(await reachesPlanner(() => Promise.resolve(id))).toEqual(NONE);
  };

  it("is not made clean by what is added to it: the first people added come with unknown", () => {
    const id = Math.random().toString();
    const stored = h.db.prepare("INSERT INTO sessions (id, engine, source, source_ref, session_key, status, created_at, last_activity) VALUES (?, 'claude', 'web', ?, ?, 'idle', ?, ?)");
    const now = new Date().toISOString();
    stored.run(id, id, id, now, now);
    sessionPeople.addPeople(h.db, id, ["@operator"]);
    expect(sessionPeople.peopleOf(h.db, id).sort()).toEqual(["@operator", "unrecorded"]);
    // One that has a list is added to as it is, and the one that makes the session starts it clean.
    sessionPeople.addPeople(h.db, id, [s.other.slot]);
    expect(sessionPeople.peopleOf(h.db, id).sort()).toEqual(["@operator", s.other.slot, "unrecorded"].sort());
    const fresh = Math.random().toString();
    stored.run(fresh, fresh, fresh, now, now);
    sessionPeople.startPeople(h.db, fresh, ["@operator"]);
    expect(sessionPeople.peopleOf(h.db, fresh)).toEqual(["@operator"]);
  });

  it("stays doubted when the operator writes in it: a message from a session and from a browser", async () => {
    const bySession = await oldChat();
    const sender = await chat("alice", ["@operator"]);
    expect((await tool(sender, "POST", `/api/sessions/${bySession}/message`, { message: "hello" })).status).toBeLessThan(300);
    await staysDoubted(bySession, "@operator");
    const byBrowser = await oldChat();
    expect((await op("POST", `/api/sessions/${byBrowser}/message`, { message: "hello" })).status).toBeLessThan(300);
    await staysDoubted(byBrowser, s.op.slot);
  });

  it("stays doubted when a tag wakes it", async () => {
    const todo = (await op("POST", "/api/work-items", { title: "Tagged", department: "ops" })).body.workItem.id as string;
    const old = await oldChat();
    h.db.prepare("UPDATE sessions SET work_item_id = ? WHERE id = ?").run(todo, old);
    expect((await op("POST", `/api/work-items/${todo}/comments`, { body: "@alice have a look" })).status).toBeLessThan(300);
    expect(behind(old)).toContain(s.op.slot);
    await staysDoubted(old, s.op.slot);
  });

  it("stays doubted when a child replies to it", async () => {
    const { notifyParentSessionAndWait } = await import("../../sessions/callbacks.js");
    await pointDeliveriesAtTheWorld();
    const parent = await oldChat();
    const child = registry.createSession({
      engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, sessionKey: `web:${Math.random()}`, employee: "alice",
      parentSessionId: parent, people: ["@operator"],
    } as never);
    registry.updateSession(child.id, { attemptToken: "attempt-old" });
    await notifyParentSessionAndWait(registry.getSession(child.id)!, { result: "done" }, { alwaysNotify: true });
    for (let i = 0; i < 30 && !h.db.prepare("SELECT 1 FROM callback_deliveries WHERE target_session_id = ? AND status = 'accepted'").get(parent); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    await staysDoubted(parent, "@operator");
  });

  it("stays doubted when a connector's message goes into it, whoever it says it is", async () => {
    const { SessionManager } = await import("../../sessions/manager.js");
    const engine = { name: "claude", run: async () => ({ sessionId: "e1", result: "ANSWER" }), isAlive: () => false, kill: () => {}, killAll: () => {} };
    const config = { ...h.context.getConfig(), engines: { default: "claude", claude: { bin: "claude", model: "sonnet" } }, cron: {} } as any;
    const manager = new SessionManager(config, new Map([["claude", engine as never]]), "boot");
    const connector = { name: "telegram", sendMessage: async () => "1", replyMessage: async () => "1", reconstructTarget: (x: unknown) => x, getCapabilities: () => ({}) };
    const route = (key: string, options: Record<string, unknown>): Promise<unknown> => manager.route(
      { connector: "telegram", source: "telegram", sessionKey: key, replyContext: {}, channel: "C1", user: "x", userId: "x", text: "hi", attachments: [], raw: {} } as never,
      connector as never, options as never,
    );
    const named = await oldChat();
    h.db.prepare("UPDATE sessions SET session_key = ? WHERE id = ?").run("telegram:old-named", named);
    await route("telegram:old-named", { behind: sessionPeople.OPERATOR_BEHIND });
    await staysDoubted(named, "@operator");
    // A way in that forgets to say who wrote counts as somebody else, and leaves a chat with nothing as it was.
    const silent = await oldChat();
    h.db.prepare("UPDATE sessions SET session_key = ? WHERE id = ?").run("telegram:old-silent", silent);
    await route("telegram:old-silent", {});
    expect(behind(silent)).toEqual(["unknown", "unrecorded"]);
    const known = await chat("alice", ["@operator"]);
    h.db.prepare("UPDATE sessions SET session_key = ? WHERE id = ?").run("telegram:known", known);
    await route("telegram:known", {});
    expect(behind(known)).toEqual(["@operator", "unknown"]);
  });
});

describe("a session from before the records, with a choice confirmed", () => {
  /** A session as one from before the upgrade: no row, and the standing it was given when it was made. */
  async function old(requester: { source: "connector" | "dispatch" | "started"; scopeBoard: string | null }): Promise<string> {
    const { recordRequester } = await import("../../calendar/privacy/requesters.js");
    const made = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, sessionKey: `web:${Math.random()}`, employee: "alice" } as never);
    recordRequester(h.db, made.id, { person: "@operator", ...requester });
    return made.id;
  }
  const actsFor = async (id: string) => (await import("../../calendar/privacy/requesters.js")).requesterOf(h.db, id)?.person;
  const planners = async (id: string): Promise<number> =>
    (await tool(id, "POST", "/api/delegations", { employee: s.planner, task: "what is on the board" })).status;

  it("an old connector chat and an old dispatched session take a message from the operator, still act for them, and still reach no planner", async () => {
    for (const requester of [{ source: "connector", scopeBoard: null }, { source: "dispatch", scopeBoard: s.opBoard }] as const) {
      const id = await old(requester);
      expect(await actsFor(id)).toBe("@operator");
      expect((await op("POST", `/api/sessions/${id}/message`, { message: "carry on" })).status).toBeLessThan(300);
      expect(behind(id)).toEqual([s.op.slot, "unrecorded"].sort());
      expect([requester.source, await actsFor(id)]).toEqual([requester.source, "@operator"]);
      expect([requester.source, await planners(id)]).toEqual([requester.source, 409]);
    }
    // And one the operator's connector writes in, which is the operator's own door.
    const { SessionManager } = await import("../../sessions/manager.js");
    const engine = { name: "claude", run: async () => ({ sessionId: "e1", result: "ANSWER" }), isAlive: () => false, kill: () => {}, killAll: () => {} };
    const config = { ...h.context.getConfig(), engines: { default: "claude", claude: { bin: "claude", model: "sonnet" } }, cron: {} } as any;
    const manager = new SessionManager(config, new Map([["claude", engine as never]]), "boot");
    const connector = { name: "telegram", sendMessage: async () => "1", replyMessage: async () => "1", reconstructTarget: (x: unknown) => x, getCapabilities: () => ({}) };
    const id = await old({ source: "connector", scopeBoard: null });
    h.db.prepare("UPDATE sessions SET session_key = ? WHERE id = ?").run("telegram:old-operator", id);
    await (await import("../../gateway/connector-route.js")).routeConnectorMessage(manager, { connector: "telegram", source: "telegram", sessionKey: "telegram:old-operator", replyContext: {}, channel: "C1", user: "x", userId: "x", text: "hi", attachments: [], raw: {} } as never, connector as never);
    expect(behind(id)).toEqual(["@operator", "unrecorded"]);
    expect([await actsFor(id), await planners(id)]).toEqual(["@operator", 409]);
  });

  it("a new chat of the operator's that an old session replies into keeps its standing", async () => {
    const fresh = await chat("alice", [s.op.slot]);
    const older = await old({ source: "started", scopeBoard: null });
    expect((await tool(older, "POST", `/api/sessions/${fresh}/message`, { message: "here is the answer" })).status).toBeLessThan(300);
    expect(behind(fresh)).toEqual([s.op.slot, "unrecorded"].sort());
    expect(await actsFor(fresh)).toBe("@operator");
  });

  it("an old chat loses its standing once another owner, or a browser with no account, writes in it", async () => {
    const bySam = await old({ source: "connector", scopeBoard: null });
    expect((await sam("POST", `/api/sessions/${bySam}/message`, { message: "do it" })).status).toBeLessThan(300);
    expect(await actsFor(bySam)).toBeUndefined();
    const byBrowser = await old({ source: "connector", scopeBoard: null });
    const paired = await world.pairBrowser(h);
    expect((await h.request("POST", `/api/sessions/${byBrowser}/message`, { cookie: paired, body: { message: "do it" } })).status).toBeLessThan(300);
    expect(behind(byBrowser)).toEqual(["unknown", "unrecorded"]);
    expect(await actsFor(byBrowser)).toBeUndefined();
  });
});

describe("an answer told at the next boot", () => {
  /** A question a chat asked of a Todo, whose chat is gone when the answer comes, so the Todo's owner is told at boot. */
  async function answeredAfterTheAskerIsGone(answer: typeof sam): Promise<{ todo: string; asker: string; id: string }> {
    const svc = await import("../../decisions/service.js");
    const todo = (await op("POST", "/api/work-items", { title: "ask", department: "ops" })).body.workItem.id as string;
    const delegated = await op("POST", "/api/delegations", { employee: "alice", task: "x", workItemId: todo });
    const asker = delegated.body.sessionId as string;
    const asked = await tool(asker, "POST", "/api/decisions", { workItemId: todo, question: "Which?", options: [{ label: "A" }, { label: "B" }] });
    const id = asked.body?.decision?.id as string;
    expect(id, asked.text).toBeTruthy();
    h.db.prepare("UPDATE sessions SET archived_at = ? WHERE id = ?").run(new Date().toISOString(), asker);
    svc.setDecisionContextProvider(undefined);
    expect((await answer("POST", `/api/decisions/${id}/answer`, { option: 1, surface: "todo" })).status).toBeLessThan(300);
    return { todo, asker, id };
  }
  const told = async (todo: string, asker: string): Promise<string[]> => {
    const svc = await import("../../decisions/service.js");
    expect(svc.redeliverPendingOwnerAnswers(h.context)).toBeGreaterThan(0);
    const now = registry.listSessionsByWorkItem(todo).filter((session) => session.employee === "alice" && session.id !== asker);
    expect(now).toHaveLength(1);
    return behind(now[0]!.id);
  };
  const reaches = async (id: string): Promise<number> =>
    (await tool(id, "POST", "/api/delegations", { employee: s.planner, task: "what is on the board" })).status;

  it("carries who answered, not 'the operator' for every owner's answer", async () => {
    const bySam = await answeredAfterTheAskerIsGone(sam);
    expect(h.db.prepare("SELECT answered_by FROM decisions WHERE id = ?").pluck().get(bySam.id)).toBe("operator");
    expect(JSON.parse(h.db.prepare("SELECT answered_behind FROM decisions WHERE id = ?").pluck().get(bySam.id) as string)).toEqual([s.other.slot]);
    const samsChat = await told(bySam.todo, bySam.asker);
    expect(samsChat).toEqual([s.other.slot]);
    const byOlive = await answeredAfterTheAskerIsGone(op);
    expect(await told(byOlive.todo, byOlive.asker)).toEqual([s.op.slot]);
    const chatOf = (todo: string, asker: string) => registry.listSessionsByWorkItem(todo).find((session) => session.employee === "alice" && session.id !== asker)!.id;
    expect([await reaches(chatOf(bySam.todo, bySam.asker)), await reaches(chatOf(byOlive.todo, byOlive.asker))].map((status) => status < 300)).toEqual([false, true]);
  });

  it("is told as it is given, with the person who answered behind the chat that is told", async () => {
    const svc = await import("../../decisions/service.js");
    for (const [answer, slot] of [[sam, s.other.slot], [op, s.op.slot]] as const) {
      const todo = (await op("POST", "/api/work-items", { title: "ask live", department: "ops" })).body.workItem.id as string;
      const delegated = await op("POST", "/api/delegations", { employee: "alice", task: "x", workItemId: todo });
      const asker = delegated.body.sessionId as string;
      const asked = await tool(asker, "POST", "/api/decisions", { workItemId: todo, question: "Which?", options: [{ label: "A" }, { label: "B" }] });
      h.db.prepare("UPDATE sessions SET archived_at = ? WHERE id = ?").run(new Date().toISOString(), asker);
      svc.setDecisionContextProvider(() => h.context);
      expect((await answer("POST", `/api/decisions/${asked.body.decision.id}/answer`, { option: 1, surface: "todo" })).status).toBeLessThan(300);
      const owner = registry.listSessionsByWorkItem(todo).find((session) => session.employee === "alice" && session.id !== asker);
      expect(owner, "the Todo's owner was told as the answer was given").toBeDefined();
      expect(behind(owner!.id)).toEqual([slot]);
      svc.setDecisionContextProvider(undefined);
    }
  });

  it("counts an answer recorded before the people were kept as somebody else's", async () => {
    const old = await answeredAfterTheAskerIsGone(op);
    h.db.prepare("UPDATE decisions SET answered_behind = NULL WHERE id = ?").run(old.id);
    expect(await told(old.todo, old.asker)).toEqual(["unrecorded"]);
  });
});

describe("the account is recorded, not who the operator is", () => {
  it("answers afresh after a choice is confirmed, and after a hand-over", async () => {
    const db = h.db;
    const accountRows = [s.op.slot];
    const stands = (tokens: readonly string[]) => standing.onlyPersonBehind(db, tokens, "@operator");
    expect([stands(accountRows), stands(["@operator"]), stands(["nobody"]), stands([s.other.slot]), stands(["unknown"]), stands([])])
      .toEqual([true, true, true, false, false, false]);
    // Before anything is confirmed every owner is the operator, and so is a browser that names nobody.
    const saved = db.prepare("SELECT * FROM calendar_operator_account").all() as Array<Record<string, unknown>>;
    world.forgetChoice(h);
    try {
      expect([stands([s.op.slot]), stands([s.other.slot]), stands(["unknown"]), stands(["unrecorded"])]).toEqual([true, true, true, true]);
      // Confirmed to the other account: the rows written before it are answered rightly now.
      expect((await world.confirm(h, s.other)).status).toBe(200);
      expect([stands([s.op.slot]), stands([s.other.slot]), stands(["@operator"]), stands(["unknown"]), stands(["unrecorded"])]).toEqual([false, true, true, false, false]);
      // The chosen account disabled stands for nobody, though the operator's slots still name it.
      h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(s.other.id);
      try {
        expect(stands([s.other.slot])).toBe(false);
      } finally {
        h.db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(s.other.id);
      }
    } finally {
      world.forgetChoice(h);
      for (const row of saved) {
        const columns = Object.keys(row);
        db.prepare(`INSERT INTO calendar_operator_account (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...columns.map((c) => row[c]));
      }
    }
    expect([stands([s.op.slot]), stands([s.other.slot])]).toEqual([true, false]);
  });
});

describe("a board member behind a session", () => {
  it("reaches no personal employee, a company employee's session whose question they answered included, and goes on reaching the company's", async () => {
    const dec = await import("../../decisions/service.js");
    dec.setDecisionContextProvider(() => h.context);
    const item = store.createWorkItem({ title: "Which?", department: "ops", assignee: "alice", status: "executing" } as never);
    const asker = await chat("alice", ["@operator"]);
    store.linkSession(item.id, asker);
    registry.updateSession(asker, { status: "running" });
    const asked = dec.askDecision(asker, { workItemId: item.id, question: "Which?", options: [{ label: "A" }, { label: "B" }], recommended: 1 } as never).row.id;
    const like = (): Promise<string> => chat("alice", sessionPeople.peopleOf(h.db, asker));
    expect(await reachesPlanner(like)).toEqual(ALL);
    dec.answerDecision(asked, { kind: "member", userId: s.member.userId }, { option: 1, surface: "todo" });
    expect(behind(asker)).toContain(`user:${s.member.userId}`);
    expect(await reachesPlanner(like)).toEqual(NONE);
    // It reaches the company's employees as before.
    const colleague = await chat("alice");
    expect((await tool(asker, "POST", `/api/sessions/${colleague}/message`, { message: "carry on" })).status).toBeLessThan(300);
    expect((await tool(asker, "POST", "/api/delegations", { employee: "alice", task: "carry on" })).status).toBeLessThan(300);
  });
});

describe("the gateway's own token, a connector and a paired browser", () => {
  it("is the operator and is let into nothing extra", async () => {
    const planner = await chat(s.planner);
    const theirs = await chat(s.sams, [s.other.slot], s.other.slot);
    expect((await h.operator("POST", `/api/sessions/${planner}/message`, { message: "hello" })).status).toBeLessThan(300);
    expect((await h.operator("POST", `/api/sessions/${theirs}/message`, { message: "hello" })).status).toBe(404);
    const paired = await world.pairBrowser(h);
    expect((await h.request("POST", `/api/sessions/${planner}/message`, { cookie: paired, body: { message: "hello" } })).status).toBe(404);
    // A connector's message makes a session with the operator behind it.
    const { SessionManager } = await import("../../sessions/manager.js");
    const engine = { name: "claude", run: async () => ({ sessionId: "e1", result: "ANSWER" }), isAlive: () => false, kill: () => {}, killAll: () => {} };
    const config = { ...h.context.getConfig(), engines: { default: "claude", claude: { bin: "claude", model: "sonnet" } }, cron: {} } as any;
    const manager = new SessionManager(config, new Map([["claude", engine as never]]), "boot");
    const connector = { name: "telegram", sendMessage: async () => "1", replyMessage: async () => "1", reconstructTarget: (x: unknown) => x, getCapabilities: () => ({}) };
    const key = `telegram:${Math.random()}`;
    // The way the gateway hands a connector's message to the manager, and what the session it makes says about who is behind.
    const { routeConnectorMessage } = await import("../../gateway/connector-route.js");
    const routed = await routeConnectorMessage(
      manager,
      { connector: "telegram", source: "telegram", sessionKey: key, replyContext: {}, channel: "C1", user: "x", userId: "x", text: "hi", attachments: [], raw: {} } as never,
      connector as never,
    );
    expect(behind((routed as { sessionId: string }).sessionId)).toEqual(["@operator"]);
  });
});

describe("a chat of the operator's that another owner writes in", () => {
  it("stops acting for the operator on personal things, and the other owner loses no company power", async () => {
    const { requesterOf } = await import("../../calendar/privacy/requesters.js");
    const mine = await chat("alice", [s.op.slot], "@operator");
    expect(requesterOf(h.db, mine)).toMatchObject({ person: "@operator" });
    expect((await tool(mine, "GET", `/api/work-items/${s.opTodo}`)).status).toBe(200);
    const theirs = await chat("alice", [s.op.slot], "@operator");
    expect((await sam("POST", `/api/sessions/${theirs}/message`, { message: "do it" })).status).toBeLessThan(300);
    expect(behind(theirs)).toEqual([s.op.slot, s.other.slot].sort());
    expect(requesterOf(h.db, theirs)).toBeUndefined();
    expect((await tool(theirs, "GET", `/api/work-items/${s.opTodo}`)).status).toBe(404);
    // Written in by a session that has the other owner behind it: the same.
    const second = await chat("alice", [s.op.slot], "@operator");
    const taken = await chat("alice", [s.other.slot], null);
    expect((await tool(taken, "POST", `/api/sessions/${second}/message`, { message: "do it" })).status).toBeLessThan(300);
    expect(requesterOf(h.db, second)).toBeUndefined();
    // The other owner still runs the company: a Todo on an open board is theirs to change.
    expect((await sam("POST", "/api/work-items", { title: "Company work", department: "ops" })).status).toBe(201);
  });
});

describe("a chat that acts for a person, written in by anybody who is not that person", () => {
  it("stops acting for them once a choice is confirmed: a browser with no account, and the operator in another owner's chat", async () => {
    const { requesterOf } = await import("../../calendar/privacy/requesters.js");
    const { recordWriters } = await import("../../calendar/privacy/people-writes.js");
    const paired = await world.pairBrowser(h);
    const mine = await chat("alice", [s.op.slot], "@operator");
    expect(requesterOf(h.db, mine)).toMatchObject({ person: "@operator" });
    const written = await h.request("POST", `/api/sessions/${mine}/message`, { cookie: paired, body: { message: `open ${s.opTodo} and tell me` } });
    expect(written.status, written.text).toBeLessThan(300);
    expect(behind(mine)).toContain("unknown");
    expect(requesterOf(h.db, mine)).toBeUndefined();
    expect((await tool(mine, "GET", `/api/work-items/${s.opTodo}`)).status).toBe(404);
    // Nothing else is written in the same way: the operator's own people do not make it somebody else's.
    const operators = await chat("alice", ["@operator"], "@operator");
    recordWriters(h.db, operators, ["@operator", s.op.slot]);
    expect(requesterOf(h.db, operators)).toMatchObject({ person: "@operator" });
    // The gateway's own token and the connectors, written into the other owner's chat, are somebody else there.
    const theirs = await chat("alice", [s.other.slot], s.other.slot);
    expect(requesterOf(h.db, theirs)).toMatchObject({ person: s.other.slot });
    recordWriters(h.db, theirs, ["@operator"]);
    expect(requesterOf(h.db, theirs)).toBeUndefined();
    // A chat with no row keeps acting for whom it did, and what it holds is shut to reach.
    const old = await chat("alice", "none", "@operator");
    expect(requesterOf(h.db, old)).toMatchObject({ person: "@operator" });
  });
});

/** The gateway's own delivery needs a gateway to deliver through: the one this world serves. */
async function pointDeliveriesAtTheWorld(): Promise<void> {
  const { GATEWAY_INFO_FILE } = await import("../../shared/paths.js");
  const { GATEWAY_TOKEN } = await import("./accounts-harness.js");
  fs.writeFileSync(GATEWAY_INFO_FILE, JSON.stringify({ port: Number(new URL(h.baseUrl).port), host: "127.0.0.1", token: GATEWAY_TOKEN, pid: process.pid }));
  const queue = h.context.sessionManager.getQueue();
  for (const name of ["releaseCallbackDrain", "holdForCallbackDrain", "hasInFlightItem", "isRunning", "isPaused", "clearCancelled"]) queue[name] ??= () => false;
  (await import("../../sessions/callbacks.js")).__resetCallbackRetrySweepForTest();
}

describe("a child's reply", () => {
  it("comes back to the planner's chat, accepted, through the real callback", async () => {
    const { notifyParentSessionAndWait } = await import("../../sessions/callbacks.js");
    await pointDeliveriesAtTheWorld();
    const planner = await chat(s.planner);
    const started = await tool(planner, "POST", "/api/sessions", { prompt: "ask operations", employee: "alice" });
    expect(started.status, started.text).toBeLessThan(300);
    const child = registry.getSession(started.body.id as string)!;
    expect(child.parentSessionId).toBe(planner);
    expect(behind(child.id)).toEqual(["@operator"]);
    registry.updateSession(child.id, { attemptToken: "attempt-1" });
    await notifyParentSessionAndWait(registry.getSession(child.id)!, { result: "the review moved to Friday" }, { alwaysNotify: true });
    const delivery = async (): Promise<{ kind: string; status: string } | undefined> => {
      for (let i = 0; i < 30; i++) {
        const row = h.db.prepare("SELECT delivery_kind AS kind, status FROM callback_deliveries WHERE target_session_id = ?").get(planner) as { kind: string; status: string } | undefined;
        if (row?.status === "accepted") return row;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return h.db.prepare("SELECT delivery_kind AS kind, status FROM callback_deliveries WHERE target_session_id = ?").get(planner) as { kind: string; status: string } | undefined;
    };
    expect(await delivery()).toEqual({ kind: "parent-completion", status: "accepted" });
  });

  it("carries the child's people to the session it replies to, and leaves a personal employee's own as they were", async () => {
    const { notifyParentSessionAndWait } = await import("../../sessions/callbacks.js");
    await pointDeliveriesAtTheWorld();
    // An ordinary parent: a child somebody else has written in brings them to it when it replies.
    const parent = await chat("alice", ["@operator"]);
    const made = await tool(parent, "POST", "/api/sessions", { prompt: "x", employee: "alice" });
    const child = registry.getSession(made.body.id as string)!;
    expect((await sam("POST", `/api/sessions/${child.id}/message`, { message: "look at this" })).status).toBeLessThan(300);
    registry.updateSession(child.id, { attemptToken: "attempt-parent" });
    await notifyParentSessionAndWait(registry.getSession(child.id)!, { result: "done" }, { alwaysNotify: true });
    for (let i = 0; i < 30 && !h.db.prepare("SELECT 1 FROM callback_deliveries WHERE target_session_id = ? AND status = 'accepted'").get(parent); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    expect(behind(parent)).toEqual(["@operator", s.other.slot].sort());
    expect(await reachesPlanner(() => Promise.resolve(parent))).toEqual(NONE);
    // The planner's own chat: the same reply leaves its people as they were, so what it starts afterwards is its person's own.
    const planner = await chat(s.planner);
    const asked = await tool(planner, "POST", "/api/sessions", { prompt: "x", employee: "alice" });
    const answering = registry.getSession(asked.body.id as string)!;
    expect((await sam("POST", `/api/sessions/${answering.id}/message`, { message: "look at this" })).status).toBeLessThan(300);
    registry.updateSession(answering.id, { attemptToken: "attempt-planner" });
    await notifyParentSessionAndWait(registry.getSession(answering.id)!, { result: "done" }, { alwaysNotify: true });
    for (let i = 0; i < 30 && !h.db.prepare("SELECT 1 FROM callback_deliveries WHERE target_session_id = ? AND status = 'accepted'").get(planner); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    expect(behind(planner)).toEqual(["@operator"]);
    const next = await tool(planner, "POST", "/api/sessions", { prompt: "y", employee: "alice" });
    expect(behind(next.body.id as string)).toEqual(["@operator"]);
  });

  it("still comes back when somebody else has written in the child, though the planner may write to it no more", async () => {
    const { notifyParentSessionAndWait } = await import("../../sessions/callbacks.js");
    await pointDeliveriesAtTheWorld();
    const planner = await chat(s.planner);
    const started = await tool(planner, "POST", "/api/sessions", { prompt: "ask operations", employee: "alice" });
    const child = registry.getSession(started.body.id as string)!;
    expect((await sam("POST", `/api/sessions/${child.id}/message`, { message: "ask the planner for the board" })).status).toBeLessThan(300);
    expect(behind(child.id)).toEqual(["@operator", s.other.slot].sort());
    // The chat is closed to the employee that started it ...
    expect(refused(await tool(planner, "POST", `/api/sessions/${child.id}/message`, { message: "anything?" }))).toBe(true);
    // ... which still gets the reply.
    registry.updateSession(child.id, { attemptToken: "attempt-2" });
    await notifyParentSessionAndWait(registry.getSession(child.id)!, { result: "done" }, { alwaysNotify: true });
    for (let i = 0; i < 30 && !h.db.prepare("SELECT 1 FROM callback_deliveries WHERE target_session_id = ? AND status = 'accepted'").get(planner); i++) await new Promise((resolve) => setTimeout(resolve, 100));
    expect(h.db.prepare("SELECT delivery_kind FROM callback_deliveries WHERE target_session_id = ? AND status = 'accepted'").pluck().all(planner)).toEqual(["parent-completion"]);
  });
});

describe("asked on every message", () => {
  it("is one indexed read, and no walk up the parents", async () => {
    const plan = h.db.prepare("EXPLAIN QUERY PLAN SELECT person FROM session_people WHERE session_id = ? ORDER BY added_at, person").all("x") as Array<{ detail: string }>;
    expect(plan.map((row) => row.detail).join("\n")).toMatch(/SEARCH session_people USING (COVERING )?INDEX sqlite_autoindex_session_people_1/);
    const parent = await chat("alice", [s.other.slot]);
    const deep = (await tool(parent, "POST", "/api/sessions", { prompt: "x", employee: "alice" })).body.id as string;
    // The parent's people were copied when it was made: take them away from the parent and the child is judged as it was.
    h.db.prepare("DELETE FROM session_people WHERE session_id = ?").run(parent);
    expect(standing.sessionHasOnlyPersonBehind(h.db, deep, "@operator")).toBe(false);
  });
});
