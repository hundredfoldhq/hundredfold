import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { context, home } from "../../gateway/__tests__/todo-route-harness.js";
import { writeDepartmentFile, writeEmployeeFile } from "../../gateway/__tests__/department-fixtures.js";
import { boardsOfSession } from "../privacy/marks.js";
import { at, call, createTodo, emptyCalendar, expectStatus, MONDAY, startCalendar, stopCalendar } from "./placement-harness.js";
import { clearPrivacy, encodedId, grantEmployee, makePrivate, markSession } from "./private-boards-fixture.js";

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

describe("the boards a person is offered for one", () => {
  const offered = async (headers?: Record<string, string>) => (await expectStatus(call("GET", "/api/calendar/series?owner=@operator", undefined, headers), 200)).boards;
  const slugs = async () => ((await offered()) as Array<{ slug: string }>).map((board) => board.slug);

  it("include a department that has never held a Todo, which then takes the series", async () => {
    fs.mkdirSync(path.join(home, "org", "garden"), { recursive: true });
    expect(db.prepare("SELECT 1 FROM departments WHERE slug = 'garden'").get()).toBeUndefined();
    expect(await offered()).toContainEqual({ slug: "garden", displayName: null });
    const { series } = await expectStatus(call("POST", "/api/calendar/series", body({ board: "garden", rule: { freq: "daily", interval: 1 } })), 201);
    expect(series).toMatchObject({ board: "garden", problem: null });
    expect(store.getWorkItem(series.occurrences[0].todoId)?.department).toBe("garden");
  });

  it("are refused when there is no such department, and never made by asking", async () => {
    expect(await slugs()).not.toContain("nowhere");
    expect((await call("POST", "/api/calendar/series", body({ board: "nowhere" }))).status).toBe(404);
    expect(db.prepare("SELECT 1 FROM departments WHERE slug = 'nowhere'").get()).toBeUndefined();
  });

  it("leave out an archived one, the gateway's own department and a private one the operator is not on", async () => {
    const { createUser } = await import("../../accounts/users.js");
    const { upsertGrant } = await import("../../accounts/board-members.js");
    const { id } = createUser(db, { email: "offered@example.test", displayName: "Offered", passwordHash: null, createdBy: "@operator", instanceRole: "member" });
    expect(await slugs()).toEqual(expect.arrayContaining(["home", "platform"]));
    expect(await slugs()).not.toContain("system");
    makePrivate(db, "home", { changedBy: `user:${id}` });
    upsertGrant(db, { userId: id, department: "home", role: "owner", grantedBy: `user:${id}` });
    expect(await slugs()).not.toContain("home");
    db.prepare("INSERT INTO department_archives (slug, archived_at) VALUES ('platform', '2027-01-04T08:00:00.000Z')").run();
    try {
      expect(await slugs()).not.toContain("platform");
    } finally {
      db.prepare("DELETE FROM department_archives WHERE slug = 'platform'").run();
    }
  });

  it("are the same while the config file cannot be read, as the gateway runs on the last it could", async () => {
    const config = path.join(home, "config.yaml");
    const kept = fs.existsSync(config) ? fs.readFileSync(config) : undefined;
    const before = await slugs();
    expect(before.length).toBeGreaterThan(1);
    fs.writeFileSync(config, "gateway: [not: closed");
    try {
      expect(await slugs()).toEqual(before);
    } finally {
      if (kept) fs.writeFileSync(config, kept);
      else fs.rmSync(config);
    }
  });

  it("are those a closed department policy names, and the ones people made for themselves", async () => {
    fs.mkdirSync(path.join(home, "org", "orchard"), { recursive: true });
    makePrivate(db, "home");
    expect(await slugs()).toEqual(expect.arrayContaining(["home", "orchard", "platform"]));
    const getConfig = context.getConfig;
    (context as { getConfig: () => unknown }).getConfig = () => ({ ...getConfig(), gateway: { todoDepartments: { allowed: ["platform"], default: "platform" } } });
    try {
      expect(await slugs()).toEqual(["home", "platform"]);
      expect((await call("POST", "/api/calendar/series", body({ board: "orchard" }))).status).toBe(404);
    } finally {
      (context as { getConfig: typeof getConfig }).getConfig = getConfig;
      fs.rmSync(path.join(home, "org", "orchard"), { recursive: true });
    }
  });

  it("leave out one where a member may only look", async () => {
    const { createUser } = await import("../../accounts/users.js");
    const { upsertGrant } = await import("../../accounts/board-members.js");
    const { boardsFor } = await import("../series-boards.js");
    const { Visibility } = await import("../privacy/readable.js");
    const { id } = createUser(db, { email: "looks@example.test", displayName: "Looks", passwordHash: null, createdBy: "@operator", instanceRole: "member" });
    const owner = `user:${id}`;
    const seen = () => boardsFor(db, context.getConfig(), owner, new Visibility(db, { kind: "person", slots: [owner] })).map((board) => board.slug);
    upsertGrant(db, { userId: id, department: "platform", role: "viewer", grantedBy: "operator" });
    upsertGrant(db, { userId: id, department: "home", role: "collaborator", grantedBy: "operator" });
    expect(seen()).toEqual(["home"]);
    upsertGrant(db, { userId: id, department: "platform", role: "collaborator", grantedBy: "operator" });
    expect(seen()).toEqual(["home", "platform"]);
  });

  it("name the owner's personal board as that, and go to no session", async () => {
    makePrivate(db, "home", { personalOwner: "@operator" });
    expect(await offered()).toContainEqual({ slug: "home", displayName: null, personal: true });
    expect(await offered(callerOf("insider").headers)).toBeUndefined();
  });
});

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

  it("reads an encoded Todo id on a skip as the route does: its reason goes to the board that Todo is on", async () => {
    const marked = callerOf("insider");
    markSession(db, marked.id, "home");
    const daily = { rule: { freq: "daily", interval: 1 }, leadMin: 0 };
    const skip = async (series: Record<string, unknown>) => {
      const made = (await expectStatus(call("POST", "/api/calendar/series", series), 201)).series;
      return call("POST", `/api/calendar/occurrences/${encodedId(made.occurrences[0].todoId)}/skip`, { owner: "@operator", reason: "zebrafish" }, marked.headers);
    };
    const open = await skip(body(daily));
    expect([open.status, open.body.code]).toEqual([403, "private_mark"]);
    expect(await expectStatus(skip({ ...secret(), ...daily }), 200)).toMatchObject({ skipped: true });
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

  it.each([
    ["weekdays", { freq: "weekly", interval: 1, days: ["mon", "tue", "wed", "thu", "fri"] }, 400],
    ["every day of the week", { freq: "weekly", interval: 1, days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] }, 400],
    ["Sunday and Monday", { freq: "weekly", interval: 1, days: ["mon", "sun"] }, 400],
    ["two days running, every other week", { freq: "weekly", interval: 2, days: ["tue", "wed"] }, 400],
    ["Sunday and Monday, every other week", { freq: "weekly", interval: 2, days: ["mon", "sun"] }, 201],
    ["Monday and Wednesday", { freq: "weekly", interval: 1, days: ["mon", "wed"] }, 201],
    ["every other day", { freq: "daily", interval: 2 }, 201],
    ["monthly", { freq: "monthly", interval: 1 }, 201],
  ])("is held to midnight wherever a period lasts one day: %s", async (_, rule, status) => {
    expect((await call("POST", "/api/calendar/series", body({ rule, fixedTime: "23:30", template: { title: "Late", estimateMin: 60 } }))).status).toBe(status);
  });

  it("is checked again when a change of days gives it a one-day period", async () => {
    const late = { fixedTime: "23:30", template: { title: "Late", estimateMin: 60 } };
    const made = (await expectStatus(call("POST", "/api/calendar/series", body({ ...late, rule: { freq: "weekly", interval: 1, days: ["mon", "wed"] } })), 201)).series;
    expect((await call("PATCH", `/api/calendar/series/${made.id}`, { rule: { freq: "weekly", interval: 1, days: ["mon", "tue"] } })).status).toBe(400);
    // With no day named the weekday is the first day's, so moving that can bring two periods together only through the rule.
    await expectStatus(call("PATCH", `/api/calendar/series/${made.id}`, { startsOn: "2027-01-05", paused: true }), 200);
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

  it("refuses it new words for a series that already goes to one, unless it hands that on too (FR-078)", async () => {
    const marked = callerOf("insider");
    markSession(db, marked.id, "home");
    const made = (await expectStatus(call("POST", "/api/calendar/series", secret({ template: { title: "x", assignee: "route-worker" } })), 201)).series;
    const patch = (template: Record<string, unknown>) => call("PATCH", `/api/calendar/series/${made.id}`, { owner: "@operator", template }, marked.headers);
    const refused = await patch({ title: "zebrafish ledger" });
    expect([refused.status, refused.body.code]).toEqual([403, "private_mark"]);
    // Nor by writing the id another way: the route reads an encoded one as the same series.
    const encoded = `%${made.id.charCodeAt(0).toString(16)}${made.id.slice(1)}`;
    const sly = await call("PATCH", `/api/calendar/series/${encoded}`, { owner: "@operator", board: made.board, template: { title: "zebrafish ledger" } }, marked.headers);
    expect([sly.status, sly.body.code]).toEqual([403, "private_mark"]);
    expect((await patch({ title: "zebrafish ledger", assignee: "insider" })).status).toBe(200);
    expect((await patch({ title: "zebrafish ledger 2" })).status).toBe(200);
  });

  it("lets it pause or delete such a series with a reason, which hands that assignee nothing, though not one off the board (FR-078)", async () => {
    const marked = callerOf("insider");
    markSession(db, marked.id, "home");
    const made = async (of: typeof secret) => (await expectStatus(call("POST", "/api/calendar/series", of({ template: { title: "x", assignee: "route-worker" } })), 201)).series.id as string;
    const pause = (id: string) => call("PATCH", `/api/calendar/series/${id}`, { owner: "@operator", paused: true, reason: "holiday" }, marked.headers);
    const remove = (id: string) => call("DELETE", `/api/calendar/series/${id}?reason=holiday`, undefined, marked.headers);
    const [inside, outside] = [await made(secret), await made(body)];
    for (const write of [pause, remove]) {
      const refused = await write(outside);
      expect([refused.status, refused.body.code]).toEqual([403, "private_mark"]);
      await expectStatus(write(inside), 200);
    }
  });

  describe("confined to a department since", () => {
    const template = { title: "x", assignee: "annex-worker" };
    const annex = async (scope: "open" | "scoped") => {
      writeDepartmentFile("annex", `name: annex\nscope: ${scope}\n`);
      (await import("../../gateway/org-registry.js")).refreshOrg(context.getConfig());
    };
    const confine = () => annex("scoped");
    beforeAll(async () => {
      writeEmployeeFile("annex", "annex-worker", { department: "annex" });
      for (const department of ["ops", "annex"]) await createTodo({ title: "seed", department });
    });
    beforeEach(() => annex("open"));

    it("refuses one who may hold no Todo on its board, when made and when it moves there", async () => {
      await confine();
      const made = (await expectStatus(call("POST", "/api/calendar/series", body({ board: "annex", template })), 201)).series;
      const refused = await call("POST", "/api/calendar/series", body({ board: "ops", template }));
      expect([refused.status, refused.body.error]).toEqual([400, expect.stringContaining("confined to department")]);
      expect((await call("PATCH", `/api/calendar/series/${made.id}`, { board: "ops" })).status).toBe(400);
    });

    it("says that it makes nothing for one who no longer may, until it is handed to nobody", async () => {
      const made = (await expectStatus(call("POST", "/api/calendar/series", body({ board: "ops", template, rule: { freq: "daily", interval: 1 }, leadMin: 0 })), 201)).series;
      await confine();
      vi.setSystemTime(new Date(at("2027-01-07", "08:10")));
      (await import("../series.js")).sweepSeries(db, { calendar: { enabled: true, timeZone: "Europe/London" } }, Date.now());
      const [stuck] = (await expectStatus(call("GET", "/api/calendar/series"), 200)).series;
      expect(stuck).toMatchObject({ id: made.id, openCount: 1, problem: { code: "assignee_refused" } });
      const freed = (await expectStatus(call("PATCH", `/api/calendar/series/${made.id}`, { template: { assignee: null } }), 200)).series;
      expect(freed.problem).toBeNull();
      // Today's is made; the days it was stuck are not.
      expect(freed.occurrences.map((row: { periodStart: string }) => row.periodStart)).toEqual([MONDAY, "2027-01-07"]);
    });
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

  it("owes none of the days it was stuck once it is moved to another, and all it can hold if its own comes back", async () => {
    await createTodo({ title: "seed", department: "ops" });
    const daily = { rule: { freq: "daily", interval: 1 }, leadMin: 0 };
    const [moved, kept] = [await call("POST", "/api/calendar/series", body(daily)), await call("POST", "/api/calendar/series", body(daily))].map((reply) => reply.body.series.id as string);
    db.prepare("INSERT INTO department_archives (slug, archived_at) VALUES ('platform', '2027-01-04T09:00:00.000Z')").run();
    vi.setSystemTime(new Date(at("2027-01-14", "08:10")));
    const periods = (series: { occurrences: Array<{ periodStart: string }> }) => series.occurrences.map((row) => row.periodStart);
    try {
      const reply = (await expectStatus(call("PATCH", `/api/calendar/series/${moved}`, { board: "ops" }), 200)).series;
      expect([periods(reply), reply.overdueCount, reply.atRisk]).toEqual([[MONDAY, "2027-01-14"], 1, null]);
    } finally {
      db.prepare("DELETE FROM department_archives WHERE slug = 'platform'").run();
    }
    const back = (await expectStatus(call("PATCH", `/api/calendar/series/${kept}`, { stackLimit: 5 }), 200)).series;
    expect([periods(back).length, back.atRisk?.waiting]).toEqual([5, 6]);
  });

  it("moves between boards that both take its Todos without forgetting what it owes", async () => {
    await createTodo({ title: "seed", department: "ops" });
    const made = (await expectStatus(call("POST", "/api/calendar/series", body({ rule: { freq: "daily", interval: 1 }, leadMin: 0, stackLimit: 2 })), 201)).series;
    vi.setSystemTime(new Date(at("2027-01-08", "08:10")));
    const reply = (await expectStatus(call("PATCH", `/api/calendar/series/${made.id}`, { board: "ops" }), 200)).series;
    expect(reply.atRisk).toMatchObject({ open: 2, waiting: 3 });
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

  it("counts no link a session can get by itself: self-starting the Todo, or handing it on to itself", async () => {
    const todoId = (await made()).occurrences[0]!.todoId;
    setStatus(todoId, "executing");
    const caller = callerOf("route-worker");
    link(caller.id, todoId, { selfStarted: true });
    expect(registry.getSession(caller.id)?.workItemId).toBe(todoId);
    expect((await skip(todoId, caller.headers)).body.code).toBe("calendar_occurrence_executing");
    // A brief that lands in the session already linked is recorded like this (delegation-handoff.ts).
    const landed = (actor: string) => store.appendWorkItemEvent({ workItemId: todoId, kind: "delegation_landed", actor, detail: { sessionId: caller.id, via: "delegation" } });
    landed(`session:${caller.id}`);
    expect((await skip(todoId, caller.headers)).body.code).toBe("calendar_occurrence_executing");
    expect(statusOf(todoId)).toBe("executing");
    landed("operator");
    await expectStatus(skip(todoId, caller.headers), 200);
  });

  it("stops counting a hand-off once the session has landed on another Todo and back", async () => {
    const todoId = (await made()).occurrences[0]!.todoId;
    const other = await createTodo({ title: "other", department: "platform" });
    const caller = callerOf("route-worker");
    link(caller.id, todoId, { via: "dispatch" });
    for (const id of [other, todoId]) link(caller.id, id, {});
    setStatus(todoId, "executing");
    expect((await skip(todoId, caller.headers)).body.code).toBe("calendar_occurrence_executing");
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

  it("leaves open, when it deletes a series, a Todo the operator detached it from", async () => {
    const one = await made();
    const todoId = one.occurrences[0]!.todoId;
    const caller = callerOf("route-worker");
    link(caller.id, todoId, { via: "dispatch" });
    expect((await import("../../work-items/todo-detachments.js")).detachSessionFromTodo({ todoId, sessionId: caller.id, by: "operator" })).toMatchObject({ ok: true });
    expect(await expectStatus(call("DELETE", `/api/calendar/series/${one.id}?closeOpen=true`, undefined, caller.headers), 200)).toMatchObject({ closed: 0, left: 1 });
    expect(statusOf(todoId)).toBe("backlog");
  });
});

describe("recent changes (FR-072)", () => {
  const daily = { rule: { freq: "daily", interval: 1 }, leadMin: 0 };
  const changes = async (headers?: Record<string, string>) =>
    (await expectStatus(call("GET", "/api/calendar/changes?owner=@operator", undefined, headers), 200)).changes as Array<{ todoId?: string; title?: string; undoable: boolean; after: { skipped?: string } | null }>;
  const skips = (list: Awaited<ReturnType<typeof changes>>) => list.filter((change) => change.after?.skipped !== undefined);

  it("tells the owner of an employee's skip, and nobody who is off the private board it was on", async () => {
    const made = (await expectStatus(call("POST", "/api/calendar/series", secret(daily)), 201)).series;
    await expectStatus(call("POST", `/api/calendar/occurrences/${made.occurrences[0].todoId}/skip`, { owner: "@operator" }, callerOf("insider").headers), 200);
    // Named as the Todo it skipped, and by who did it in the change's actor alone, which is what a member's reply rewords.
    expect(skips(await changes())).toEqual([expect.objectContaining({
      todoId: made.occurrences[0].todoId, title: made.template.title, undoable: false,
      // Without the board on record: the Todo may have left it, for one whose readers are not on it.
      after: { skipped: made.occurrences[0].todoId, outcome: expect.stringMatching(/^skipped/) },
    })]);
    expect(skips(await changes(callerOf("insider").headers))).toHaveLength(1);
    expect(skips(await changes(callerOf("route-worker").headers))).toEqual([]);
  });

  it("goes by the board the skipped Todo is on, when that is no longer its series'", async () => {
    const made = (await expectStatus(call("POST", "/api/calendar/series", body(daily)), 201)).series;
    db.prepare("UPDATE work_items SET department = 'home' WHERE id = ?").run(made.occurrences[0].todoId);
    await expectStatus(call("POST", `/api/calendar/occurrences/${made.occurrences[0].todoId}/skip`, { owner: "@operator" }, callerOf("insider").headers), 200);
    expect(skips(await changes())).toHaveLength(1);
    expect(skips(await changes(callerOf("route-worker").headers))).toEqual([]);
  });

  it("keeps a skip from whoever is off the private board its Todo went to since", async () => {
    const made = (await expectStatus(call("POST", "/api/calendar/series", body(daily)), 201)).series;
    await expectStatus(call("POST", `/api/calendar/occurrences/${made.occurrences[0].todoId}/skip`, { owner: "@operator" }, callerOf("insider").headers), 200);
    expect(skips(await changes(callerOf("route-worker").headers))).toHaveLength(1);
    db.prepare("UPDATE work_items SET department = 'home' WHERE id = ?").run(made.occurrences[0].todoId);
    expect(skips(await changes(callerOf("route-worker").headers))).toEqual([]);
    expect(skips(await changes())).toHaveLength(1);
  });
});

describe("the repeat a Todo was made by, on its page (plan call C64)", () => {
  const repeatOf = async (todoId: string, headers?: Record<string, string>) =>
    (await expectStatus(call("GET", `/api/work-items/${todoId}/schedule`, undefined, headers), 200)).repeat;
  const daily = (extra: Record<string, unknown> = {}) => body({ rule: { freq: "daily", interval: 1 }, fixedTime: "09:00", leadMin: 0, ...extra });

  it("says that it repeats, how and when, and which repeat", async () => {
    const made = (await expectStatus(call("POST", "/api/calendar/series", daily()), 201)).series;
    expect(await repeatOf(made.occurrences[0].todoId)).toEqual({
      seriesId: made.id, owner: "@operator", rule: { freq: "daily", interval: 1 }, fixedTime: "09:00", preferredTime: null, preferredFlexMin: null, paused: false, endsOn: null,
    });
  });

  it("says nothing of a Todo that no repeat made, or of a repeat that was deleted", async () => {
    const plain = await createTodo({ title: "Plain", department: "platform" });
    expect(await repeatOf(plain)).toBeNull();
    const made = (await expectStatus(call("POST", "/api/calendar/series", daily()), 201)).series;
    await expectStatus(call("DELETE", `/api/calendar/series/${made.id}`, { owner: "@operator" }, { "content-length": "1" }), 200);
    expect(await repeatOf(made.occurrences[0].todoId)).toBeNull();
  });

  it("says nothing to a reader who may not read the repeat's board, though they read the Todo", async () => {
    const made = (await expectStatus(call("POST", "/api/calendar/series", secret({ rule: { freq: "daily", interval: 1 }, leadMin: 0 })), 201)).series;
    const todoId = made.occurrences[0].todoId as string;
    const insider = callerOf("insider").headers;
    expect(await repeatOf(todoId, insider)).toMatchObject({ seriesId: made.id });
    // The Todo is moved to a board anyone reads; the repeat stays on the private one.
    db.prepare("UPDATE work_items SET department = 'platform' WHERE id = ?").run(todoId);
    const outsider = callerOf("route-worker").headers;
    const reply = await expectStatus(call("GET", `/api/work-items/${todoId}/schedule`, undefined, outsider), 200);
    expect([reply.repeat, reply.seriesId]).toEqual([null, null]);
    expect(JSON.stringify(reply)).not.toContain("zebrafish");
    expect(JSON.stringify(reply)).not.toContain(made.id);
  });

  it("says nothing to a session that may not read the calendar the repeat is on", async () => {
    const made = (await expectStatus(call("POST", "/api/calendar/series", daily()), 201)).series;
    const stranger = registry.createSession({ engine: "codex", source: "web", sourceRef: "web:stranger-repeat" } as never);
    const headers = {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
      [identity.CALLER_SESSION_HEADER]: stranger.id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(stranger.id),
    };
    expect(await repeatOf(made.occurrences[0].todoId, headers)).toBeNull();
  });
});

describe("a preferred time of a series (plan call G10.5)", () => {
  const everyDay = (extra: Record<string, unknown> = {}, template: Record<string, unknown> = {}) =>
    body({ rule: { freq: "daily", interval: 1 }, template: { title: "Walk the dog", estimateMin: 30, ...template }, ...extra });
  const make = async (extra: Record<string, unknown> = {}, template: Record<string, unknown> = {}) =>
    (await expectStatus(call("POST", "/api/calendar/series", everyDay(extra, template)), 201)).series;
  const todoOf = async (todoId: string) => expectStatus(call("GET", `/api/work-items/${todoId}/schedule`), 200);

  it("is given to each Todo it makes, which the calendar places like any other", async () => {
    const made = await make({}, { preferredTime: "12:30" });
    expect(made.template).toMatchObject({ preferredTime: "12:30", preferredFlexMin: 60 });
    expect(await todoOf(made.occurrences[0].todoId)).toMatchObject({
      preferredTime: "12:30", preferredFlexMin: 60, fixedStart: null, autoSchedule: true, seriesId: made.id,
    });
  });

  it("takes how far it may move, and says both on the repeat a Todo was made by", async () => {
    const made = await make({}, { preferredTime: "12:30", preferredFlexMin: 120 });
    const reply = await todoOf(made.occurrences[0].todoId);
    expect(reply).toMatchObject({ preferredTime: "12:30", preferredFlexMin: 120 });
    expect(reply.repeat).toMatchObject({ preferredTime: "12:30", preferredFlexMin: 120, fixedTime: null });
  });

  it("is left out of a series that has none", async () => {
    const made = await make();
    expect(made.template).not.toHaveProperty("preferredTime");
    expect(await todoOf(made.occurrences[0].todoId)).toMatchObject({ preferredTime: null, preferredFlexMin: null });
    expect((await todoOf(made.occurrences[0].todoId)).repeat).toMatchObject({ preferredTime: null, preferredFlexMin: null });
  });

  it("is never given beside a fixed time: a body that sends both is refused", async () => {
    expect((await call("POST", "/api/calendar/series", everyDay({ fixedTime: "09:00" }, { preferredTime: "12:30" }))).status).toBe(400);
    const made = await make();
    expect((await call("PATCH", `/api/calendar/series/${made.id}`, { fixedTime: "09:00", template: { preferredTime: "12:30" } })).status).toBe(400);
  });

  it("clears the fixed time when it is set, and is cleared by one", async () => {
    const fixed = await make({ fixedTime: "09:00" });
    const around = (await expectStatus(call("PATCH", `/api/calendar/series/${fixed.id}`, { template: { preferredTime: "12:30" } }), 200)).series;
    expect([around.fixedTime, around.template.preferredTime, around.template.preferredFlexMin]).toEqual([null, "12:30", 60]);
    const back = (await expectStatus(call("PATCH", `/api/calendar/series/${around.id}`, { fixedTime: "10:00" }), 200)).series;
    expect([back.fixedTime, back.template.preferredTime]).toEqual(["10:00", null]);
    expect(back.template).not.toHaveProperty("preferredFlexMin");
  });

  it("is cleared with null, taking how far it may move with it, and a change leaves the Todos already made", async () => {
    const made = await make({}, { preferredTime: "12:30", preferredFlexMin: 30 });
    const cleared = (await expectStatus(call("PATCH", `/api/calendar/series/${made.id}`, { template: { preferredTime: null } }), 200)).series;
    expect(cleared.template).toMatchObject({ preferredTime: null });
    expect(cleared.template).not.toHaveProperty("preferredFlexMin");
    expect(await todoOf(made.occurrences[0].todoId)).toMatchObject({ preferredTime: "12:30", preferredFlexMin: 30 });
  });

  it.each([
    ["a time off the 5-minute step", { preferredTime: "12:32" }],
    ["a time that is not a time", { preferredTime: "noon" }],
    ["a flex that is not one of the four", { preferredTime: "12:30", preferredFlexMin: 45 }],
    ["a flex with no time", { preferredFlexMin: 60 }],
  ])("refuses %s", async (_, template) => {
    const reply = await call("POST", "/api/calendar/series", everyDay({}, template));
    expect(reply.status, JSON.stringify(reply.body)).toBe(400);
  });

  it("is left alone by a template change that does not name it", async () => {
    const made = await make({}, { preferredTime: "12:30", preferredFlexMin: 120 });
    const renamed = (await expectStatus(call("PATCH", `/api/calendar/series/${made.id}`, { template: { title: "Walk Rex" } }), 200)).series;
    expect(renamed.template).toMatchObject({ title: "Walk Rex", preferredTime: "12:30", preferredFlexMin: 120 });
  });
});
