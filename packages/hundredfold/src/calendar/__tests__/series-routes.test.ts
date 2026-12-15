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
let store: typeof import("../../work-items/store.js");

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
  store = await import("../../work-items/store.js");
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

describe("changing a series keeps what the change leaves out", () => {
  it("pauses one with notes and a priority, as the editor sends it, and loses neither", async () => {
    const template = { title: "Weekly review", body: "The long list", priority: 0, minChunkMin: 30, deadlineKind: "hard", estimateMin: 45 };
    const made = (await expectStatus(call("POST", "/api/calendar/series", body({ template })), 201)).series;
    const saved = await expectStatus(call("PATCH", `/api/calendar/series/${made.id}`, { template: { title: "Weekly review", estimateMin: 45 }, paused: true }), 200);
    expect(saved.series).toMatchObject({ paused: true, template });
    expect((await expectStatus(call("PATCH", `/api/calendar/series/${made.id}`, { template: { body: null } }), 200)).series.template).toEqual({ ...template, body: null });
  });

  it("takes its own first day again once that is more than a year back, and no other as old", async () => {
    const made = (await expectStatus(call("POST", "/api/calendar/series", body()), 201)).series;
    vi.setSystemTime(new Date(at("2028-03-01", "08:00")));
    await expectStatus(call("PATCH", `/api/calendar/series/${made.id}`, { startsOn: MONDAY, paused: true }), 200);
    expect((await call("PATCH", `/api/calendar/series/${made.id}`, { startsOn: "2027-01-05" })).status).toBe(400);
  });
});

describe("a fixed time of a daily series", () => {
  const daily = (extra: Record<string, unknown>) => body({ rule: { freq: "daily", interval: 1 }, ...extra });

  it("is refused when the estimate would run past midnight, when made and when changed, and not for a longer period", async () => {
    const late = { fixedTime: "23:45", template: { title: "Late", estimateMin: 60 } };
    expect((await call("POST", "/api/calendar/series", daily(late))).status).toBe(400);
    expect((await call("POST", "/api/calendar/series", daily({ fixedTime: "23:00", template: { title: "Late", estimateMin: 60 } }))).status).toBe(201);
    expect((await call("POST", "/api/calendar/series", body({ ...late }))).status).toBe(201);
    const made = (await expectStatus(call("POST", "/api/calendar/series", daily({ fixedTime: "09:00", template: { title: "Early", estimateMin: 60 } })), 201)).series;
    expect((await call("PATCH", `/api/calendar/series/${made.id}`, { fixedTime: "23:45" })).status).toBe(400);
  });
});

describe("who a series hands its Todos to", () => {
  it("refuses an employee nobody knows, when made and when changed", async () => {
    const template = { title: "x", assignee: "nobody-here" };
    expect((await call("POST", "/api/calendar/series", body({ template }))).status).toBe(400);
    const made = (await expectStatus(call("POST", "/api/calendar/series", body({ template: { title: "x", assignee: "route-worker" } })), 201)).series;
    expect((await call("PATCH", `/api/calendar/series/${made.id}`, { template })).status).toBe(400);
  });

  it("refuses a marked session an assignee who is not on the private board (FR-078)", async () => {
    const marked = callerOf("insider");
    markSession(db, marked.id, "home");
    const make = (assignee: string) => call("POST", "/api/calendar/series", { ...secret({ template: { title: "x", assignee } }), owner: "@operator" }, marked.headers);
    const refused = await make("route-worker");
    expect([refused.status, refused.body.code]).toEqual([403, "private_mark"]);
    expect((await make("insider")).status).toBe(201);
  });
});

