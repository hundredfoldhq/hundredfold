import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardHarness } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-personal-department-reads-"));

/**
 * T104 (calls C81 and C82). An employee of a person's personal department reads what that person reads, judged on every
 * request and whoever started its session; an employee only its file says is in the department reads nothing and starts
 * nowhere; the organisation's route leaves a person's own employees alone; and one whose person is no active owner is
 * started by no route.
 */

let h: BoardHarness;
let w: typeof import("./personal-world.js");
let s: PersonalWorld;
let registry: typeof import("../../sessions/registry.js");
let readable: typeof import("../../calendar/privacy/readable.js");
let standing: typeof import("../../calendar/privacy/personal-employees.js");
let identity: typeof import("../../mcp/identity.js");

beforeAll(async () => {
  const world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  registry = await import("../../sessions/registry.js");
  readable = await import("../../calendar/privacy/readable.js");
  standing = await import("../../calendar/privacy/personal-employees.js");
  identity = await import("../../mcp/identity.js");
}, 120_000);
afterAll(async () => { await h?.close(); });

const owner = (who: "op" | "other") => (who === "op" ? s.op : s.other);
const as = (who: "op" | "other", method: string, url: string, body?: unknown) =>
  import("./operator-world.js").then((world) => world.asOwner(h, owner(who), method, url, body));

/** A chat of this employee, started by `startedBy` (whose account the session then acts for), or by nobody. */
async function chat(employee: string, startedBy?: "op" | "other"): Promise<string> {
  const { recordRequester } = await import("../../calendar/privacy/requesters.js");
  const id = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, employee } as never).id;
  if (startedBy) recordRequester(h.db, id, { person: startedBy === "op" ? "@operator" : s.other.slot, source: "started", scopeBoard: null });
  return id;
}
const visibility = (sessionId: string, employee: string | null) => new readable.Visibility(h.db, { kind: "session", sessionId, employee });
const asSession = (sessionId: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: sessionId,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(sessionId),
});

