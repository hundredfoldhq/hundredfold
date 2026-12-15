import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { home } from "../../gateway/__tests__/todo-route-harness.js";
import { boardsOfSession } from "../privacy/marks.js";
import { at, call, createTodo, emptyCalendar, expectStatus, MONDAY, startCalendar, stopCalendar } from "./placement-harness.js";
import { clearPrivacy, grantEmployee, makePrivate, markSession } from "./private-boards-fixture.js";

/**
 * The series routes (contracts/calendar-api.md, "Repeating Todos") and what private boards hold on each: `home` is a
 * private board, `route-worker` is not on it and `insider` is (FR-073, FR-078).
 */

for (const [name, department] of [["insider", "platform"]]) {
  fs.writeFileSync(path.join(home, "org", `${name}.yaml`),
    `name: ${name}\ndisplayName: ${name}\ndepartment: ${department}\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n`);
}

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let db: Harness["db"];
let registry: Harness["registry"];
let identity: typeof import("../../mcp/identity.js");

const callerOf = (employee: string): { headers: Record<string, string>; id: string } => {
  const session = registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee } as never);
  return {
    id: session.id,
    headers: {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
      [identity.CALLER_SESSION_HEADER]: session.id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session.id),
    },
  };
};

beforeAll(async () => {
  ({ db, registry } = await startCalendar());
  identity = await import("../../mcp/identity.js");
  await createTodo({ title: "seed", department: "platform" });
  await createTodo({ title: "seed", department: "home" });
});
afterAll(stopCalendar);

beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(db);
  clearPrivacy(db);
  makePrivate(db, "home");
  grantEmployee(db, "home", "insider");
  for (const table of ["calendar_series", "calendar_occurrences"]) db.prepare(`DELETE FROM ${table}`).run();
});

const body = (extra: Record<string, unknown> = {}) =>
  ({ board: "platform", template: { title: "Weekly review" }, rule: { freq: "weekly", interval: 1, days: ["fri"] }, kind: "must_do", startsOn: MONDAY, ...extra });

const secret = (extra: Record<string, unknown> = {}) => body({ board: "home", template: { title: "zebrafish ledger" }, ...extra });

describe("making a series", () => {
  it("answers what was made, with its defaults and the stack limit from the owner's config", async () => {
    const reply = await expectStatus(call("POST", "/api/calendar/series", body()), 201);
    expect(reply.series).toMatchObject({
      owner: "@operator", board: "platform", kind: "must_do", stackLimit: 5, leadMin: 720, paused: false, endsOn: null, problem: null, atRisk: null,
      rule: { freq: "weekly", interval: 1, days: ["fri"] }, nextPeriod: "2027-01-08",
    });
    expect(typeof reply.version).toBe("number");
    expect((await expectStatus(call("GET", "/api/calendar/series"), 200)).series).toHaveLength(1);
  });

  it.each([
    ["an unknown field", { colour: "red" }, 400],
    ["a rule that does not fit", { rule: { freq: "daily", interval: 1, days: ["mon"] } }, 400],
    ["a fixed time off the 5-minute grid", { fixedTime: "07:03" }, 400],
    ["a kind that is neither", { kind: "sometimes" }, 400],
    ["a start more than a year back", { startsOn: "2025-01-01" }, 400],
    ["an end before the start", { endsOn: "2026-12-01" }, 400],
    ["a template with no title", { template: { body: "x" } }, 400],
    ["an assignee the owner is not (a session's, here an employee)", { template: { title: "x", scheduleId: "sch_nope" } }, 400],
    ["a board that does not exist", { board: "nowhere" }, 404],
  ])("refuses %s", async (_, extra, status) => {
    expect((await call("POST", "/api/calendar/series", body(extra))).status).toBe(status);
  });

  it("is refused while its owner's calendar is off", async () => {
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: false }), 200);
    try {
      const reply = await call("POST", "/api/calendar/series", body());
      expect([reply.status, reply.body.code]).toEqual([409, "calendar_owner_off"]);
    } finally {
      await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: true }), 200);
    }
  });
});