describe("moving a series off a private board (FR-073)", () => {
  const boardOf = (id: string) => db.prepare("SELECT board FROM calendar_series WHERE id = ?").pluck().get(id);

  it("takes its owner's confirmation, as moving a Todo does", async () => {
    const made = (await expectStatus(call("POST", "/api/calendar/series", secret()), 201)).series;
    const refused = await call("PATCH", `/api/calendar/series/${made.id}`, { board: "platform" });
    expect([refused.status, refused.body.code]).toEqual([409, "private_board_move"]);
    expect(boardOf(made.id)).toBe("home");
    await expectStatus(call("PATCH", `/api/calendar/series/${made.id}`, { board: "platform", confirm: true }), 200);
    expect(boardOf(made.id)).toBe("platform");
  });

  it("is refused to a session that acts for nobody, marked or not, whatever it sends", async () => {
    const made = (await expectStatus(call("POST", "/api/calendar/series", secret()), 201)).series;
    const insider = callerOf("insider");
    const refused = await call("PATCH", `/api/calendar/series/${made.id}`, { owner: "@operator", board: "platform", confirm: true }, insider.headers);
    expect([refused.status, refused.body.code]).toEqual([409, "private_board_move"]);
    expect(boardOf(made.id)).toBe("home");
  });

  it("lets only a personal board's owner move one onto it", async () => {
    const made = (await expectStatus(call("POST", "/api/calendar/series", body()), 201)).series;
    grantEmployee(db, "home", "insider");
    makePrivate(db, "home", { personalOwner: "@operator" });
    const insider = callerOf("insider");
    const refused = await call("PATCH", `/api/calendar/series/${made.id}`, { owner: "@operator", board: "home" }, insider.headers);
    expect([refused.status, refused.body.code]).toEqual([409, "personal_board"]);
    await expectStatus(call("PATCH", `/api/calendar/series/${made.id}`, { board: "home" }), 200);
  });
});

describe("a series whose owner lost its board", () => {
  const lost = async () => {
    makePrivate(db, "home");
    const made = (await expectStatus(call("POST", "/api/calendar/series", secret({ rule: { freq: "daily", interval: 1 }, leadMin: 0 })), 201)).series;
    makePrivate(db, "home", { personalOwner: "user:somebody-else" });
    return made.id as string;
  };

  it("is listed for them with its problem, and without its words or its Todos", async () => {
    const id = await lost();
    const reply = await expectStatus(call("GET", "/api/calendar/series"), 200);
    expect(reply.series).toHaveLength(1);
    expect(reply.series[0]).toMatchObject({ id, private: true, template: { title: "" }, occurrences: [], problem: { code: "board_unreadable" } });
    expect(JSON.stringify(reply)).not.toContain("zebrafish");
  });

  it("is theirs to pause, delete, and move with a new title, and never with the old words", async () => {
    const id = await lost();
    const url = `/api/calendar/series/${id}`;
    for (const change of [{ board: "platform" }, { template: { title: "Mine" } }, { stackLimit: 2 }]) {
      const refused = await call("PATCH", url, change);
      expect([refused.status, refused.body.code]).toEqual([409, "calendar_board_unreadable"]);
      expect(JSON.stringify(refused.body)).not.toContain("zebrafish");
    }
    const paused = await expectStatus(call("PATCH", url, { paused: true }), 200);
    expect(JSON.stringify(paused)).not.toContain("zebrafish");
    const moved = await expectStatus(call("PATCH", url, { board: "platform", template: { title: "Mine" }, paused: false }), 200);
    expect(moved.series).toMatchObject({ board: "platform", template: { title: "Mine" }, problem: null, private: false });
    const again = await lost();
    // What is on a board they cannot read is not theirs to close.
    expect(await expectStatus(call("DELETE", `/api/calendar/series/${again}?closeOpen=true`), 200)).toMatchObject({ deleted: true, closed: 0, left: 1 });
  });

  it("stays unknown to a session", async () => {
    const id = await lost();
    const outsider = callerOf("route-worker").headers;
    expect((await expectStatus(call("GET", "/api/calendar/series?owner=@operator", undefined, outsider), 200)).series).toEqual([]);
    expect((await call("DELETE", `/api/calendar/series/${id}?owner=@operator`, {}, outsider)).status).toBe(404);
  });
});

describe("an archived board", () => {
  it("takes no new series, and one it already has says so", async () => {
    const made = (await expectStatus(call("POST", "/api/calendar/series", body()), 201)).series;
    db.prepare("INSERT INTO department_archives (slug, archived_at) VALUES ('platform', '2027-01-04T08:00:00.000Z')").run();
    try {
      const refused = await call("POST", "/api/calendar/series", body());
      expect([refused.status, refused.body.code]).toEqual([409, "todo_department_archived"]);
      expect((await expectStatus(call("GET", "/api/calendar/series"), 200)).series[0].problem).toMatchObject({ code: "board_archived" });
      await expectStatus(call("PATCH", `/api/calendar/series/${made.id}`, { board: "platform", paused: true }), 200);
    } finally {
      db.prepare("DELETE FROM department_archives WHERE slug = 'platform'").run();
    }
  });
});

