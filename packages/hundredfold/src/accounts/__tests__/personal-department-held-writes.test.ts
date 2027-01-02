import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-personal-department-held-writes-"));

vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
// The engine's version has passed its check: a start on one that has not is refused first (member-todo-start-held.test.ts).
vi.mock("../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => "9.9.9" }));

/**
 * T114 (call C93), the writes a held session makes that its member's own routes judge by role, or by who made a thing: a held
 * session writes nothing its member's own route refuses, read again at the write; it edits what it made or holds; its words
 * into another of its person's chats are sent as anybody's are; and what it wrote is its member's for good.
 */

const NOT_THERE = "Not available to this assistant";

let h: BoardHarness;
let w: typeof import("./personal-world.js");
let world: typeof import("./operator-world.js");
let s: PersonalWorld;
let cleo: Member;
let dana: Member;
let cleoBoard: string;
let registry: typeof import("../../sessions/registry.js");
let store: typeof import("../../work-items/store.js");
let identity: typeof import("../../mcp/identity.js");
let standing: typeof import("../../sessions/held/standing.js");
let stopRouting: () => void;

const PLANNER = "cleos-planner";
const SCRIBE = "cleos-scribe";

beforeAll(async () => {
  world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  cleo = await h.join("cleo2@example.test", "collaborator", "ops", "Cleo");
  (await import("../../sessions/held/version-gate.js")).writeGate("claude", "9.9.9", "passed");
  // A start is asked about the member's assistants first, as a chat is.
  expect((await world.asOwner(h, s.op, "PUT", `/api/people/${cleo.userId}/employee-allowance`, { limitUsd: 100, engines: ["claude"], models: ["sonnet"] })).status).toBe(200);
  dana = await h.join("dana2@example.test", "collaborator", "ops", "Dana");
  cleoBoard = (await h.as(cleo, "GET", "/api/member/boards/personal")).body.department as string;
  await w.makePersonalEmployee(h, cleoBoard, `user:${cleo.userId}`, PLANNER);
  await w.makePersonalEmployee(h, cleoBoard, `user:${cleo.userId}`, SCRIBE);
  const danaBoard = (await h.as(dana, "GET", "/api/member/boards/personal")).body.department as string;
  await w.makePersonalEmployee(h, danaBoard, `user:${dana.userId}`, "danas-planner");
  await w.makePersonalEmployee(h, cleoBoard, `user:${cleo.userId}`, "cleos-third");
  await w.reloadOrg(h);
  for (const who of [cleo, dana, s.member]) expect((await h.as(who, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
  registry = await import("../../sessions/registry.js");
  store = await import("../../work-items/store.js");
  identity = await import("../../mcp/identity.js");
  standing = await import("../../sessions/held/standing.js");
  (await import("../../gateway/org-personal.js")).installPersonalEmployeeGuard();
  stopRouting = (await import("../../gateway/todo-comment-routing.js")).installTodoCommentRouting(h.context);
}, 120_000);
afterAll(async () => { stopRouting?.(); await h?.close(); });

const asSession = (id: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});
const as = (id: string, method: string, url: string, body?: unknown) =>
  h.request(method, url, { bearer: true, headers: asSession(id), ...(body === undefined ? {} : { body }) });

function heldSession(m: Member, employee: string): string {
  const person = `user:${m.userId}`;
  const grant = (standing.holdDecision(h.db, person, "held-chat") as { grant: { person: string; toolset: "held-chat"; tools: string[] } }).grant;
  return registry.createSession({
    engine: "claude", source: "web", sourceRef: `held-writes:${Math.random()}`, sessionKey: `held-writes:${Math.random()}`, employee, held: grant, people: [person],
  } as never).id;
}

/** A Todo on the shared board, put on this member's calendar by the operator. */
async function onCalendarOf(m: Member, title: string): Promise<string> {
  const made = await h.operator("POST", "/api/work-items", { title, department: "ops" });
  expect(made.status, made.text).toBe(201);
  const id = made.body.workItem.id as string;
  const version = (await h.operator("GET", `/api/work-items/${id}/schedule`)).body.version as number;
  const placed = await h.operator("PATCH", `/api/work-items/${id}/schedule`, { expectedVersion: version, owner: `user:${m.userId}`, estimateMin: 30 });
  expect(placed.status, placed.text).toBe(200);
  return id;
}

const versionOf = async (m: Member, id: string): Promise<number> => (await h.as(m, "GET", `/api/member/todos/${id}/schedule`)).body.version as number;

describe("what a held session writes of a Todo's schedule, judged by its member's role at the write", () => {
  const PATCHES: Array<[string, Record<string, unknown>]> = [
    ["an estimate", { estimateMin: 45 }],
    ["a hard deadline", { deadlineKind: "hard" }],
    ["automatic scheduling", { autoSchedule: true }],
    ["a fixed start", { fixedStart: "2031-05-05T09:00:00.000Z" }],
  ];

  it("refuses what the member's own route refuses, a viewer's agent included, and allows what it allows", async () => {
    const mel = heldSession(s.member, "mels-planner");
    const cleoEmployee = heldSession(cleo, PLANNER);
    for (const [name, patch] of PATCHES) {
      const todo = await onCalendarOf(s.member, `Mel's ${name}`);
      const version = await versionOf(s.member, todo);
      // The member's own route is the measure: a viewer is refused.
      const own = await h.as(s.member, "PATCH", `/api/member/todos/${todo}/schedule`, { ...patch, expectedVersion: version });
      expect([name, own.status]).toEqual([name, 403]);
      const held = await as(mel, "PATCH", `/api/work-items/${todo}/schedule`, { ...patch, expectedVersion: version });
      expect([name, held.status, held.text]).toEqual([name, 403, expect.any(String)]);
      expect(await versionOf(s.member, todo)).toBe(version);
    }
    // The operator-only fields are no one's but the operator's, held or not.
    const todo = await onCalendarOf(cleo, "Cleo's whole day");
    const version = await versionOf(cleo, todo);
    for (const field of ["dueDateOnly", "startDateOnly"]) {
      const held = await as(cleoEmployee, "PATCH", `/api/work-items/${todo}/schedule`, { [field]: true, expectedVersion: version });
      expect([field, held.status]).toEqual([field, 403]);
    }
    // A collaborator's employee does what the collaborator does.
    const own = await h.as(cleo, "PATCH", `/api/member/todos/${todo}/schedule`, { estimateMin: 50, expectedVersion: version });
    expect(own.status, own.text).toBe(200);
    const held = await as(cleoEmployee, "PATCH", `/api/work-items/${todo}/schedule`, { estimateMin: 55, expectedVersion: await versionOf(cleo, todo) });
    expect(held.status, held.text).toBe(200);
  });

  it("reads the role again at the write: a board its member has since lost is not written", async () => {
    const employee = heldSession(dana, "danas-planner");
    const todo = await onCalendarOf(dana, "Dana's plan");
    const version = await versionOf(dana, todo);
    const first = await as(employee, "PATCH", `/api/work-items/${todo}/schedule`, { estimateMin: 40, expectedVersion: version });
    expect(first.status, first.text).toBe(200);
    // Her role is withdrawn, between her employee's reading of the Todo and its next write.
    h.db.prepare("UPDATE board_members SET role = 'viewer' WHERE user_id = ? AND department = 'ops'").run(dana.userId);
    const demoted = await as(employee, "PATCH", `/api/work-items/${todo}/schedule`, { estimateMin: 90, expectedVersion: store.getWorkItem(todo)!.version });
    expect([403, 404], demoted.text).toContain(demoted.status);
    const row = h.db.prepare("SELECT * FROM board_members WHERE user_id = ? AND department = 'ops'").get(dana.userId) as Record<string, unknown>;
    h.db.prepare("DELETE FROM board_members WHERE user_id = ? AND department = 'ops'").run(dana.userId);
    const lost = await as(employee, "PATCH", `/api/work-items/${todo}/schedule`, { estimateMin: 90, expectedVersion: store.getWorkItem(todo)!.version });
    expect([403, 404], lost.text).toContain(lost.status);
    expect((await h.operator("GET", `/api/work-items/${todo}/schedule`)).body.estimateMin).toBe(40);
    h.db.prepare("INSERT INTO board_members (user_id, department, role, granted_by, granted_at) VALUES (?, 'ops', 'collaborator', ?, ?)").run(dana.userId, row.granted_by, row.granted_at);
  });
});

describe("what a held session writes of a Todo's blocks and repeats, judged as its member's own route judges them", () => {
  async function blockOf(m: Member, todo: string): Promise<string> {
    const made = await h.as(m, "POST", "/api/calendar/blocks", { todoId: todo, start: "2031-06-02T10:00:00.000Z", end: "2031-06-02T10:30:00.000Z" });
    expect(made.status, made.text).toBe(201);
    return made.body.block.id as string;
  }

  it("records time done only where its member may change the Todo, and places and moves blocks as the member's own calendar does", async () => {
    const mel = heldSession(s.member, "mels-planner");
    const todo = await onCalendarOf(s.member, "Mel's block");
    const block = await blockOf(s.member, todo);
    // Time done is the Todo's own field: a viewer's own route refuses it, so does their employee.
    const own = await h.as(s.member, "PATCH", `/api/calendar/blocks/${block}`, { doneMin: 10 });
    expect([own.status, own.text.slice(0, 80)]).toEqual([403, expect.any(String)]);
    const held = await as(mel, "PATCH", `/api/calendar/blocks/${block}`, { doneMin: 10 });
    expect([held.status, held.text.slice(0, 80)]).toEqual([403, expect.any(String)]);
    // Moving the block is the calendar's, the viewer's own route and so their employee's.
    const moved = await h.as(s.member, "PATCH", `/api/calendar/blocks/${block}`, { start: "2031-06-02T11:00:00.000Z", end: "2031-06-02T11:30:00.000Z" });
    const heldMoved = await as(mel, "PATCH", `/api/calendar/blocks/${block}`, { start: "2031-06-02T12:00:00.000Z", end: "2031-06-02T12:30:00.000Z" });
    expect([moved.status, heldMoved.status]).toEqual([200, 200]);
    // And a collaborator's employee records time done, as the collaborator does.
    const own2 = await onCalendarOf(cleo, "Cleo's block");
    const cleoBlock = await blockOf(cleo, own2);
    const cleoEmployee = heldSession(cleo, PLANNER);
    expect((await as(cleoEmployee, "PATCH", `/api/calendar/blocks/${cleoBlock}`, { doneMin: 10 })).status).toBe(200);
    // Read again at the write: the same employee, with the role gone, does not.
    h.db.prepare("UPDATE board_members SET role = 'viewer' WHERE user_id = ? AND department = 'ops'").run(cleo.userId);
    try {
      const after = await as(cleoEmployee, "PATCH", `/api/calendar/blocks/${cleoBlock}`, { doneMin: 20 });
      expect(after.status, after.text).toBe(403);
    } finally {
      h.db.prepare("UPDATE board_members SET role = 'collaborator' WHERE user_id = ? AND department = 'ops'").run(cleo.userId);
    }
  });

  it("skips an occurrence only where its member may close the Todo", async () => {
    const employee = heldSession(cleo, PLANNER);
    const made = await h.as(cleo, "POST", "/api/calendar/series", {
      board: "ops", template: { title: "Water the plants", estimateMin: 15 }, rule: { freq: "daily", interval: 1 }, kind: "skippable", leadMin: 0,
    });
    expect(made.status, made.text).toBe(201);
    const [first, second] = [made.body.series.occurrences[0].todoId as string, made.body.series.occurrences[1]?.todoId as string | undefined];
    // A collaborator skips; so does their employee, as they would.
    const skipped = await as(employee, "POST", `/api/calendar/occurrences/${first}/skip`, {});
    expect(skipped.status, skipped.text).toBe(200);
    // The role withdrawn, the member's own route refuses, and so does their employee, read again at the write.
    h.db.prepare("UPDATE board_members SET role = 'viewer' WHERE user_id = ? AND department = 'ops'").run(cleo.userId);
    try {
      const target = second ?? (await h.as(cleo, "GET", "/api/calendar/series")).body.series[0]?.occurrences?.[0]?.todoId;
      expect(target, "an occurrence still open").toBeTruthy();
      const own = await h.as(cleo, "POST", `/api/calendar/occurrences/${target}/skip`, {});
      const held = await as(employee, "POST", `/api/calendar/occurrences/${target}/skip`, {});
      expect([own.status, held.status], `${own.text} | ${held.text}`).toEqual([403, 403]);
      expect(store.getWorkItem(target as string)!.status).not.toBe("done");
    } finally {
      h.db.prepare("UPDATE board_members SET role = 'collaborator' WHERE user_id = ? AND department = 'ops'").run(cleo.userId);
    }
  });
});

describe("what a held session edits: a Todo it made or holds", () => {
  it("renames what it made or holds, and not what its person or another member made, in a tree its person may edit", async () => {
    const id = heldSession(cleo, PLANNER);
    const sibling = heldSession(cleo, SCRIBE);
    const read = async (todo: string) => (await as(id, "GET", `/api/work-items/${todo}`)).body.workItem.version as number;
    // Made by its own write.
    const made = (await as(id, "POST", "/api/work-items", { title: "Made by the agent" })).body.workItem.id as string;
    expect((await as(id, "PATCH", `/api/work-items/${made}`, { title: "Made, renamed", expectedVersion: await read(made) })).status).toBe(200);
    // Made by another of its person's employees: also made by their own department.
    expect((await as(sibling, "PATCH", `/api/work-items/${made}`, { title: "Renamed by the sibling", expectedVersion: await read(made) })).status).toBe(200);
    // Held: given to it.
    const given = (await h.as(cleo, "POST", `/api/member/boards/${cleoBoard}/todos`, { title: "Given" })).body.workItem.id as string;
    expect((await as(id, "PATCH", `/api/work-items/${given}`, { title: "Not yet", expectedVersion: await read(given) })).status).toBe(403);
    expect((await h.as(cleo, "POST", `/api/member/todos/${given}/assign`, { assignee: PLANNER })).status).toBe(200);
    expect((await as(id, "PATCH", `/api/work-items/${given}`, { title: "Now held", expectedVersion: await read(given) })).status).toBe(200);
    // Another member's Todo on the shared board: in a tree its person may edit, and not made or held by this employee.
    const theirs = (await h.as(dana, "POST", "/api/member/boards/ops/todos", { title: "Dana's own" })).body.workItem.id as string;
    const refused = await as(id, "PATCH", `/api/work-items/${theirs}`, { title: "Taken over", expectedVersion: await read(theirs) });
    expect([refused.status, refused.text]).toEqual([403, expect.any(String)]);
    expect(store.getWorkItem(theirs)!.title).toBe("Dana's own");
    // What its person made by their own hand is the person's: a read, a comment, not a rename.
    const mine = (await h.as(cleo, "POST", "/api/member/boards/ops/todos", { title: "Cleo's own" })).body.workItem.id as string;
    expect((await as(id, "PATCH", `/api/work-items/${mine}`, { title: "No", expectedVersion: await read(mine) })).status).toBe(403);
    // Another member's employee does not reach what this one made on the board they share, though it is in a tree its person may edit.
    const danaEmployee = heldSession(dana, "danas-planner");
    const shared = (await as(id, "POST", "/api/work-items", { title: "Made on the shared board", department: "ops" })).body.workItem.id as string;
    const denied = await as(danaEmployee, "PATCH", `/api/work-items/${shared}`, { title: "Not hers", expectedVersion: await read(shared) });
    expect([denied.status, denied.text]).toEqual([403, expect.any(String)]);
    expect(store.getWorkItem(shared)!.title).toBe("Made on the shared board");
  });
});

describe("its words into another of its person's chats", () => {
  async function chatOf(sender: string, employee: string): Promise<string> {
    const opened = await as(sender, "POST", "/api/sessions", { prompt: "Hello", employee });
    expect(opened.status, opened.text).toBe(201);
    return opened.body.id as string;
  }
  const messages = (chat: string) => h.db.prepare("SELECT role, content FROM messages WHERE session_id = ? ORDER BY timestamp").all(chat) as Array<{ role: string; content: string }>;

  it("is sent as a colleague's message is: framed, never as the member typing", async () => {
    const planner = heldSession(cleo, PLANNER);
    const chat = await chatOf(planner, SCRIBE);
    const sent = await as(planner, "POST", `/api/sessions/${chat}/message`, { message: "A word from the planner" });
    expect(sent.status, sent.text).toBeLessThan(300);
    const stored = messages(chat).filter((row) => row.content.includes("A word from the planner"));
    expect(stored).toHaveLength(1);
    expect(stored[0]!.role).toBe("notification");
    expect(stored[0]!.content).toContain(PLANNER);
  });

  it("takes a retry key: the same key is one message", async () => {
    const planner = heldSession(cleo, PLANNER);
    const chat = await chatOf(planner, SCRIBE);
    for (let again = 0; again < 3; again++) {
      const sent = await as(planner, "POST", `/api/sessions/${chat}/message`, { message: `Retry ${again}`, idempotencyKey: "one-send" });
      expect(sent.status, sent.text).toBeLessThan(300);
    }
    expect(messages(chat).filter((row) => /Retry \d/.test(row.content))).toHaveLength(1);
  });

  it("is held to the limit between two chats: they cannot answer each other for ever", async () => {
    const planner = heldSession(cleo, PLANNER);
    const scribe = heldSession(cleo, SCRIBE);
    let refused = 0;
    for (let turn = 0; turn < 70 && refused === 0; turn++) {
      const from = turn % 2 === 0 ? planner : scribe;
      const to = turn % 2 === 0 ? scribe : planner;
      const sent = await as(from, "POST", `/api/sessions/${to}/message`, { message: `Round ${turn}` });
      if (sent.status >= 400) refused = sent.status;
    }
    expect(refused).toBeGreaterThanOrEqual(400);
    expect(messages(planner).length + messages(scribe).length).toBeLessThan(70);
  });

  it("does not start again a chat its person stopped", async () => {
    const planner = heldSession(cleo, PLANNER);
    const chat = await chatOf(planner, SCRIBE);
    // Its person stops it.
    (await import("../../sessions/stopped-marker.js")).markSessionStopped(chat);
    const colleague = heldSession(cleo, "cleos-third");
    const sent = await as(colleague, "POST", `/api/sessions/${chat}/message`, { message: "Wake up" });
    expect(sent.status, sent.text).toBeGreaterThanOrEqual(400);
    expect(messages(chat).filter((row) => row.content.includes("Wake up"))).toHaveLength(0);
  });

  it("does not write into a chat whose hold was closed", async () => {
    const planner = heldSession(cleo, PLANNER);
    const chat = await chatOf(planner, SCRIBE);
    expect((await import("../../sessions/held/held-sessions.js")).closeHold(chat, "test")).toBe(true);
    const sent = await as(planner, "POST", `/api/sessions/${chat}/message`, { message: "Into a closed chat" });
    expect([404, 409], sent.text).toContain(sent.status);
    expect(messages(chat).filter((row) => row.content.includes("Into a closed chat"))).toHaveLength(0);
  });

  it("carries nothing it was not offered, and nothing into a chat that is not its person's", async () => {
    const planner = heldSession(cleo, PLANNER);
    const chat = await chatOf(planner, SCRIBE);
    for (const extra of [{ role: "user" }, { interrupt: true }, { supersedes: "x" }, { delivery: "now" }]) {
      const refused = await as(planner, "POST", `/api/sessions/${chat}/message`, { message: "No", ...extra });
      expect([JSON.stringify(extra), refused.status]).toEqual([JSON.stringify(extra), 400]);
    }
    const outside = registry.createSession({ engine: "claude", source: "web", sourceRef: `outside:${Math.random()}`, employee: s.outsider } as never).id;
    expect((await as(planner, "POST", `/api/sessions/${outside}/message`, { message: "Hi" })).status).toBe(404);
  });
});

describe("whose a held session's writes are, afterwards", () => {
  it("is its member's for good: the member disabled, or made an owner, changes nobody's judgement of what it wrote", async () => {
    const { heldMemberIdOf, heldSessionOfRef } = await import("../../sessions/held/author.js");
    const eve = await h.join("eve2@example.test", "collaborator", "ops", "Eve");
    const session = heldSession(eve, "eves-planner");
    const made = (await as(session, "POST", "/api/work-items", { title: "Eve's agent made this", department: "ops" })).body.workItem.id as string;
    expect(heldMemberIdOf(session)).toBe(eve.userId);
    expect(heldSessionOfRef(store.getWorkItem(made)!.sourceRef)).toBe(session);
    h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(eve.userId);
    expect(heldMemberIdOf(session)).toBe(eve.userId);
    expect(heldSessionOfRef(store.getWorkItem(made)!.sourceRef)).toBe(session);
    // The Todo it made is still read as its member's by the board hooks, the member being gone.
    const { creatorOf } = await import("../../board-hooks/actor.js");
    expect(creatorOf({ actor: "connector" } as never, store.getWorkItem(made)!)).toMatchObject({ kind: "member", member: eve.userId });
    h.db.prepare("UPDATE users SET status = 'active', instance_role = 'owner' WHERE id = ?").run(eve.userId);
    expect(heldMemberIdOf(session)).toBe(eve.userId);
    expect(creatorOf({ actor: "connector" } as never, store.getWorkItem(made)!)).toMatchObject({ kind: "member", member: eve.userId });
    // A session that is not held is nobody's but its own.
    const plain = registry.createSession({ engine: "claude", source: "web", sourceRef: `plain:${Math.random()}`, employee: "alice" } as never).id;
    expect(heldMemberIdOf(plain)).toBeUndefined();
    expect(heldSessionOfRef(`user:${eve.userId}:held-${plain}-abc`)).toBeUndefined();
    void NOT_THERE;
  });
});

describe("what it starts and delegates: judged as the start it ends in", () => {
  const closed = (todo: string) => h.db.prepare("UPDATE work_items SET status = 'done' WHERE id = ?").run(todo);
  /** A Todo on Cleo's personal board, given to this employee (by Cleo's own hand). */
  async function givenTo(employee: string, title: string, parentId?: string): Promise<string> {
    const made = await h.as(cleo, "POST", `/api/member/boards/${cleoBoard}/todos`, { title, ...(parentId ? { parentId } : {}) });
    expect(made.status, made.text).toBe(201);
    const id = made.body.workItem.id as string;
    expect((await h.as(cleo, "POST", `/api/member/todos/${id}/assign`, { assignee: employee })).status).toBe(200);
    return id;
  }
  const sessionsOn = (todo: string): number => h.db.prepare("SELECT COUNT(*) FROM sessions WHERE work_item_id = ?").pluck().get(todo) as number;

  it("starts nothing on a closed Todo: the member's start, the agent's dispatch and its delegation all answer as the ordinary route does", async () => {
    const planner = heldSession(cleo, PLANNER);
    const todo = await givenTo(SCRIBE, "Already done");
    closed(todo);
    const own = await h.as(cleo, "POST", `/api/member/todos/${todo}/start`, {});
    const dispatched = await as(planner, "POST", `/api/work-items/${todo}/dispatch`, {});
    const delegated = await as(planner, "POST", "/api/delegations", { task: "Do it again", employee: SCRIBE, workItemId: todo });
    for (const reply of [own, dispatched, delegated]) {
      expect([reply.status, reply.body.code], reply.text).toEqual([409, "TODO_NOT_DISPATCHABLE"]);
    }
    expect(sessionsOn(todo)).toBe(0);
    expect(store.getWorkItem(todo)!.status).toBe("done");
  });

  it("starts nothing in a tree that is not its member's own: a company agent anywhere in it leaves the member commenting only", async () => {
    const planner = heldSession(cleo, PLANNER);
    const root = await givenTo(SCRIBE, "Root of the tree");
    const child = await givenTo(SCRIBE, "Child of the tree", root);
    // The operator hands the root to a company employee: from then on it is no longer the member's tree.
    h.db.prepare("UPDATE work_items SET assignee = 'alice' WHERE id = ?").run(root);
    const own = await h.as(cleo, "POST", `/api/member/todos/${child}/start`, {});
    const dispatched = await as(planner, "POST", `/api/work-items/${child}/dispatch`, {});
    const delegated = await as(planner, "POST", "/api/delegations", { task: "Work on it", employee: SCRIBE, workItemId: child });
    for (const reply of [own, dispatched, delegated]) expect([reply.status, reply.body.code], reply.text).toEqual([403, "todo_not_member_editable"]);
    expect(sessionsOn(child)).toBe(0);
  });

  it("delivers the task it is given with an existing Todo, and refuses it where the Todo is already being worked", async () => {
    const planner = heldSession(cleo, PLANNER);
    const todo = await givenTo(SCRIBE, "Two halves");
    const first = await as(planner, "POST", "/api/delegations", { task: "ONLY DO THE SECOND HALF", employee: SCRIBE, workItemId: todo });
    expect(first.status, first.text).toBe(201);
    const words = h.db.prepare("SELECT content FROM messages WHERE session_id = ?").pluck().all(first.body.sessionId) as string[];
    expect(words.join("\n")).toContain("ONLY DO THE SECOND HALF");
    // Live on it already: nothing is delivered silently, it says so.
    const again = await as(planner, "POST", "/api/delegations", { task: "AND ALSO THIS", employee: SCRIBE, workItemId: todo });
    expect([again.status, again.body.code], again.text).toEqual([409, "TODO_ALREADY_EXECUTING"]);
  });

  it("leaves the Todo with its agent when the delegation is refused", async () => {
    const planner = heldSession(cleo, PLANNER);
    const todo = await givenTo(SCRIBE, "Scribe is on it");
    expect((await as(planner, "POST", `/api/work-items/${todo}/dispatch`, {})).status).toBeLessThan(300);
    const taken = await as(planner, "POST", "/api/delegations", { task: "Mine now", employee: PLANNER, workItemId: todo });
    expect([taken.status, taken.body.code], taken.text).toEqual([409, "TODO_ALREADY_EXECUTING"]);
    expect(store.getWorkItem(todo)!.assignee).toBe(SCRIBE);
  });

  it("answers a delegation sent again with its key as the first was, and makes nothing twice", async () => {
    const planner = heldSession(cleo, PLANNER);
    const first = await as(planner, "POST", "/api/delegations", { task: "Once only", employee: SCRIBE, idempotencyKey: "delegate-once" });
    expect(first.status, first.text).toBe(201);
    const again = await as(planner, "POST", "/api/delegations", { task: "Once only", employee: SCRIBE, idempotencyKey: "delegate-once" });
    expect([again.status, again.body.workItemId, again.body.sessionId], again.text).toEqual([200, first.body.workItemId, first.body.sessionId]);
    expect(h.db.prepare("SELECT COUNT(*) FROM work_items WHERE title = 'Once only'").pluck().get()).toBe(1);
    // A later session on the Todo, more recently active, is not the one the delegation started.
    const columns = (h.db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string }>).map((c) => c.name);
    const list = columns.join(", ");
    const copied = columns.map((c) => (c === "id" ? "'later-session'" : c === "created_at" || c === "last_activity" ? "'2999-01-01T00:00:00.000Z'" : c)).join(", ");
    h.db.prepare(`INSERT INTO sessions (${list}) SELECT ${copied} FROM sessions WHERE id = ?`).run(first.body.sessionId);
    const third = await as(planner, "POST", "/api/delegations", { task: "Once only", employee: SCRIBE, idempotencyKey: "delegate-once" });
    expect([third.status, third.body.sessionId], third.text).toEqual([200, first.body.sessionId]);
  });

  it("starts no second session for a keyed delegation whose session was detached from its Todo", async () => {
    const planner = heldSession(cleo, PLANNER);
    const delegate = () => as(planner, "POST", "/api/delegations", { task: "Detached since", employee: SCRIBE, idempotencyKey: "delegate-then-detach" });
    const first = await delegate();
    expect(first.status, first.text).toBe(201);
    const { workItemId, sessionId } = first.body as { workItemId: string; sessionId: string };
    const { detachSessionFromTodo } = await import("../../work-items/todo-detachments.js");
    expect(detachSessionFromTodo({ todoId: workItemId, sessionId, by: "operator" })).toMatchObject({ ok: true });
    // Back where it was made, as though never started.
    h.db.prepare("UPDATE work_items SET status = 'backlog' WHERE id = ?").run(workItemId);
    const count = () => h.db.prepare("SELECT COUNT(*) FROM sessions").pluck().get();
    const before = count();
    const again = await delegate();
    expect([again.status, again.body.workItemId, again.body.sessionId], again.text).toEqual([200, workItemId, sessionId]);
    expect(count()).toBe(before);
  });

  it("is told what became of a member's start and no session id", async () => {
    const todo = await givenTo(SCRIBE, "Start me");
    const started = await h.as(cleo, "POST", `/api/member/todos/${todo}/start`, {});
    expect(started.status, started.text).toBeLessThan(300);
    expect(started.text).not.toMatch(/sessionId|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
    const again = await h.as(cleo, "POST", `/api/member/todos/${todo}/start`, {});
    expect(again.status).toBe(409);
    expect(again.text).not.toMatch(/sessionId|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/);
  });

  it("moves to blocked only on a comment of its own that tags who the Todo waits on, as the ordinary route asks", async () => {
    const planner = heldSession(cleo, PLANNER);
    const todo = await givenTo(PLANNER, "Stuck");
    const bare = await as(planner, "POST", `/api/work-items/${todo}/status`, { status: "blocked", blockKind: "needs_input" });
    expect([bare.status, bare.body.error], bare.text).toEqual([400, expect.stringContaining("comment")]);
    expect((await as(planner, "POST", `/api/work-items/${todo}/comments`, { body: "Waiting on somebody" })).status).toBe(201);
    const untagged = await as(planner, "POST", `/api/work-items/${todo}/status`, { status: "blocked", blockKind: "needs_input" });
    expect(untagged.status, untagged.text).toBe(400);
    const tag = /@[A-Za-z0-9_]+/.exec(untagged.body.error as string)?.[0];
    expect(tag, untagged.text).toBeTruthy();
    expect((await as(planner, "POST", `/api/work-items/${todo}/comments`, { body: `Waiting on ${tag}` })).status).toBe(201);
    const blocked = await as(planner, "POST", `/api/work-items/${todo}/status`, { status: "blocked", blockKind: "needs_input" });
    expect(blocked.status, blocked.text).toBe(200);
  });
});

describe("a held session's retry key sent again with another request", () => {
  it("answers a create with the 409 the other routes answer, naming no Todo, and makes nothing", async () => {
    const planner = heldSession(cleo, PLANNER);
    const create = (title: string) => as(planner, "POST", "/api/work-items", { title, idempotencyKey: "create-twice" });
    expect((await create("Asked first")).status).toBe(201);
    const other = await create("Asked instead");
    expect([other.status, other.body], other.text).toEqual([409, { error: expect.any(String), code: "todo_create_idempotency_conflict" }]);
    expect(h.db.prepare("SELECT COUNT(*) FROM work_items WHERE title = 'Asked instead'").pluck().get()).toBe(0);
  });

  it("answers an edit with the 409 the other routes answer, and writes nothing", async () => {
    const planner = heldSession(cleo, PLANNER);
    const made = (await as(planner, "POST", "/api/work-items", { title: "Edited once" })).body.workItem.id as string;
    const edit = (title: string) => as(planner, "PATCH", `/api/work-items/${made}`, { title, expectedVersion: store.getWorkItem(made)!.version, idempotencyKey: "edit-twice" });
    expect((await edit("First name")).status).toBe(200);
    const other = await edit("Second name");
    expect([other.status, other.body], other.text).toEqual([409, { error: expect.any(String), code: "todo_idempotency_conflict", currentVersion: store.getWorkItem(made)!.version }]);
    expect(store.getWorkItem(made)!.title).toBe("First name");
  });
});

describe("whose a held session's retry key is: one chat's, for one kind of request", () => {
  const count = (title: string): number => h.db.prepare("SELECT COUNT(*) FROM work_items WHERE title = ?").pluck().get(title) as number;
  const create = (chat: string, title: string, idempotencyKey: string) => as(chat, "POST", "/api/work-items", { title, idempotencyKey });
  const delegate = (chat: string, body: Record<string, unknown>) => as(chat, "POST", "/api/delegations", { employee: SCRIBE, ...body });

  it("makes each chat its own Todo for the same key and request, and replays each to its own chat", async () => {
    const [one, two] = [heldSession(cleo, PLANNER), heldSession(cleo, PLANNER)];
    const first = await create(one, "Asked by both chats", "both-chats");
    const second = await create(two, "Asked by both chats", "both-chats");
    expect([first.status, second.status], second.text).toEqual([201, 201]);
    expect(second.body.workItem.id).not.toBe(first.body.workItem.id);
    for (const [chat, made] of [[one, first], [two, second]] as const) {
      const again = await create(chat, "Asked by both chats", "both-chats");
      expect([again.status, again.body.replayed, again.body.workItem.id], again.text).toEqual([200, true, made.body.workItem.id]);
    }
    expect(count("Asked by both chats")).toBe(2);
  });

  it("shares no key with its member's own create", async () => {
    const own = await h.as(cleo, "POST", `/api/member/boards/${cleoBoard}/todos`, { title: "Hers by hand", idempotencyKey: "hand-and-agent" });
    expect(own.status, own.text).toBe(201);
    const held = await create(heldSession(cleo, PLANNER), "Hers by agent", "hand-and-agent");
    expect(held.status, held.text).toBe(201);
  });

  it("answers a create retried from when keys were the member's, by what its member may read now, and writes nothing", async () => {
    const chat = heldSession(cleo, PLANNER);
    const actor = `user:${cleo.userId}`;
    const { createWorkItemIdempotent } = await import("../../work-items/create-idempotency.js");
    const { keyDigest, scopedKey } = await import("../member-input.js");
    const { memberSourceRef } = await import("../../work-items/member-identity.js");
    // As a held create stored it then.
    const { item } = createWorkItemIdempotent({
      title: "Made before", body: null, department: cleoBoard, createdOnBoard: cleoBoard, source: "connector",
      sourceRef: memberSourceRef(cleo.userId, `held-${chat}-${keyDigest("made-before")}`), parentId: null, createdBy: actor,
    }, scopedKey(actor, "made-before"), { autoStart: false });
    h.db.prepare("INSERT INTO work_item_auto_start (work_item_id, auto_start, updated_at) VALUES (?, 1, ?)").run(item.id, item.createdAt);
    const autoStart = () => h.db.prepare("SELECT auto_start FROM work_item_auto_start WHERE work_item_id = ?").pluck().get(item.id);

    const again = await create(chat, "Made before", "made-before");
    expect([again.status, again.body.replayed, again.body.workItem?.id], again.text).toEqual([200, true, item.id]);
    const other = await create(chat, "Asked differently", "made-before");
    expect([other.status, other.body.code], other.text).toEqual([409, "todo_create_idempotency_conflict"]);
    h.db.prepare("UPDATE work_items SET department = 'elsewhere', status = 'done', body = 'Written since' WHERE id = ?").run(item.id);
    const gone = await create(chat, "Made before", "made-before");
    expect(gone.status, gone.text).toBe(404);
    expect(gone.text).not.toContain("Written since");
    expect([autoStart(), count("Made before"), count("Asked differently")]).toEqual([1, 1, 0]);
  });

  it("keeps each chat's edit keys apart", async () => {
    const [one, two] = [heldSession(cleo, PLANNER), heldSession(cleo, PLANNER)];
    const rename = async (chat: string, title: string) => {
      const made = (await create(chat, `${title}, before`, title)).body.workItem.id as string;
      return as(chat, "PATCH", `/api/work-items/${made}`, { title, expectedVersion: store.getWorkItem(made)!.version, idempotencyKey: "rename" });
    };
    expect((await rename(one, "Renamed by one")).status).toBe(200);
    const other = await rename(two, "Renamed by two");
    expect([other.status, other.body.replayed], other.text).toEqual([200, false]);
  });

  it("starts a delegation whose key the chat already used for a create", async () => {
    const chat = heldSession(cleo, PLANNER);
    const made = await create(chat, "Noted first", "create-then-delegate");
    expect(made.status, made.text).toBe(201);
    const sent = await delegate(chat, { task: "Then worked", idempotencyKey: "create-then-delegate" });
    expect([sent.status, sent.body.replayed, typeof sent.body.sessionId], sent.text).toEqual([201, undefined, "string"]);
    expect(sent.body.workItemId).not.toBe(made.body.workItem.id);
    const again = await create(chat, "Noted first", "create-then-delegate");
    expect([again.status, again.body.workItem.id], again.text).toEqual([200, made.body.workItem.id]);
  });

  it.each([
    ["task", { task: "Another task", title: "Same title" }],
    ["title", { task: "The task", title: "Another title" }],
    ["employee", { task: "The task", title: "Same title", employee: "cleos-third" }],
  ])("refuses a delegation sent again with its key and another %s, and starts nothing", async (name, changed) => {
    const chat = heldSession(cleo, PLANNER);
    const asked = { task: "The task", title: "Same title", idempotencyKey: `delegate-another-${name}` };
    const first = await delegate(chat, asked);
    expect(first.status, first.text).toBe(201);
    const count = () => [h.db.prepare("SELECT COUNT(*) FROM sessions").pluck().get(), h.db.prepare("SELECT COUNT(*) FROM work_items").pluck().get()];
    const before = count();
    const other = await delegate(chat, { ...asked, ...changed });
    expect([other.status, other.body], other.text).toEqual([409, { error: expect.any(String), code: "todo_create_idempotency_conflict" }]);
    expect(count()).toEqual(before);
  });

  it("replays a delegation whose Todo has since been renamed", async () => {
    const chat = heldSession(cleo, PLANNER);
    const asked = { task: "Renamed after", idempotencyKey: "delegate-then-rename" };
    const first = await delegate(chat, asked);
    expect(first.status, first.text).toBe(201);
    h.db.prepare("UPDATE work_items SET title = 'Something else', body = 'Rewritten' WHERE id = ?").run(first.body.workItemId);
    const again = await delegate(chat, asked);
    expect([again.status, again.body.replayed, again.body.workItemId], again.text).toEqual([200, true, first.body.workItemId]);
  });

  it("goes on with the Todo of a delegation whose start failed, for the same request only", async () => {
    const chat = heldSession(cleo, PLANNER);
    const asked = { task: "Fails to start once", idempotencyKey: "delegate-failed-start" };
    const starts = vi.spyOn(await import("../../gateway/member-start.js"), "startPuttingInProgress")
      .mockReturnValueOnce({ ok: false, status: 503, body: { error: "not now" } } as never);
    expect((await delegate(chat, asked)).status).toBe(503);
    starts.mockRestore();
    const other = await delegate(chat, { ...asked, task: "Something else" });
    expect([other.status, other.body.code], other.text).toEqual([409, "todo_create_idempotency_conflict"]);
    const again = await delegate(chat, asked);
    expect([again.status, typeof again.body.sessionId], again.text).toEqual([201, "string"]);
    expect(count("Fails to start once")).toBe(1);
  });

  it.each([7, "", "   "])("refuses the key %j on an edit of times alone and on a delegation", async (idempotencyKey) => {
    const chat = heldSession(cleo, PLANNER);
    const made = (await as(chat, "POST", "/api/work-items", { title: "Dated" })).body.workItem.id as string;
    const version = store.getWorkItem(made)!.version;
    const edit = await as(chat, "PATCH", `/api/work-items/${made}`, { dueAt: "2031-05-05", expectedVersion: version, idempotencyKey });
    expect([edit.status, edit.body.error], edit.text).toEqual([400, expect.stringContaining("idempotencyKey")]);
    expect(store.getWorkItem(made)!.version).toBe(version);
    const sent = await delegate(chat, { task: "Badly keyed", idempotencyKey });
    expect([sent.status, sent.body.error], sent.text).toEqual([400, expect.stringContaining("idempotencyKey")]);
    expect(count("Badly keyed")).toBe(0);
  });
});

describe("dates an edit carries", () => {
  const VALUES: Array<[string, string | undefined, boolean]> = [
    ["2026-12-20T10:00:00+05:00", "2026-12-20T05:00:00.000Z", false],
    ["2026-12-20T10:00:00Z", "2026-12-20T10:00:00.000Z", false],
    ["2026-12-20", "2026-12-20T00:00:00.000Z", true],
    ["20 Dec 2026", undefined, false],
    ["2026", undefined, false],
  ];

  it("are stored as the ordinary edit stores them: an instant in its person's zone, a whole day flagged, anything else refused", async () => {
    const planner = heldSession(cleo, PLANNER);
    const made = (await as(planner, "POST", "/api/work-items", { title: "Dated" })).body.workItem.id as string;
    for (const [typed, stored, dateOnly] of VALUES) {
      const edited = await as(planner, "PATCH", `/api/work-items/${made}`, { dueAt: typed, expectedVersion: store.getWorkItem(made)!.version });
      if (stored === undefined) {
        expect([typed, edited.status], edited.text).toEqual([typed, 400]);
        continue;
      }
      expect([typed, edited.status], edited.text).toEqual([typed, 200]);
      expect([typed, store.getWorkItem(made)!.dueAt]).toEqual([typed, stored]);
      expect([typed, edited.body.workItem.dueDateOnly === true]).toEqual([typed, dateOnly]);
    }
    const start = await as(planner, "PATCH", `/api/work-items/${made}`, { startAt: "2026-12-19T08:30:00-02:00", expectedVersion: store.getWorkItem(made)!.version });
    expect(start.status, start.text).toBe(200);
    expect(store.getWorkItem(made)!.startAt).toBe("2026-12-19T10:30:00.000Z");
    for (const typed of ["20 Dec 2026", "2026"]) {
      const refused = await as(planner, "PATCH", `/api/work-items/${made}`, { startAt: typed, expectedVersion: store.getWorkItem(made)!.version });
      expect([typed, refused.status], refused.text).toEqual([typed, 400]);
    }
    const cleared = await as(planner, "PATCH", `/api/work-items/${made}`, { dueAt: null, expectedVersion: store.getWorkItem(made)!.version });
    expect(cleared.status, cleared.text).toBe(200);
    expect(store.getWorkItem(made)!.dueAt).toBeNull();
  });

  it("answers a start after the due date with a 400 that says so, and writes nothing", async () => {
    const planner = heldSession(cleo, PLANNER);
    const made = (await as(planner, "POST", "/api/work-items", { title: "Dated backwards" })).body.workItem.id as string;
    const before = store.getWorkItem(made)!;
    const held = await as(planner, "PATCH", `/api/work-items/${made}`, { startAt: "2031-01-10", dueAt: "2031-01-01", expectedVersion: before.version });
    expect([held.status, held.body], held.text).toEqual([400, { error: expect.stringMatching(/^startAt \(.+\) must not be after dueAt \(.+\)$/), code: "todo_invalid_patch" }]);
    expect(store.getWorkItem(made)).toEqual(before);
  });
});

describe("a held session's create on an archived board", () => {
  it("answers the 409 the member's route answers, by board and by parent, and makes nothing", async () => {
    const planner = heldSession(cleo, PLANNER);
    const parent = (await as(planner, "POST", "/api/work-items", { title: "Filed before the archive", department: "ops" })).body.workItem.id as string;
    const archived = await h.operator("POST", "/api/departments/ops/archive", { confirm: true });
    expect(archived.status, archived.text).toBe(200);
    try {
      const own = await h.as(cleo, "POST", "/api/member/boards/ops/todos", { title: "Too late" });
      expect([own.status, own.body.code], own.text).toEqual([409, "todo_department_archived"]);
      for (const place of [{ department: "ops" }, { parentId: parent }]) {
        const held = await as(planner, "POST", "/api/work-items", { title: "Too late", ...place });
        expect([held.status, held.body], held.text).toEqual([409, own.body]);
      }
      expect(h.db.prepare("SELECT COUNT(*) FROM work_items WHERE title = 'Too late'").pluck().get()).toBe(0);
    } finally {
      await h.operator("POST", "/api/departments/ops/unarchive", {});
    }
  });
});

describe("who a reader is told wrote it", () => {
  it("is the agent, for its member, to a second member, the operator and a company agent it is woken for, and the member alone for the member's own words", async () => {
    const planner = heldSession(cleo, PLANNER);
    const made = (await as(planner, "POST", "/api/work-items", { title: "Made by the planner", body: "A plan in words", department: "ops" })).body.workItem.id as string;
    expect((await as(planner, "POST", `/api/work-items/${made}/comments`, { body: "A word from the planner" })).status).toBe(201);
    expect((await as(planner, "PATCH", `/api/work-items/${made}`, { title: "Renamed by the planner", expectedVersion: store.getWorkItem(made)!.version })).status).toBe(200);
    await h.as(cleo, "POST", `/api/member/todos/${made}/comments`, { body: "Cleo's own word" });
    const label = /^Cleos Planner|planner/i;
    // A second member on the shared board.
    const seen = await h.as(dana, "GET", `/api/member/todos/${made}`);
    expect(seen.status, seen.text).toBe(200);
    expect(seen.body.workItem.createdByLabel, "creator").toMatch(label);
    expect(seen.body.workItem.createdByLabel).toMatch(/for Cleo, a board member/);
    const comments = seen.body.comments.comments as Array<{ id: string; body: string; authorLabel?: string }>;
    expect(comments.find((c) => c.body === "A word from the planner")?.authorLabel).toMatch(/for Cleo, a board member/);
    expect(comments.find((c) => c.body === "Cleo's own word")?.authorLabel).toBeUndefined();
    const events = seen.body.events as Array<{ kind: string; actorLabel?: string; detail?: { commentId?: string } }>;
    expect(events.find((e) => e.kind === "created")?.actorLabel).toMatch(/for Cleo/);
    // Each of the planner's own events is told as the planner's, and the member's own comment is told as hers alone.
    const commentEvent = (word: string) => events.find((e) => e.kind === "comment_added" && e.detail?.commentId === comments.find((c) => c.body === word)?.id);
    expect(commentEvent("A word from the planner")?.actorLabel, "the planner's comment").toMatch(/for Cleo, a board member/);
    expect(commentEvent("Cleo's own word")?.actorLabel, "the member's own comment").toBeUndefined();
    expect(events.find((e) => e.kind === "metadata_edited")?.actorLabel, "the planner's rename").toMatch(/for Cleo, a board member/);
    // The list of a board names the creator too.
    const row = (await h.as(dana, "GET", "/api/member/boards/ops/todos?limit=200")).body.workItems.find((one: { id: string }) => one.id === made);
    expect(row.createdByLabel).toMatch(/for Cleo/);
    // The operator's.
    const operator = await h.operator("GET", `/api/work-items/${made}`);
    expect(operator.body.workItem.createdByLabel).toMatch(/for Cleo/);
    // The tree it is the root of says so too: the page words the line for the owner from it.
    expect((await h.operator("GET", `/api/work-items/${made}/tree`)).body.tree.root.createdByLabel).toMatch(/for Cleo/);
    expect((operator.body.events as Array<{ kind: string; actorLabel?: string }>).find((e) => e.kind === "created")?.actorLabel).toMatch(/for Cleo/);
    // A company employee the Todo is then given to is woken with who wrote the body; the employee's own start of it is too.
    const { dispatcherPrompt } = await import("../../gateway/todo-dispatch.js");
    expect(dispatcherPrompt(store.getWorkItem(made)!, "", undefined).prompt).toMatch(/Made by: .*for Cleo, a board member/);
    const ordinary = (await h.operator("POST", "/api/work-items", { title: "The operator's own", department: "ops" })).body.workItem;
    expect(dispatcherPrompt(store.getWorkItem(ordinary.id)!, "", undefined).prompt).not.toContain("Made by");
    const delegated = await as(planner, "POST", "/api/delegations", { task: "Look at it", employee: SCRIBE });
    const words = h.db.prepare("SELECT content FROM messages WHERE session_id = ?").pluck().all(delegated.body.sessionId) as string[];
    expect(words.join("\n")).toMatch(/Made by: .*for Cleo, a board member/);
  });
});

describe("a scheduler run's chat", () => {
  it("is nobody's to read, list, write into or stop, whoever's agent ran it", async () => {
    const planner = heldSession(cleo, PLANNER);
    const run = heldSession(cleo, SCRIBE);
    registry.updateSession(run, { parentSessionId: planner } as never);
    h.db.prepare("INSERT INTO calendar_runs (id, owner, \"trigger\", status, fingerprint, started_at, session_id) VALUES (?, ?, 'manual', 'running', 'f', ?, ?)")
      .run(`run_${Math.random().toString(36).slice(2, 8)}`, `user:${cleo.userId}`, new Date().toISOString(), run);
    expect((await as(planner, "GET", `/api/sessions/${run}`)).status).toBe(404);
    expect((await as(planner, "POST", `/api/sessions/${run}/message`, { message: "Into the run" })).status).toBe(404);
    expect((await as(planner, "POST", `/api/sessions/${run}/stop`, {})).status).toBe(404);
    const children = await as(planner, "GET", `/api/sessions/${planner}/children`);
    expect((children.body as Array<{ id: string }>).map((one) => one.id)).not.toContain(run);
    const group = await as(planner, "GET", `/api/sessions?group=${SCRIBE}`);
    expect((group.body as Array<{ id: string }>).map((one) => one.id)).not.toContain(run);
  });
});