describe("private boards on the series routes (FR-073)", () => {
  it("leaves a private board's series out of a list its reader is not on, and answers it as unknown", async () => {
    const made = (await expectStatus(call("POST", "/api/calendar/series", secret()), 201)).series;
    const outsider = callerOf("route-worker").headers;
    for (const url of ["/api/calendar/series?owner=@operator", "/api/calendar/series?owner=@operator&board=home"]) {
      const reply = await expectStatus(call("GET", url, undefined, outsider), 200);
      expect(JSON.stringify(reply), url).not.toContain("zebrafish");
      expect(reply.series, url).toEqual([]);
    }
    for (const [method, url, payload] of [
      ["PATCH", `/api/calendar/series/${made.id}`, { paused: true }],
      ["DELETE", `/api/calendar/series/${made.id}`, {}],
      ["POST", "/api/calendar/series", secret({ owner: "@operator" })],
    ] as const) {
      const reply = await call(method, url, { owner: "@operator", ...payload }, outsider);
      expect([method, reply.status]).toEqual([method, 404]);
      expect(JSON.stringify(reply.body)).not.toContain("zebrafish");
    }
  });

  it("answers a skip of an occurrence on a private board as unknown, and reads it only for who is on the board", async () => {
    const made = (await expectStatus(call("POST", "/api/calendar/series", secret({ rule: { freq: "daily", interval: 1 }, leadMin: 0 })), 201)).series;
    const todoId = made.occurrences[0].todoId as string;
    const outsider = callerOf("route-worker").headers;
    const refused = await call("POST", `/api/calendar/occurrences/${todoId}/skip`, { owner: "@operator" }, outsider);
    expect(refused.status).toBe(404);
    expect(JSON.stringify(refused.body)).not.toContain(todoId);
    expect(db.prepare("SELECT closed_at FROM calendar_occurrences WHERE todo_id = ?").pluck().get(todoId)).toBeNull();
    // A session is shown a private board's series only when it names the board.
    const insider = callerOf("insider").headers;
    expect((await expectStatus(call("GET", "/api/calendar/series?owner=@operator", undefined, insider), 200)).series).toEqual([]);
    const named = await expectStatus(call("GET", "/api/calendar/series?owner=@operator&board=home", undefined, insider), 200);
    expect(named.series.map((row: { id: string }) => row.id)).toEqual([made.id]);
    expect(await expectStatus(call("POST", `/api/calendar/occurrences/${todoId}/skip`, { owner: "@operator" }, insider), 200)).toMatchObject({ skipped: true });
  });

  it("marks a session that is handed a private series, so its writes are held (FR-078)", async () => {
    await expectStatus(call("POST", "/api/calendar/series", secret()), 201);
    const insider = callerOf("insider");
    expect(boardsOfSession(db, insider.id)).toEqual([]);
    await expectStatus(call("GET", "/api/calendar/series?owner=@operator&board=home", undefined, insider.headers), 200);
    expect(boardsOfSession(db, insider.id)).toEqual(["home"]);
  });
});

describe("the mark gate on series writes (FR-078)", () => {
  it("refuses a marked session a repeating Todo's words on a board whose readers are not all members", async () => {
    const marked = callerOf("insider");
    markSession(db, marked.id, "home");
    const open = await call("POST", "/api/calendar/series", { ...body(), owner: "@operator" }, marked.headers);
    expect([open.status, open.body.code]).toEqual([403, "private_mark"]);
    expect(db.prepare("SELECT COUNT(*) FROM calendar_series").pluck().get()).toBe(0);
    // On the private board itself the words stay among its members.
    const inside = await call("POST", "/api/calendar/series", { ...secret(), owner: "@operator" }, marked.headers);
    expect(inside.status, JSON.stringify(inside.body)).toBe(201);
  });

  it("refuses moving a series to a board of other readers, and a reason on a skip, but not a pause", async () => {
    const created = (await expectStatus(call("POST", "/api/calendar/series", body({ rule: { freq: "daily", interval: 1 }, leadMin: 0 })), 201)).series;
    const todoId = created.occurrences[0].todoId as string;
    const marked = callerOf("insider");
    markSession(db, marked.id, "home");
    const move = await call("PATCH", `/api/calendar/series/${created.id}`, { owner: "@operator", template: { title: "zebrafish ledger" } }, marked.headers);
    expect([move.status, move.body.code]).toEqual([403, "private_mark"]);
    const skip = await call("POST", `/api/calendar/occurrences/${todoId}/skip`, { owner: "@operator", reason: "zebrafish" }, marked.headers);
    expect([skip.status, skip.body.code]).toEqual([403, "private_mark"]);
    const pause = await call("PATCH", `/api/calendar/series/${created.id}`, { owner: "@operator", paused: true }, marked.headers);
    expect(pause.status, JSON.stringify(pause.body)).toBe(200);
  });
});
