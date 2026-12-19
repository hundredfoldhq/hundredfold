import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-personal-department-held-calendar-author-"));

vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
vi.mock("../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => "9.9.9" }));

/**
 * What a calendar change by a board member's employee is stored as, and what its member is told (call C93): the change is
 * recorded under the employee's plain slug, once prefixed; the member reads it as "Pat (for Mia, a
 * board member)" in recent changes and in what changed since they last looked, also after the employee is removed; what a hook
 * is told of it is the member's, as it was; and nobody else can read the calendar to be told differently.
 */

let h: BoardHarness;
let w: typeof import("./personal-world.js");
let world: typeof import("./operator-world.js");
let s: PersonalWorld;
let cleo: Member;
let dana: Member;
let cleoBoard: string;
let registry: typeof import("../../sessions/registry.js");
let identity: typeof import("../../mcp/identity.js");
let standing: typeof import("../../sessions/held/standing.js");
let changes: typeof import("../../calendar/changes.js");
let hookActors: typeof import("../../calendar/hooks/actor.js");

const PLANNER = "cleos-planner";
const LEAVER = "cleos-leaver";
const LABEL = /\(for Cleo, a board member\)$/;

beforeAll(async () => {
  world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  cleo = await h.join("cleo3@example.test", "collaborator", "ops", "Cleo");
  dana = await h.join("dana3@example.test", "collaborator", "ops", "Dana");
  (await import("../../sessions/held/version-gate.js")).writeGate("claude", "9.9.9", "passed");
  cleoBoard = (await h.as(cleo, "GET", "/api/member/boards/personal")).body.department as string;
  for (const name of [PLANNER, LEAVER]) await w.makePersonalEmployee(h, cleoBoard, `user:${cleo.userId}`, name);
  await w.reloadOrg(h);
  for (const who of [cleo, dana]) expect((await h.as(who, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
  registry = await import("../../sessions/registry.js");
  identity = await import("../../mcp/identity.js");
  standing = await import("../../sessions/held/standing.js");
  changes = await import("../../calendar/changes.js");
  hookActors = await import("../../calendar/hooks/actor.js");
}, 120_000);
afterAll(async () => { await h?.close(); });

const asSession = (id: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});
const as = (id: string, method: string, url: string, body?: unknown) =>
  h.request(method, url, { bearer: true, headers: asSession(id), ...(body === undefined ? {} : { body }) });

function heldSession(employee: string): string {
  const person = `user:${cleo.userId}`;
  const grant = (standing.holdDecision(h.db, person, "held-chat") as { grant: { person: string; toolset: "held-chat"; tools: string[] } }).grant;
  return registry.createSession({
    engine: "claude", source: "web", sourceRef: `held-cal:${Math.random()}`, sessionKey: `held-cal:${Math.random()}`, employee, held: grant, people: [person],
  } as never).id;
}

/** A Todo on the shared board, put on Cleo's calendar by the operator. */
async function onCleosCalendar(title: string): Promise<string> {
  const made = await h.operator("POST", "/api/work-items", { title, department: "ops" });
  expect(made.status, made.text).toBe(201);
  const id = made.body.workItem.id as string;
  const version = (await h.operator("GET", `/api/work-items/${id}/schedule`)).body.version as number;
  const placed = await h.operator("PATCH", `/api/work-items/${id}/schedule`, { expectedVersion: version, owner: `user:${cleo.userId}`, estimateMin: 30 });
  expect(placed.status, placed.text).toBe(200);
  return id;
}

interface Stored { id: string; actor: string }
const storedFor = (todo: string): Stored[] =>
  h.db.prepare("SELECT id, actor FROM calendar_changes WHERE entity_id IN (SELECT id FROM calendar_work_blocks WHERE todo_id = ?) OR entity_id = ? ORDER BY rowid").all(todo, todo) as Stored[];

interface Row { id: string; actor: string; actorLabel?: string; entityId: string; todoId?: string }
const recent = async (): Promise<{ status: number; text: string; rows: Row[] }> => {
  const reply = await h.as(cleo, "GET", "/api/calendar/changes?limit=100");
  return { status: reply.status, text: reply.text, rows: (reply.body.changes ?? []) as Row[] };
};
const book = async (session: string, todo: string, hour: number) =>
  as(session, "POST", "/api/calendar/blocks", { todoId: todo, start: `2031-06-0${hour}T10:00:00.000Z`, end: `2031-06-0${hour}T10:30:00.000Z` });

describe("a calendar change by a board member's employee", () => {
  it("is stored under the employee's slug with one prefix; the member's own is stored as theirs", async () => {
    const planner = heldSession(PLANNER);
    const todo = await onCleosCalendar("Stored as who");
    const booked = await book(planner, todo, 2);
    expect(booked.status, booked.text).toBeLessThan(300);
    const made = storedFor(todo).filter((row) => row.actor !== "@operator" && !row.actor.startsWith("user:"));
    expect(made.length).toBeGreaterThan(0);
    for (const row of made) expect(row.actor).toBe(`employee:${PLANNER}`);
    const own = await h.as(cleo, "POST", "/api/calendar/blocks", { todoId: todo, start: "2031-06-03T10:00:00.000Z", end: "2031-06-03T10:30:00.000Z" });
    expect(own.status, own.text).toBeLessThan(300);
    const hers = h.db.prepare("SELECT id, actor FROM calendar_changes WHERE entity_id = ?").all(own.body.block.id) as Stored[];
    expect(hers.map((row) => row.actor)).toEqual([MEMBER()]);
  });

  it("is told to its member as the employee for them, with the actor a generic word and no slug or session id; their own change carries no label", async () => {
    const planner = heldSession(PLANNER);
    const todo = await onCleosCalendar("Told to the member");
    ok(await book(planner, todo, 4), "book");
    const ownTodo = await onCleosCalendar("Her own");
    ok(await h.as(cleo, "POST", "/api/calendar/blocks", { todoId: ownTodo, start: "2031-06-05T10:00:00.000Z", end: "2031-06-05T10:30:00.000Z" }), "own");
    const { rows, text } = await recent();
    // The operator put the Todo on her calendar, which is the other change on it: that one is the operator's and carries no label.
    const byEmployee = rows.filter((row) => row.todoId === todo && row.actor !== "operator");
    expect(byEmployee.length).toBeGreaterThan(0);
    for (const row of byEmployee) {
      expect(row.actorLabel ?? "no label").toMatch(LABEL);
      expect(row.actor).toBe("agent");
    }
    expect(rows.filter((row) => row.todoId === todo && row.actor === "operator").flatMap((row) => row.actorLabel ?? [])).toEqual([]);
    expect(rows.filter((row) => row.todoId === ownTodo && row.actorLabel !== undefined)).toEqual([]);
    expect(text).not.toContain(planner);
    expect(text).not.toMatch(/employee:/);
  });

  it("is in what changed since the member last looked, told the same way", async () => {
    const planner = heldSession(PLANNER);
    const todo = await onCleosCalendar("Since seen");
    ok(await book(planner, todo, 6), "book");
    const window = await h.as(cleo, "GET", "/api/calendar?from=2031-06-01&to=2031-06-10");
    expect(window.status, window.text).toBe(200);
    const moved = (window.body.changedSinceSeen as Array<{ todoId: string; actor: string; actorLabel?: string }>).filter((entry) => entry.todoId === todo);
    expect(moved.length).toBeGreaterThan(0);
    for (const entry of moved) {
      expect(entry.actorLabel ?? "no label").toMatch(LABEL);
      expect(entry.actor).toBe("agent");
    }
    expect(window.text).not.toContain(planner);
    expect(window.text).not.toMatch(/employee:/);
  });

  it("says \"A removed employee\" for its member once the employee is removed, as a comment, a creator and an event do, with its file name nowhere", async () => {
    const leaver = heldSession(LEAVER);
    const todo = await onCleosCalendar("Left behind");
    ok(await book(leaver, todo, 7), "book");
    const made = (await as(leaver, "POST", "/api/work-items", { title: "Made before leaving", department: "ops" })).body.workItem.id as string;
    ok(await as(leaver, "POST", `/api/work-items/${made}/comments`, { body: "A word before leaving" }), "comment");
    ok(await as(leaver, "PATCH", `/api/work-items/${made}`, { title: "Renamed before leaving", expectedVersion: (await h.operator("GET", `/api/work-items/${made}`)).body.workItem.version }), "edit");
    ok(await h.as(cleo, "DELETE", `/api/member/employees/${LEAVER}`), "remove");
    const label = "A removed employee (for Cleo, a board member)";
    const { rows, text } = await recent();
    const left = rows.filter((row) => row.todoId === todo && row.actor !== "operator");
    expect(left.length).toBeGreaterThan(0);
    for (const row of left) expect([row.actorLabel, row.actor]).toEqual([label, "agent"]);
    const window = await h.as(cleo, "GET", "/api/calendar?from=2031-06-01&to=2031-06-10");
    const moved = (window.body.changedSinceSeen as Row[]).filter((entry) => entry.todoId === todo);
    expect(moved.map((entry) => entry.actorLabel)).toEqual(moved.map(() => label));
    expect(moved.length).toBeGreaterThan(0);
    const reads = [["cleo", await h.as(cleo, "GET", `/api/member/todos/${made}`)], ["dana", await h.as(dana, "GET", `/api/member/todos/${made}`)], ["operator", await h.operator("GET", `/api/work-items/${made}`)]] as const;
    for (const [who, read] of reads) {
      expect([who, read.status, read.body.workItem.createdByLabel]).toEqual([who, 200, label]);
      expect([who, read.body.comments.comments.map((one: { authorLabel?: string }) => one.authorLabel)]).toEqual([who, [label]]);
      const events = read.body.events as Array<{ kind: string; actorLabel?: string }>;
      for (const kind of ["created", "comment_added", "metadata_edited"]) expect([who, kind, events.find((one) => one.kind === kind)?.actorLabel]).toEqual([who, kind, label]);
    }
    // The file name is in nothing a member reads.
    for (const reply of [text, window.text, reads[0][1].text, reads[1][1].text]) {
      expect(reply).not.toContain(LEAVER);
      expect(reply).not.toContain(leaver);
    }
  });

  it("is told as a board member's only for what was done while it was one: not for a change made after the member was made an owner", async () => {
    const fay = await h.join("fay3@example.test", "collaborator", "ops", "Fay");
    const board = (await h.as(fay, "GET", "/api/member/boards/personal")).body.department as string;
    const name = "fays-planner";
    await w.makePersonalEmployee(h, board, `user:${fay.userId}`, name);
    await w.reloadOrg(h);
    const { heldChangeLabels } = await import("../../gateway/held/annotation.js");
    const person = `user:${fay.userId}`;
    const start = (held: unknown): string => registry.createSession({
      engine: "claude", source: "web", sourceRef: `fay:${Math.random()}`, sessionKey: `fay:${Math.random()}`, employee: name, people: [person], ...(held ? { held } : {}),
    } as never).id;
    const change = async (id: string) => { await tick(); const at = new Date().toISOString(); await tick(); return { id, actor: `employee:${name}`, at }; };
    const before = await change("before-any-session");
    start((standing.holdDecision(h.db, person, "held-chat") as { grant: unknown }).grant);
    const asMember = await change("as-a-member");
    h.db.prepare("UPDATE users SET instance_role = 'owner' WHERE id = ?").run(fay.userId);
    start(undefined);
    const asOwner = await change("as-an-owner");
    expect([...heldChangeLabels(h.db, [before, asMember, asOwner, { ...asMember, id: "somebody-else", actor: "employee:alice" }, { ...asMember, id: "herself", actor: person }])])
      .toEqual([["as-a-member", `${name} (for Fay, a board member)`]]);
  });

  it("is read by nobody who is not its member or one of their employees: the operator and another member are refused the calendar", async () => {
    const named = `owner=${encodeURIComponent(`user:${cleo.userId}`)}`;
    const operator = await h.operator("GET", `/api/calendar/changes?${named}`);
    expect([403, 404], operator.text).toContain(operator.status);
    // A member's calendar route is their own: it takes no owner to read another's.
    const other = await h.as(dana, "GET", `/api/calendar/changes?${named}`);
    expect(other.text).not.toMatch(LABEL);
    expect(JSON.stringify(other.body.changes ?? [])).not.toContain(PLANNER);
  });
});

describe("a calendar hook told of such a change", () => {
  it("is told it was the member's, with the employee's session, and an ordinary employee's change names the slug alone", async () => {
    const planner = heldSession(PLANNER);
    const heard: Array<ReturnType<typeof hookActors.causeOfSet>> = [];
    const stop = changes.onCalendarChanges((set) => { if (set.sessionId === planner) heard.push(hookActors.causeOfSet(set)); });
    try {
      ok(await book(planner, await onCleosCalendar("Hooked"), 8), "book");
    } finally {
      stop();
    }
    expect(heard.length).toBeGreaterThan(0);
    for (const actor of heard) expect(actor).toMatchObject({ kind: "member", member: cleo.userId, sessionId: planner });
    // The same row with no held session behind it is an employee's, named by the slug and not by the prefix: the calendar prefixes once.
    const company = registry.createSession({ engine: "claude", source: "web", sourceRef: "plain-cal", sessionKey: "plain-cal", employee: s.planner }).id;
    expect(hookActors.actorOfChange(`employee:${s.planner}`, { sessionId: company })).toMatchObject({ kind: "employee", employee: s.planner });
    expect(hookActors.actorOfChange(`employee:${PLANNER}`, { sessionId: planner })).toMatchObject({ kind: "member", member: cleo.userId });
  });
});

const tick = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 3); });
const MEMBER = (): string => `user:${cleo.userId}`;
const ok = (reply: { status: number; text: string }, what: string): void => expect(reply.status, `${what}: ${reply.text}`).toBeLessThan(300);
