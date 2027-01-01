import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "../../../accounts/__tests__/board-harness.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-order-access-"));

vi.mock("../../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
vi.mock("../../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => "9.9.9" }));

/**
 * Who may write an order, and which earlier ends each may name (contracts/http.md, research R7): a board member, a member's
 * own agent, a session with and without the calendar, and the remote connector.
 */

let h: BoardHarness;
let mia: Member;
let vic: Member;
let registry: typeof import("../../../sessions/registry.js");
let identity: typeof import("../../../mcp/identity.js");
let standing: typeof import("../../../sessions/held/standing.js");
let personal: typeof import("../../../accounts/__tests__/personal-world.js");
let miaBoard: string;
const AGENT = "mias-planner";

beforeAll(async () => {
  const world = await import("../../../accounts/__tests__/operator-world.js");
  personal = await import("../../../accounts/__tests__/personal-world.js");
  h = await world.startWorld();
  await personal.seedPersonal(h, await world.seedWorld(h));
  mia = await h.join("mia@example.test", "collaborator", "ops", "Mia");
  vic = await h.join("vic@example.test", "viewer", "ops", "Vic");
  (await import("../../../sessions/held/version-gate.js")).writeGate("claude", "9.9.9", "passed");
  miaBoard = (await h.as(mia, "GET", "/api/member/boards/personal")).body.department as string;
  await personal.makePersonalEmployee(h, miaBoard, `user:${mia.userId}`, AGENT);
  await personal.reloadOrg(h);
  expect((await h.as(mia, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
  expect((await h.operator("PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
  registry = await import("../../../sessions/registry.js");
  identity = await import("../../../mcp/identity.js");
  standing = await import("../../../sessions/held/standing.js");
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

const setOrder = (earlier: string) => ({ do: "set", earlier, kind: "after" });
const orderBody = async (id: string, earlier: string) => ({ expectedVersion: await version(id), orders: [setOrder(earlier)] });
const stored = (later: string) => h.db.prepare("SELECT COUNT(*) FROM calendar_orders WHERE later_id = ?").pluck().get(later) as number;

/** A board the members hold no grant on, with a Todo on it. */
async function elsewhere(): Promise<string> {
  const board = (await h.operator("POST", "/api/boards", { name: `Vault ${Math.random().toString(36).slice(2, 8)}` })).body.department as string;
  return made("zebrafish ledger", board);
}

describe("a board member", () => {
  it("orders a Todo they may schedule, and a viewer does not", async () => {
    const [a, b] = [await onCalendarOf(mia, "Write"), await onCalendarOf(mia, "Send")];
    const reply = await h.as(mia, "PATCH", `/api/member/todos/${b}/schedule`, await orderBody(b, a));
    expect(reply.status, reply.text).toBe(200);
    expect(reply.body.orders.after).toEqual([expect.objectContaining({ earlier: expect.objectContaining({ id: a }) })]);
    const viewed = await h.as(vic, "PATCH", `/api/member/todos/${a}/schedule`, await orderBody(a, b));
    expect(viewed.status).toBe(403);
    expect(stored(a)).toBe(0);
  });

  it("names no Todo on a board they do not hold: the answer an unknown id gets", async () => {
    const b = await onCalendarOf(mia, "Send");
    const hidden = await elsewhere();
    const refused = await h.as(mia, "PATCH", `/api/member/todos/${b}/schedule`, await orderBody(b, hidden));
    const unknown = await h.as(mia, "PATCH", `/api/member/todos/${b}/schedule`, await orderBody(b, "OPS-99999"));
    expect([refused.status, refused.body]).toEqual([unknown.status, unknown.body]);
    expect(refused.status).toBe(404);
    // Nor when the operator, who reads it, names it on the member's calendar: the plan is the member's to see.
    const forThem = await h.operator("PATCH", `/api/work-items/${b}/schedule`, await orderBody(b, hidden));
    expect([forThem.status, forThem.body.code]).toEqual([404, "calendar_not_found"]);
    expect(stored(b)).toBe(0);
  });

  it("is told of an earlier one on a board they do not hold as a Todo they may not open", async () => {
    const b = await onCalendarOf(mia, "Send");
    const hidden = await elsewhere();
    h.db.prepare("INSERT INTO calendar_orders (id, later_id, earlier_id, kind, created_by, created_at) VALUES ('ord_seeded', ?, ?, 'after', '@operator', ?)")
      .run(b, hidden, new Date().toISOString());
    const reply = await h.as(mia, "GET", `/api/member/todos/${b}/schedule`);
    expect(reply.body.orders.after).toEqual([{ id: "ord_seeded", kind: "after", state: "counts", earlier: null }]);
    expect(reply.text).not.toContain(hidden);
    expect(reply.text).not.toContain("zebrafish");
  });

  it("orders their own repeat, and follows no repeat of another calendar", async () => {
    const repeat = (title: string) => ({ board: "ops", template: { title }, rule: { freq: "daily", interval: 1 }, kind: "must_do" });
    const own = await h.as(mia, "POST", "/api/calendar/series", repeat("Walk"));
    expect(own.status, own.text).toBe(201);
    const theirs = await h.operator("POST", "/api/calendar/series", repeat("walrus walk"));
    expect(theirs.status, theirs.text).toBe(201);
    const run = await h.as(mia, "POST", "/api/calendar/series", { ...repeat("Run"), orders: [setOrder(own.body.series.id)] });
    expect(run.status, run.text).toBe(201);
    const refused = await h.as(mia, "PATCH", `/api/calendar/series/${run.body.series.id}`, { orders: [setOrder(theirs.body.series.id)] });
    expect([refused.status, refused.body.code]).toEqual([404, "calendar_not_found"]);
  });
});

describe("a member's own agent", () => {
  function held(): string {
    const person = `user:${mia.userId}`;
    const grant = (standing.holdDecision(h.db, person, "held-chat") as { grant: { person: string; toolset: "held-chat"; tools: string[] } }).grant;
    return registry.createSession({
      engine: "claude", source: "web", sourceRef: `held-order:${Math.random()}`, sessionKey: `held-order:${Math.random()}`, employee: AGENT, held: grant, people: [person],
    } as never).id;
  }

  it("orders its person's Todos, and names none its person may not read", async () => {
    const [a, b] = [await onCalendarOf(mia, "Write"), await onCalendarOf(mia, "Send")];
    const session = held();
    const read = await as(session, "GET", `/api/work-items/${b}/schedule`);
    expect(read.status, read.text).toBe(200);
    const reply = await as(session, "PATCH", `/api/work-items/${b}/schedule`, { expectedVersion: read.body.version, orders: [setOrder(a)] });
    expect(reply.status, reply.text).toBe(200);
    expect(stored(b)).toBe(1);
    const refused = await as(session, "PATCH", `/api/work-items/${a}/schedule`, { expectedVersion: await version(a), orders: [setOrder(await elsewhere())] });
    expect([refused.status, refused.body.code]).toEqual([404, "calendar_not_found"]);
  });
});

describe("a session", () => {
  const session = (employee = "route-worker") =>
    registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, employee } as never).id;

  it("writes on a calendar that is open to it, and not on one that is not", async () => {
    const [a, b] = [await made("Write"), await onCalendarOf(mia, "Send")];
    const without = session();
    const refused = await as(without, "PATCH", `/api/work-items/${b}/schedule`, await orderBody(b, a));
    expect([refused.status, refused.body.code]).toEqual([403, "calendar_owner_forbidden"]);
    const acting = session();
    const { recordRequester } = await import("../../privacy/requesters.js");
    recordRequester(h.db, acting, { person: `user:${mia.userId}`, source: "started", scopeBoard: null });
    const reply = await as(acting, "PATCH", `/api/work-items/${b}/schedule`, await orderBody(b, a));
    expect(reply.status, reply.text).toBe(200);
    expect(stored(b)).toBe(1);
  });

  it("writes through the remote connector as the person it acts for", async () => {
    const { ensureRemoteMcpAnchor } = await import("../../../gateway/remote-mcp/principal.js");
    const [a, b] = [await onCalendarOf(mia, "Write"), await onCalendarOf(mia, "Send")];
    const own = ensureRemoteMcpAnchor(mia.email, "claude").id;
    const reply = await as(own, "PATCH", `/api/work-items/${b}/schedule`, await orderBody(b, a));
    expect(reply.status, reply.text).toBe(200);
    expect(stored(b)).toBe(1);
    const other = ensureRemoteMcpAnchor(vic.email, "claude").id;
    const refused = await as(other, "PATCH", `/api/work-items/${a}/schedule`, await orderBody(a, b));
    expect(refused.status).toBeGreaterThanOrEqual(400);
    expect(stored(a)).toBe(0);
  });
});