describe("an agent session and live work (call C39)", () => {
  const daily = { rule: { freq: "daily", interval: 1 }, leadMin: 0 };
  const made = async () => (await expectStatus(call("POST", "/api/calendar/series", body(daily)), 201)).series as { id: string; occurrences: Array<{ todoId: string }> };
  const setStatus = (todoId: string, status: string) => db.prepare("UPDATE work_items SET status = ? WHERE id = ?").run(status, todoId);
  const statusOf = (todoId: string) => db.prepare("SELECT status FROM work_items WHERE id = ?").pluck().get(todoId);
  const skip = (todoId: string, headers?: Record<string, string>) =>
    call("POST", `/api/calendar/occurrences/${todoId}/skip`, { owner: "@operator" }, headers);
  const link = (sessionId: string, todoId: string, opts: { selfStarted?: boolean; via?: "dispatch" }) =>
    store.linkSession(todoId, sessionId, "test", "execute", opts);

  it.each([
    ["in_review", "calendar_occurrence_in_review"],
    ["executing", "calendar_occurrence_executing"],
  ])("refuses it an occurrence that is %s and leaves that open, which a person may still skip", async (status, code) => {
    const todoId = (await made()).occurrences[0]!.todoId;
    setStatus(todoId, status);
    const refused = await skip(todoId, callerOf("route-worker").headers);
    expect([refused.status, refused.body.code]).toEqual([409, code]);
    expect(statusOf(todoId)).toBe(status);
    await expectStatus(skip(todoId), 200);
  });

  it("lets it skip the executing one the gateway gave it, not one it started itself, and never its own in review", async () => {
    const todoId = (await made()).occurrences[0]!.todoId;
    const [own, selfMade] = [callerOf("route-worker"), callerOf("route-worker")];
    link(own.id, todoId, { via: "dispatch" });
    link(selfMade.id, todoId, { selfStarted: true });
    setStatus(todoId, "in_review");
    expect((await skip(todoId, own.headers)).body.code).toBe("calendar_occurrence_in_review");
    setStatus(todoId, "executing");
    expect((await skip(todoId, selfMade.headers)).body.code).toBe("calendar_occurrence_executing");
    await expectStatus(skip(todoId, own.headers), 200);
  });

  it.each(["executing", "in_review"])("refuses it the parent of a sub-Todo that is %s, at any depth", async (status) => {
    const todoId = (await made()).occurrences[0]!.todoId;
    const child = await createTodo({ title: "part", parentId: todoId });
    const grandchild = await createTodo({ title: "part of it", parentId: child });
    setStatus(grandchild, status);
    const refused = await skip(todoId, callerOf("route-worker").headers);
    expect([refused.status, refused.body.code]).toEqual([409, "calendar_occurrence_sub_todos"]);
    expect([todoId, child, grandchild].map(statusOf)).toEqual(["backlog", "backlog", status]);
  });

  it("tells a person that open sub-Todos are in the way, not that it is already closed", async () => {
    const todoId = (await made()).occurrences[0]!.todoId;
    await createTodo({ title: "part", parentId: todoId });
    const refused = await skip(todoId);
    expect([refused.status, refused.body.code]).toEqual([409, "calendar_occurrence_sub_todos"]);
  });

  it("leaves live work open when it deletes a series with its open ones, and counts it; a person's delete closes it", async () => {
    const days = async () => {
      vi.setSystemTime(new Date(at(MONDAY, "08:00")));
      const id = (await made()).id;
      vi.setSystemTime(new Date(at("2027-01-07", "08:10")));
      (await import("../series.js")).sweepSeries(db, { calendar: { enabled: true, timeZone: "Europe/London" } }, Date.now());
      const todos = db.prepare("SELECT todo_id FROM calendar_occurrences WHERE series_id = ? ORDER BY period_start").pluck().all(id) as string[];
      setStatus(todos[0]!, "in_review");
      setStatus(todos[1]!, "executing");
      return { id, todos };
    };
    const first = await days();
    const child = await createTodo({ title: "part", parentId: first.todos[2] });
    setStatus(child, "executing");
    const headers = callerOf("route-worker").headers;
    expect(await expectStatus(call("DELETE", `/api/calendar/series/${first.id}?closeOpen=true`, undefined, headers), 200)).toMatchObject({ closed: 1, left: 3 });
    expect(first.todos.map(statusOf)).toEqual(["in_review", "executing", "backlog", "cancelled"]);
    const second = await days();
    expect(await expectStatus(call("DELETE", `/api/calendar/series/${second.id}?closeOpen=true`), 200)).toMatchObject({ closed: 4, left: 0 });
  });
});
