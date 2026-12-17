import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { BoardHarness } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-cron-series-"));

/**
 * T111, the Cron list: the repeating Todos that start an employee are listed beside the cron jobs, to the people and sessions
 * who may read them and to nobody else. It is a new window onto boards that may be private, so each reader is tried against
 * each kind of board, by the route and by the tool that returns the list.
 */

let h: BoardHarness;
let s: PersonalWorld;
let world: typeof import("./operator-world.js");
let w: typeof import("./personal-world.js");
let registry: typeof import("../../sessions/registry.js");
let identity: typeof import("../../mcp/identity.js");

const MONDAY = "2027-01-04";
const op = (method: string, url: string, body?: unknown) => world.asOwner(h, s.op, method, url, body);
const sam = (method: string, url: string, body?: unknown) => world.asOwner(h, s.other, method, url, body);
const asSession = (id: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});
const asTool = (id: string, url: string) => h.request("GET", url, { bearer: true, headers: asSession(id) });

async function chatOf(employee: string): Promise<string> {
  const { recordRequester } = await import("../../calendar/privacy/requesters.js");
  const created = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, sessionKey: `web:${Math.random()}`, employee, people: ["@operator"] } as never);
  recordRequester(h.db, created.id, { person: "@operator", source: "started", scopeBoard: null });
  return created.id;
}

async function make(who: typeof op, body: Record<string, unknown>) {
  const reply = await who("POST", "/api/calendar/series", { rule: { freq: "daily", interval: 1 }, kind: "skippable", startsOn: MONDAY, leadMin: 0, ...body });
  expect(reply.status, reply.text).toBe(201);
  return reply.body.series.id as string;
}
const idsOf = (reply: { body: { series: Array<{ id: string }> } }): string[] => reply.body.series.map((row) => row.id).sort();

let shared: string;
let personal: string;
let others: string;
let members: string;