describe("what an employee of the personal department reads", () => {
  it("is the board and the Todos of its person, and nothing of anybody else's", async () => {
    const see = visibility(await chat(s.planner), s.planner);
    expect([see.canReadBoard(s.opBoard), see.canReadTodo(s.opTodo)]).toEqual([true, true]);
    expect([see.canReadBoard(s.otherBoard), see.canReadTodo(s.otherTodo), see.canReadTodo(s.hiringTodo)]).toEqual([false, false, false]);
    const sams = visibility(await chat(s.sams), s.sams);
    expect([sams.canReadTodo(s.otherTodo), sams.canReadTodo(s.hiringTodo), sams.canReadTodo(s.opTodo)]).toEqual([true, true, false]);
  });

  it("is judged by its person and never by who started the session", async () => {
    // The other owner starts the operator's planner, and the operator starts the other owner's: neither widens or narrows it.
    const planner = visibility(await chat(s.planner, "other"), s.planner);
    expect([planner.canReadTodo(s.opTodo), planner.canReadTodo(s.otherTodo), planner.canReadTodo(s.hiringTodo)]).toEqual([true, false, false]);
    const sams = visibility(await chat(s.sams, "op"), s.sams);
    expect([sams.canReadTodo(s.otherTodo), sams.canReadTodo(s.opTodo)]).toEqual([true, false]);
    // A company employee started by the operator reads through them, which is what it did before this existed.
    const outsider = visibility(await chat(s.outsider, "op"), s.outsider);
    expect(outsider.canReadTodo(s.opTodo)).toBe(true);
  });

  it("answers 'not found' on a private board its person is not on, even when somebody who is on it started the session", async () => {
    const id = await chat(s.planner, "other");
    const reply = await h.request("GET", `/api/work-items/${s.hiringTodo}`, { bearer: true, headers: asSession(id) });
    const missing = await h.request("GET", "/api/work-items/LON-999999", { bearer: true, headers: asSession(id) });
    expect([reply.status, reply.body]).toEqual([missing.status, missing.body]);
    expect(reply.status).toBe(404);
    const own = await h.request("GET", `/api/work-items/${s.opTodo}`, { bearer: true, headers: asSession(id) });
    expect(own.status).toBe(200);
  });

  it("is lost when it is moved out of the department, and comes back when it is moved back", async () => {
    const id = await chat(s.planner);
    const file = w.readEmployeeFile(s.opBoard, s.planner);
    fs.rmSync(path.join(process.env.HUNDREDFOLD_HOME!, "org", s.opBoard, `${s.planner}.yaml`));
    w.writeEmployee("ops", s.planner, { persona: file.persona });
    await w.reloadOrg(h);
    expect(visibility(id, s.planner).canReadTodo(s.opTodo)).toBe(false);
    expect(standing.personalEmployeeStanding(h.db, s.planner)).toBeUndefined();
    fs.rmSync(path.join(process.env.HUNDREDFOLD_HOME!, "org", "ops", `${s.planner}.yaml`));
    w.writeEmployee(s.opBoard, s.planner, { persona: file.persona });
    await w.reloadOrg(h);
    expect(visibility(id, s.planner).canReadTodo(s.opTodo)).toBe(true);
  });

  it("is lost on the next request once its person's account is disabled", async () => {
    const id = await chat(s.sams);
    expect(visibility(id, s.sams).canReadTodo(s.otherTodo)).toBe(true);
    h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(s.other.id);
    try {
      expect(visibility(id, s.sams).canReadTodo(s.otherTodo)).toBe(false);
      expect(standing.personalEmployeeStanding(h.db, s.sams)).toEqual({ person: s.other.slot, activeOwner: false });
    } finally {
      h.db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(s.other.id);
    }
    expect(visibility(id, s.sams).canReadTodo(s.otherTodo)).toBe(true);
  });

  it("opens the calendar's Google titles to its person's employee and to no other's", async () => {
    const planner = await chat(s.planner);
    const sams = await chat(s.sams);
    expect([readable.readsExternalEvents(h.db, { kind: "session", sessionId: planner, employee: s.planner }, "@operator"),
      readable.readsExternalEvents(h.db, { kind: "session", sessionId: planner, employee: s.planner }, s.other.slot)]).toEqual([true, false]);
    expect(readable.readsExternalEvents(h.db, { kind: "session", sessionId: sams, employee: s.sams }, "@operator")).toBe(false);
  });
});

describe("the calendars it uses", () => {
  it("are its person's alone: neither owner's employees open the other's, and a file with no row opens none", async () => {
    const { sessionCalendars } = await import("../../calendar/privacy/session-calendars.js");
    const calendars = async (employee: string, startedBy?: "op" | "other") =>
      sessionCalendars(h.db, { kind: "session", sessionId: await chat(employee, startedBy), employee });
    const planner = await calendars(s.planner, "other");
    const sams = await calendars(s.sams, "op");
    expect([planner.opens("@operator"), planner.opens(s.other.slot), planner.own, planner.actsFor("@operator")]).toEqual([true, false, "@operator", false]);
    expect([sams.opens(s.other.slot), sams.opens("@operator"), sams.own, sams.actsForOwner()]).toEqual([true, false, s.other.slot, false]);
    const stray = await calendars(s.stray, "op");
    expect([stray.opens("@operator"), stray.opens(s.other.slot)]).toEqual([false, false]);
    // An ordinary employee still opens the operator's, as it always did.
    expect((await calendars(s.outsider)).opens("@operator")).toBe(true);
  });
});

describe("one made new", () => {
  it("is made under a name no session has used, no row holds and the roster does not have", async () => {
    const inRoster = (name: string) => name === s.outsider;
    expect(standing.freshPersonalEmployeeName(h.db, "scheduler", inRoster)).toBe("scheduler");
    await chat("scheduler");
    expect(standing.freshPersonalEmployeeName(h.db, "scheduler", inRoster)).toBe("scheduler-2");
    expect(standing.freshPersonalEmployeeName(h.db, s.planner, () => false)).toBe(`${s.planner}-2`);
    expect(standing.freshPersonalEmployeeName(h.db, s.outsider, inRoster)).toBe(`${s.outsider}-2`);
  });
});

