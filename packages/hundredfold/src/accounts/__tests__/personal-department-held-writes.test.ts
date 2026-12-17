import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-personal-department-held-writes-"));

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

  it("refuses what the member's own route refuses, a viewer's employee included, and allows what it allows", async () => {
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
    const made = (await as(id, "POST", "/api/work-items", { title: "Made by the employee" })).body.workItem.id as string;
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
    const made = (await as(session, "POST", "/api/work-items", { title: "Eve's employee made this", department: "ops" })).body.workItem.id as string;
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