beforeAll(async () => {
  world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  registry = await import("../../sessions/registry.js");
  identity = await import("../../mcp/identity.js");
  for (const who of [op, sam]) expect((await who("PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
  expect((await h.as(s.member, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
  vi.setSystemTime(new Date(`${MONDAY}T08:00:00.000Z`));
  shared = await make(op, { board: "ops", template: { title: "Standup", assignee: "alice", autoStart: true } });
  personal = await make(op, { board: s.opBoard, template: { title: "Heron-merger-plan review", assignee: s.planner, autoStart: true }, fixedTime: "09:30" });
  others = await make(sam, { board: s.otherBoard, template: { title: "Otter-surgery-plan review", assignee: s.sams, autoStart: true } });
  // A repeat that starts nobody is a calendar's own and is not on this list.
  await make(op, { board: "ops", template: { title: "Water the plants", assignee: "alice" } });
  members = await h.as(s.member, "POST", "/api/calendar/series", {
    board: s.memberBoard, template: { title: "Read" }, rule: { freq: "daily", interval: 1 }, kind: "skippable", startsOn: MONDAY, leadMin: 0,
  }).then((reply) => reply.body.series.id as string);
  h.db.prepare("UPDATE calendar_series SET template = json_set(template, '$.assignee', 'alice', '$.autoStart', json('true')) WHERE id = ?").run(members);
}, 120_000);
afterAll(async () => { vi.useRealTimers(); await h?.close(); });

beforeEach(() => { vi.setSystemTime(new Date(`${MONDAY}T08:00:00.000Z`)); });

describe("the Cron list of repeating Todos that start an employee", () => {
  it("tells a person of their own, on every board, and of no other person's", async () => {
    const mine = await op("GET", "/api/cron/series");
    expect(mine.status, mine.text).toBe(200);
    expect(idsOf(mine)).toEqual([shared, personal].sort());
    expect(mine.body.series.find((row: { id: string }) => row.id === personal)).toMatchObject({
      title: "Heron-merger-plan review", owner: "@operator", employee: s.planner, board: s.opBoard, fixedTime: "09:30", paused: false,
    });
    // The other owner is told of theirs: not of the operator's, on a shared board or on the operator's personal one.
    const theirs = await sam("GET", "/api/cron/series");
    expect(idsOf(theirs)).toEqual([others]);
    expect(theirs.text).not.toContain("Heron-merger-plan");
    expect(mine.text).not.toContain("Otter-surgery-plan");
  });

  it("is not a way for a board member to read it, and never lists a member's own", async () => {
    const reply = await h.as(s.member, "GET", "/api/cron/series");
    expect(reply.status).not.toBe(200);
    expect(reply.text).not.toContain("Standup");
    for (const who of [op, sam]) expect((await who("GET", "/api/cron/series")).text).not.toContain(members);
  });

  it("gives an agent's session the repeats on shared boards that its requester opens, and none on a private board, even its own person's", async () => {
    const ordinary = await chatOf("alice");
    const personalSession = await chatOf(s.planner);
    expect(idsOf(await asTool(ordinary, "/api/cron/series"))).toEqual([shared, personal].filter((id) => id === shared));
    const reply = await asTool(personalSession, "/api/cron/series");
    expect(reply.status).toBe(200);
    expect(idsOf(reply)).toEqual([shared]);
    expect(reply.text).not.toContain("Heron-merger-plan");
    // Any employee opens the operator's calendar, so a session that acts for nobody is told of what the operator's calendar holds on
    // shared boards, as it is by the calendar's own list. One acting for the other owner opens another's and is told of none of it.
    const nobody = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, sessionKey: `web:${Math.random()}`, employee: "alice" } as never).id;
    expect(idsOf(await asTool(nobody, "/api/cron/series"))).toEqual([shared]);
    const { recordRequester } = await import("../../calendar/privacy/requesters.js");
    const forSam = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, sessionKey: `web:${Math.random()}`, employee: "alice", people: [s.other.slot] } as never).id;
    recordRequester(h.db, forSam, { person: s.other.slot, source: "started", scopeBoard: null });
    const theirs = await asTool(forSam, "/api/cron/series");
    expect(theirs.status).toBe(200);
    expect(idsOf(theirs)).not.toContain(shared);
    expect(idsOf(theirs)).not.toContain(personal);
    expect(theirs.text).not.toContain("Otter-surgery-plan");
  });

  it("marks no session as having read a private board by listing it", async () => {
    // A person's own employee carries its person's board from its first moment; what listing adds is nothing.
    const marks = (id: string) => h.db.prepare("SELECT COUNT(*) FROM session_private_marks WHERE session_id = ?").pluck().get(id);
    for (const employee of [s.planner, "alice"]) {
      const session = await chatOf(employee);
      const before = marks(session);
      await asTool(session, "/api/cron/series");
      expect([employee, marks(session)]).toEqual([employee, before]);
    }
  });

  it("lists a paused one with no next time, the next time of one that is armed, and the start of the next period for one that is not", async () => {
    const rows = (await op("GET", "/api/cron/series")).body.series as Array<{ id: string; nextAt: string | null; paused: boolean }>;
    // Armed for its day's start (an occurrence made today), and for 09:30 today.
    expect(rows.find((row) => row.id === shared)!.nextAt).toBe(`${MONDAY}T00:00:00.000Z`);
    expect(rows.find((row) => row.id === personal)!.nextAt).toBe(`${MONDAY}T09:30:00.000Z`);
    h.db.prepare("DELETE FROM work_item_dispatch_schedules").run();
    expect((await op("GET", "/api/cron/series")).body.series.find((row: { id: string }) => row.id === shared).nextAt).toBe("2027-01-05T00:00:00.000Z");
    expect((await op("PATCH", `/api/calendar/series/${shared}`, { paused: true })).status).toBe(200);
    expect((await op("GET", "/api/cron/series")).body.series.find((row: { id: string }) => row.id === shared)).toMatchObject({ paused: true, nextAt: null });
    expect((await op("PATCH", `/api/calendar/series/${shared}`, { paused: false })).status).toBe(200);
  });

  it("is left off when the calendar is, and a deleted repeat is not on it", async () => {
    const deleted = await make(op, { board: "ops", template: { title: "Gone", assignee: "alice", autoStart: true } });
    expect(idsOf(await op("GET", "/api/cron/series"))).toContain(deleted);
    expect((await op("DELETE", `/api/calendar/series/${deleted}`)).status).toBe(200);
    expect(idsOf(await op("GET", "/api/cron/series"))).not.toContain(deleted);
    const config = h.context.getConfig;
    (h.context as { getConfig: typeof config }).getConfig = () => ({ ...config(), calendar: { enabled: false } });
    try {
      expect((await op("GET", "/api/cron/series")).body).toEqual({ series: [] });
    } finally {
      (h.context as { getConfig: typeof config }).getConfig = config;
    }
  });
});

describe("who may be told of a series, whatever route asks", () => {
  const person = (slot: string, operator: boolean) => ({ kind: "person", slot, operator, actor: slot }) as never;
  const sees = (readable: boolean) => ({ canReadBoard: () => readable }) as never;
  let mayReadSeries: typeof import("../../calendar/cron-series.js")["mayReadSeries"];
  beforeAll(async () => { ({ mayReadSeries } = await import("../../calendar/cron-series.js")); });

  it("needs the board to be one the reader may read, as well as the calendar", () => {
    const series = { owner: "@operator", board: "ops" };
    expect(mayReadSeries(h.db, person("@operator", true), sees(true), series)).toBe(true);
    expect(mayReadSeries(h.db, person("@operator", true), sees(false), series)).toBe(false);
  });

  it("needs the person whose calendar it is to hold a place on the board it is on: a calendar and an open board are not enough", () => {
    // A board member's calendar on a board they hold no place on (here the stub says it is readable) is not theirs to be told of by a list of every job.
    const series = { owner: `user:${s.member.userId}`, board: s.otherBoard };
    expect(mayReadSeries(h.db, person(`user:${s.member.userId}`, false), sees(true), series)).toBe(false);
    expect(mayReadSeries(h.db, person("@operator", true), sees(true), { owner: "@operator", board: "ops" })).toBe(true);
  });
});