describe("its chats", () => {
  it("are marked with the personal board from the write that makes them, and read by its person alone, whoever started them", async () => {
    const id = await chat(s.planner, "other");
    expect(h.db.prepare("SELECT department FROM session_private_marks WHERE session_id = ?").pluck().all(id)).toEqual([s.opBoard]);
    const mine = await as("op", "GET", `/api/sessions/${id}`);
    const theirs = await as("other", "GET", `/api/sessions/${id}`);
    const missing = await as("other", "GET", "/api/sessions/00000000-0000-4000-8000-0000000000aa");
    expect(mine.status).toBe(200);
    expect([theirs.status, theirs.body]).toEqual([missing.status, missing.body]);
    // An ordinary employee's chat carries no such mark.
    const ordinary = await chat(s.outsider);
    expect(h.db.prepare("SELECT 1 FROM session_private_marks WHERE session_id = ?").get(ordinary)).toBeUndefined();
  });
});

describe("its plain lists", () => {
  it("show its person's personal board and leave every other private board out", async () => {
    const see = visibility(await chat(s.planner), s.planner);
    expect(see.hiddenBoards()).toEqual([s.otherBoard, s.hiringBoard, s.memberBoard].sort());
    expect(see.hiddenBoards(new Set([s.hiringBoard]))).not.toContain(s.opBoard);
    // An ordinary employee's list leaves out every private board it does not name, its person's included.
    const outsider = visibility(await chat(s.outsider, "op"), s.outsider);
    expect(outsider.hiddenBoards()).toContain(s.opBoard);
  });
});

describe("its persona and the role made from it", () => {
  const view = (reply: { body: any }, name: string) => reply.body.employees.find((e: { name: string }) => e.name === name);

  it("are its person's alone: others see its name, display name and engine", async () => {
    const mine = await as("op", "GET", "/api/org");
    const theirs = await as("other", "GET", "/api/org");
    expect(view(mine, s.planner)).toMatchObject({ name: s.planner, displayName: s.planner, engine: "claude" });
    expect(view(mine, s.planner).role).toBeTypeOf("string");
    expect(view(theirs, s.planner)).toMatchObject({ name: s.planner, displayName: s.planner, engine: "claude" });
    expect(view(theirs, s.planner).role).toBeUndefined();
    expect(JSON.stringify(view(theirs, s.planner))).not.toMatch(/"persona"|private words/);
    expect(JSON.stringify(view(theirs, s.members))).not.toContain("private words");
    // The other owner reads their own employee's role, as the operator reads theirs.
    expect(view(theirs, s.sams).role).toBeTypeOf("string");
    // An ordinary employee keeps its role for everybody.
    expect(view(theirs, s.outsider).role).toBeTypeOf("string");
    expect((await as("op", "GET", `/api/org/employees/${s.planner}`)).body.persona).toContain("private words");
    expect((await as("other", "GET", `/api/org/employees/${s.planner}`)).body.persona).toBeUndefined();
    // A session reads it as nobody's.
    const session = await chat(s.outsider);
    const read = await h.request("GET", `/api/org/employees/${s.planner}`, { bearer: true, headers: asSession(session) });
    expect(JSON.stringify(read.body)).not.toContain("private words");
  });
});

