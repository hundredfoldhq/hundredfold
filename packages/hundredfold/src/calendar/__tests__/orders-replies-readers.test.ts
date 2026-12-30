import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "../../accounts/__tests__/board-harness.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-order-replies-"));

vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
vi.mock("../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => "9.9.9" }));

/**
 * What a member and their own agent are told of the orders on their calendar (contracts/http.md, "Reading", and FR-045;
 * T029): every field for an earlier Todo they may open, and no name, time or date of one they may not.
 */

let h: BoardHarness;
let mia: Member;
let vic: Member;
let registry: typeof import("../../sessions/registry.js");
let identity: typeof import("../../mcp/identity.js");
let standing: typeof import("../../sessions/held/standing.js");
let personal: typeof import("../../accounts/__tests__/personal-world.js");
let miaBoard: string;
const AGENT = "mias-planner";

beforeAll(async () => {
  const world = await import("../../accounts/__tests__/operator-world.js");
  personal = await import("../../accounts/__tests__/personal-world.js");
  h = await world.startWorld();
  await personal.seedPersonal(h, await world.seedWorld(h));
  mia = await h.join("mia@example.test", "collaborator", "ops", "Mia");
  vic = await h.join("vic@example.test", "viewer", "ops", "Vic");
  (await import("../../sessions/held/version-gate.js")).writeGate("claude", "9.9.9", "passed");
  miaBoard = (await h.as(mia, "GET", "/api/member/boards/personal")).body.department as string;
  await personal.makePersonalEmployee(h, miaBoard, `user:${mia.userId}`, AGENT);
  await personal.reloadOrg(h);
  expect((await h.as(mia, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
  expect((await h.operator("PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
  registry = await import("../../sessions/registry.js");
  identity = await import("../../mcp/identity.js");
  standing = await import("../../sessions/held/standing.js");
}, 120_000);
afterAll(async () => { await h?.close(); });

const asSession = (id: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});
const as = (id: string, method: string, url: string, body?: unknown) =>
  h.request(method, url, { bearer: true, headers: asSession(id), ...(body === undefined ? {} : { body }) });

async function made(title: string, department = "ops"): Promise<string> {
  const reply = await h.operator("POST", "/api/work-items", { title, department });
  expect(reply.status, reply.text).toBe(201);
  return reply.body.workItem.id as string;
}

const version = async (id: string) => (await h.operator("GET", `/api/work-items/${id}/schedule`)).body.version as number;

/** A Todo of `member`'s calendar. */
async function onCalendarOf(member: Member, title: string): Promise<string> {
  const id = await made(title);
  const reply = await h.operator("PATCH", `/api/work-items/${id}/schedule`, { expectedVersion: await version(id), owner: `user:${member.userId}`, estimateMin: 30 });
  expect(reply.status, reply.text).toBe(200);
  return id;
}



type Row = Record<string, any>;


let pairs = 0;

/** Two of Mia's Todos on her calendar, the second after the first, both scheduled, each pair under titles of its own. */
async function pair() {
  const titles = { write: `Write up ${++pairs}`, send: `Send off ${pairs}` };
  const [write, send] = [await onCalendarOf(mia, titles.write), await onCalendarOf(mia, titles.send)];
  for (const id of [send, write]) {
    const reply = await h.operator("PATCH", `/api/work-items/${id}/schedule`, { expectedVersion: await version(id), autoSchedule: true });
    expect(reply.status, reply.text).toBe(200);
  }
  const reply = await h.as(mia, "PATCH", `/api/member/todos/${send}/schedule`, { expectedVersion: await version(send), orders: [{ do: "set", earlier: write, kind: "must_after" }] });
  expect(reply.status, reply.text).toBe(200);
  return { write, send, titles };
}

const range = () => `from=${new Date().toISOString().slice(0, 10)}&to=${new Date(Date.now() + 13 * 86_400_000).toISOString().slice(0, 10)}`;

const calendarOf = async (read: () => Promise<{ status: number; text: string; body: Row }>): Promise<{ view: Row; text: string }> => {
  const reply = await read();
  expect(reply.status, reply.text).toBe(200);
  return { view: reply.body, text: reply.text };
};

const asMia = () => calendarOf(() => h.as(mia, "GET", `/api/calendar?${range()}`));
const asAgent = (session: string) => () => calendarOf(() => as(session, "GET", `/api/calendar?owner=user:${mia.userId}&${range()}`));

function agentSession(): string {
  const person = `user:${mia.userId}`;
  const grant = (standing.holdDecision(h.db, person, "held-chat") as { grant: { person: string; toolset: "held-chat"; tools: string[] } }).grant;
  return registry.createSession({
    engine: "claude", source: "web", sourceRef: `held-replies:${Math.random()}`, sessionKey: `held-replies:${Math.random()}`, employee: AGENT, held: grant, people: [person],
  } as never).id;
}

const afterOf = (view: Row, todoId: string): unknown => (view.blocks as Row[]).filter((block) => block.todoId === todoId).map((block) => block.after);
const unscheduled = (view: Row, todoId: string): Row | undefined => (view.unscheduled as Row[]).find((row) => row.todoId === todoId);

/** The earlier Todo moves to a board Mia does not hold. */
async function hide(todoId: string): Promise<void> {
  const board = (await h.operator("POST", "/api/boards", { name: `Vault ${Math.random().toString(36).slice(2, 8)}` })).body.department as string;
  const moved = await h.operator("POST", `/api/work-items/${todoId}/department`, { department: board, confirm: true });
  expect(moved.status, moved.text).toBe(200);
  expect((await h.operator("PATCH", `/api/work-items/${todoId}/schedule`, { expectedVersion: await version(todoId), owner: "@operator" })).status).toBe(200);
}

describe.each<[string, () => () => Promise<{ view: Row; text: string }>]>([
  ["a member", () => asMia],
  ["a member's own agent", () => asAgent(agentSession())],
])("%s reading their calendar", (_, reader) => {
  it("is told what a block comes after, by name", async () => {
    const { write, send, titles } = await pair();
    const { view } = await reader()();
    const named = { type: "todo", id: write, title: titles.write, status: "backlog" };
    for (const after of afterOf(view, send) as unknown[]) expect(after).toEqual([named]);
    expect(view.blocks.some((block: Row) => block.todoId === send)).toBe(true);
    expect((view.blocks as Row[]).filter((block) => block.outOfOrder)).toEqual([]);
  });

  it("is told of one they may not open as a Todo they can't, and nothing of it", async () => {
    const { write, send, titles } = await pair();
    await hide(write);
    const { view, text } = await reader()();
    expect(unscheduled(view, send)).toMatchObject({ reason: "waiting_for_order", waitsFor: [null] });
    expect((view.blocks as Row[]).filter((block) => block.todoId === send)).toEqual([]);
    expect(text).not.toContain(write);
    expect(text).not.toContain(titles.write);
  });
});

describe("the Planned line, for one who may not open the earlier Todo", () => {
  it("waits for a Todo they can't open, and nothing about it moves their calendar", async () => {
    const { write, send } = await pair();
    await hide(write);
    const reply = await h.as(mia, "GET", `/api/member/todos/${send}/schedule`);
    expect(reply.body.planned).toEqual({ state: "not_scheduled", why: "waiting_for_order", text: "waiting for a Todo you can't open" });
    const before = (await asMia()).view;
    const dated = await h.operator("PATCH", `/api/work-items/${write}`, {
      expectedVersion: (await h.operator("GET", `/api/work-items/${write}`)).body.workItem.version, dueAt: new Date(Date.now() + 3 * 86_400_000).toISOString(),
    });
    expect(dated.status, dated.text).toBe(200);
    const after = (await asMia()).view;
    expect([after.blocks, after.unscheduled]).toEqual([before.blocks, before.unscheduled]);
  });
});

describe("a held repeat on a member's calendar", () => {
  const heldOf = (view: Row): Row[] => (view.atRisk as Row[]).filter((item) => item.kind === "held");

  it("is told to the member who reads the repeat and to their agent, and not once they lose its board", async () => {
    const board = (await h.operator("POST", "/api/boards", { name: "Rehearsals" })).body.department as string;
    const { upsertGrant, removeGrant } = await import("../../accounts/board-members.js");
    upsertGrant(h.db, { userId: mia.userId, department: board, role: "collaborator", grantedBy: "@operator" });
    const before = await made("Book the hall");
    const body = { board, template: { title: "Rehearse" }, rule: { freq: "daily", interval: 1 }, kind: "must_do", startsOn: new Date().toISOString().slice(0, 10) };
    const created = await h.as(mia, "POST", "/api/calendar/series", body);
    expect(created.status, created.text).toBe(201);
    const seriesId = created.body.series.id as string;
    const ordered = await h.as(mia, "PATCH", `/api/calendar/series/${seriesId}`, { orders: [{ do: "set", earlier: before, kind: "must_after" }] });
    expect(ordered.status, ordered.text).toBe(200);
    expect((await h.operator("POST", `/api/work-items/${before}/status`, { status: "cancelled" })).status).toBe(200);

    const agent = agentSession();
    for (const read of [asMia, asAgent(agent)]) {
      const rows = heldOf((await read()).view);
      expect(rows).toEqual([expect.objectContaining({ seriesId, title: "Rehearse", board })]);
      expect(rows[0]).not.toHaveProperty("todoId");
    }

    removeGrant(h.db, mia.userId, board);
    expect((await h.as(mia, "GET", `/api/calendar/series/${seriesId}`)).status).not.toBe(200);
    expect(heldOf((await asMia()).view)).toEqual([]);
  });
});

describe("a person granted the board but not the calendar", () => {
  it("is shown the orders of a Todo, and nothing of why the calendar gives it no time", async () => {
    const { write, send, titles } = await pair();
    await h.operator("PATCH", `/api/work-items/${write}/schedule`, { expectedVersion: await version(write), autoSchedule: false });
    const reply = await h.as(vic, "GET", `/api/member/todos/${send}/schedule`);
    expect(reply.status, reply.text).toBe(200);
    expect(reply.body.orders.after).toEqual([expect.objectContaining({ kind: "must_after", earlier: { type: "todo", id: write, title: titles.write, status: "backlog" } })]);
    expect(reply.body.planned).toBeNull();
    expect(reply.text).not.toContain("waiting for");
  });
});