describe("a file in the department that no row backs, and an employee moved in by the organisation's route", () => {
  it("reads nothing, even through the person who started its session", async () => {
    const id = await chat(s.stray, "op");
    const see = visibility(id, s.stray);
    expect([see.canReadBoard(s.opBoard), see.canReadTodo(s.opTodo)]).toEqual([false, false]);
    expect(standing.employeeStanding(h.db, s.stray)).toMatchObject({ kind: "stray" });
    expect(readable.readsExternalEvents(h.db, { kind: "session", sessionId: id, employee: s.stray }, "@operator")).toBe(false);
  });

  it("starts nowhere: on the personal board, on a shared Todo, by a session or an assignment", async () => {
    const refusals = [s.opTodo, s.sharedTodo].map((todo) => {
      const item = { id: todo, rootId: todo, department: todo === s.opTodo ? s.opBoard : "ops" };
      return standing.employeeStanding(h.db, s.stray).kind === "stray"
        && import("../../calendar/privacy/dispatch-refusal.js").then((m) => m.dispatchRefusal(h.db, item, s.stray, { kind: "person", slots: ["@operator"] })?.code);
    });
    expect(await Promise.all(refusals)).toEqual(["personal_employee", "personal_employee"]);
    const spawn = await h.operator("POST", "/api/sessions", { employee: s.stray, prompt: "hello" });
    expect([spawn.status, spawn.body.error]).toEqual([403, expect.stringContaining("started by nothing")]);
    const assign = await h.operator("POST", `/api/work-items/${s.sharedTodo}/assign`, { assignee: s.stray });
    expect([assign.status, assign.body.code]).toEqual([409, "personal_employee"]);
  });

  it("is not made by the organisation's route: nobody is moved in or out of a personal department, and a person's employee is not changed", async () => {
    const moved = await as("op", "PATCH", `/api/org/employees/${s.outsider}`, { department: s.opBoard });
    expect([moved.status, moved.body.code]).toEqual([409, "personal_department"]);
    // A file no row backs is nobody's to change, moved out of the department or not.
    const out = await as("op", "PATCH", `/api/org/employees/${s.stray}`, { department: "ops" });
    expect([out.status, out.body.code]).toEqual([409, "personal_employee"]);
    const changed = await as("op", "PATCH", `/api/org/employees/${s.planner}`, { persona: "rewritten" });
    expect([changed.status, changed.body.code]).toEqual([409, "personal_employee"]);
    expect(w.readEmployeeFile(s.opBoard, s.planner).persona).toBe(`${s.planner} persona, private words`);
    expect(w.readEmployeeFile("ops", s.outsider).department).toBe("ops");
    // An ordinary employee is still changed by it.
    expect((await as("op", "PATCH", `/api/org/employees/${s.outsider}`, { persona: "new words" })).status).toBe(200);
  });
});

describe("one changed outside the app", () => {
  it("is labelled with what the file says now, and is not locked", async () => {
    const employee = (await import("../../gateway/org-registry.js")).orgRegistry(h.context.getConfig()).get(s.sams)!;
    expect(standing.changedOutside(h.db, employee)).toBeUndefined();
    w.writeEmployee(s.otherBoard, s.sams, { persona: "somebody edited this", model: "opus" });
    await w.reloadOrg(h);
    const changed = (await import("../../gateway/org-registry.js")).orgRegistry(h.context.getConfig()).get(s.sams)!;
    expect(standing.changedOutside(h.db, changed)).toEqual({ persona: "somebody edited this", engine: "claude", model: "opus" });
    // Still reads and still starts: a label and not a lock.
    expect(standing.personalEmployeeStanding(h.db, s.sams)).toEqual({ person: s.other.slot, activeOwner: true });
    // Its person saving it clears the label.
    standing.acceptPersonalEmployeeChange(h.db, changed);
    expect(standing.changedOutside(h.db, changed)).toBeUndefined();
  });

  it("is written by no writer but its person's route, whatever asks the file writer", async () => {
    const { installPersonalEmployeeGuard } = await import("../../gateway/org-personal.js");
    const files = await import("../../gateway/org-yaml-files.js");
    const file = path.join(process.env.HUNDREDFOLD_HOME!, "org", s.opBoard, `${s.planner}.yaml`);
    const before = fs.readFileSync(file, "utf-8");
    installPersonalEmployeeGuard();
    try {
      expect(files.updateEmployeeYaml(s.planner, { persona: "a team-wide rewrite" })).toBe(false);
      expect(fs.readFileSync(file, "utf-8")).toBe(before);
      // The person's own route is the one writer.
      expect(files.updateEmployeeYaml(s.planner, { persona: "as the person saved it" }, { personal: true })).toBe(true);
      expect(fs.readFileSync(file, "utf-8")).toContain("as the person saved it");
      // An ordinary employee is written as before.
      expect(files.updateEmployeeYaml(s.outsider, { persona: "ordinary words" })).toBe(true);
    } finally {
      files.setPersonalEmployeeGuard(undefined);
      fs.writeFileSync(file, before);
    }
  });

  it("is left alone by a fallback or a manager's change given to a whole team", async () => {
    w.writeEmployee("ops", "boss", { rank: "manager" });
    w.writeEmployee(s.opBoard, "under-boss", { reportsTo: "boss" });
    h.db.prepare("INSERT OR REPLACE INTO personal_employees (employee, department, person, fingerprint, created_at) VALUES ('under-boss', ?, '@operator', 'x', 'x')").run(s.opBoard);
    w.writeEmployee("ops", "ordinary-report", { reportsTo: "boss" });
    await w.reloadOrg(h);
    const { orgRegistry } = await import("../../gateway/org-registry.js");
    const { fallbackCascadeReports } = await import("../../gateway/org-fallback-cascade.js");
    const { isPersonalEmployee } = await import("../../gateway/org-personal.js");
    const registry = orgRegistry(h.context.getConfig());
    expect(fallbackCascadeReports(registry, "boss")).toEqual(expect.arrayContaining(["under-boss", "ordinary-report"]));
    const reached = fallbackCascadeReports(registry, "boss", isPersonalEmployee);
    expect(reached).toContain("ordinary-report");
    expect(reached).not.toContain("under-boss");
    const before = fs.readFileSync(path.join(process.env.HUNDREDFOLD_HOME!, "org", s.opBoard, "under-boss.yaml"), "utf-8");
    const patched = await as("op", "PATCH", "/api/org/employees/boss", { displayName: "Boss" });
    expect(patched.status).toBe(200);
    expect(fs.readFileSync(path.join(process.env.HUNDREDFOLD_HOME!, "org", s.opBoard, "under-boss.yaml"), "utf-8")).toBe(before);
  });
});

describe("one whose person is not an active owner account", () => {
  /** Asked by its person (the default), or by the operator and somebody else's account alone: a member's employee is reached by its member and nobody else. */
  const refusalFor = async (employee: string, byItsPerson = true) => {
    const { dispatchRefusal } = await import("../../calendar/privacy/dispatch-refusal.js");
    const item = { id: s.sharedTodo, rootId: s.sharedTodo, department: "ops" };
    const slots = byItsPerson ? standing.personalSlots(h.db, standing.personalEmployeePerson(h.db, employee)!).concat(["@operator", s.other.slot]) : ["@operator"];
    return dispatchRefusal(h.db, item, employee, { kind: "person", slots });
  };

  it("is a board member's, and is started by no route", async () => {
    expect(standing.personalEmployeeStanding(h.db, s.members)).toEqual({ person: `user:${s.member.userId}`, activeOwner: false });
    expect((await refusalFor(s.members, false))?.code).toBe("personal_employee");
    expect(standing.personalEmployeeStartRefusal(h.db, s.members)).toContain("not an active owner");
    const spawn = await h.operator("POST", "/api/sessions", { employee: s.members, prompt: "hello" });
    expect([spawn.status, spawn.body.error]).toEqual([403, expect.stringContaining("board member's own employees")]);
    const assign = await h.operator("POST", `/api/work-items/${s.sharedTodo}/assign`, { assignee: s.members });
    expect([assign.status, assign.body.code]).toEqual([409, "personal_employee"]);
    const delegate = await h.operator("POST", "/api/delegations", { employee: s.members, task: "do it" });
    expect([delegate.status, delegate.body.code]).toEqual([409, "personal_employee"]);
  });

  it("is an owner's made a member since: it stops at once, and starts again with the role", async () => {
    expect((await refusalFor(s.sams))).toBeUndefined();
    h.db.prepare("UPDATE users SET instance_role = 'member' WHERE id = ?").run(s.other.id);
    try {
      expect(standing.personalEmployeeStanding(h.db, s.sams)).toEqual({ person: s.other.slot, activeOwner: false });
      expect((await refusalFor(s.sams, false))?.code).toBe("personal_employee");
    } finally {
      h.db.prepare("UPDATE users SET instance_role = 'owner' WHERE id = ?").run(s.other.id);
    }
    expect(await refusalFor(s.sams)).toBeUndefined();
  });
});
