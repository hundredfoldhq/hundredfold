import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-personal-department-route-"));

vi.mock("../../plugins/host/permissions.js", () => ({ assertVerbAllowed: () => undefined }));

/**
 * The route that makes a person's own employee (call C88, `/api/personal-employees`), the last of the child: nothing can
 * have one before it, so everything above it already holds. Only the person, only where `@operator` is one account, and never a
 * board member; it is the only writer of an employee's file and row.
 */

let h: BoardHarness;
let w: typeof import("./personal-world.js");
let world: typeof import("./operator-world.js");
let s: PersonalWorld;
let registry: typeof import("../../sessions/registry.js");
let standing: typeof import("../../calendar/privacy/personal-employees.js");
let identity: typeof import("../../mcp/identity.js");

beforeAll(async () => {
  world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  registry = await import("../../sessions/registry.js");
  standing = await import("../../calendar/privacy/personal-employees.js");
  identity = await import("../../mcp/identity.js");
  (await import("../../gateway/org-personal.js")).installPersonalEmployeeGuard();
}, 120_000);
afterAll(async () => { await h?.close(); });

const op = (method: string, url: string, body?: unknown) => world.asOwner(h, s.op, method, url, body);
const sam = (method: string, url: string, body?: unknown) => world.asOwner(h, s.other, method, url, body);
const BASE = "/api/personal-employees";
const fileOf = (department: string, name: string): string => path.join(process.env.HUNDREDFOLD_HOME!, "org", department, `${name}.yaml`);
const rowOf = (name: string) => h.db.prepare("SELECT employee, department, person, fingerprint FROM personal_employees WHERE employee = ?").get(name) as
  { employee: string; department: string; person: string; fingerprint: string } | undefined;

describe("making one", () => {
  it("writes its file and its row in the person's own department, under a name no session has used", async () => {
    const made = await op("POST", BASE, { displayName: "Planner Two", persona: "I plan the week. Private words." });
    expect(made.status, made.text).toBe(201);
    const name = made.body.name as string;
    expect(name).toBe("planner-two");
    expect(made.body).toMatchObject({ displayName: "Planner Two", department: s.opBoard, persona: "I plan the week. Private words." });
    expect(fs.existsSync(fileOf(s.opBoard, name))).toBe(true);
    const loaded = (await import("../../gateway/org-registry.js")).orgRegistry(h.context.getConfig()).get(name)!;
    expect(rowOf(name)).toMatchObject({ department: s.opBoard, person: "@operator", fingerprint: standing.fingerprintOf(loaded) });
    expect(standing.employeeStanding(h.db, name)).toMatchObject({ kind: "personal", person: "@operator", activeOwner: true });
    // The second under the same words is a new one, and a name a chat has used is never taken again.
    const again = await op("POST", BASE, { displayName: "Planner Two", persona: "x" });
    expect(again.body.name).toBe("planner-two-2");
    registry.createSession({ engine: "claude", source: "web", sourceRef: "web:x", sessionKey: "web:x", employee: "planner-three" } as never);
    const third = await op("POST", BASE, { displayName: "Planner Three", persona: "x" });
    expect(third.body.name).toBe("planner-three-2");
    // It can be started, as one of theirs.
    const started = await op("POST", "/api/sessions", { prompt: "plan", employee: name });
    expect(started.status, started.text).toBeLessThan(300);
  });

  it("never writes over a file that is there: a broken one is not in the roster, and its name is not free", async () => {
    const broken = fileOf(s.opBoard, "weekly-helper");
    fs.mkdirSync(path.dirname(broken), { recursive: true });
    fs.writeFileSync(broken, "name: [this is not closed\npersona: kept as it was\n", "utf-8");
    const made = await op("POST", BASE, { displayName: "Weekly Helper", persona: "x" });
    expect(made.status, made.text).toBe(201);
    expect(made.body.name).toBe("weekly-helper-2");
    expect(fs.readFileSync(broken, "utf-8")).toBe("name: [this is not closed\npersona: kept as it was\n");
    // A file that appears between choosing the name and writing it is not written over either.
    const racing = fileOf(s.opBoard, "racing-helper");
    const real = fs.writeFileSync;
    let once = true;
    const spy = vi.spyOn(fs, "writeFileSync").mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
      if (once && String(file) === racing) { once = false; real(racing, "someone got there first\n"); }
      return (real as (...args: unknown[]) => void)(file, ...rest);
    }) as never);
    try {
      const second = await op("POST", BASE, { displayName: "Racing Helper", persona: "x" });
      expect(second.status, second.text).toBe(201);
      expect(second.body.name).toBe("racing-helper-2");
      expect(fs.readFileSync(racing, "utf-8")).toBe("someone got there first\n");
    } finally { spy.mockRestore(); }
  });

  it("does not take the name of a company employee that has never had a chat", async () => {
    // Neither a file nor a session holds the name, so only the roster says it is taken: the company's employee keeps it.
    const company = path.join(process.env.HUNDREDFOLD_HOME!, "org", "ops");
    fs.mkdirSync(company, { recursive: true });
    fs.writeFileSync(path.join(company, "lamplighter.yaml"), "name: lamplighter\ndisplayName: Lamplighter\ndepartment: ops\nrank: employee\nengine: claude\npersona: lights lamps\n");
    fs.writeFileSync(path.join(company, "Night-Owl.yaml"), "name: Night-Owl\ndisplayName: Night Owl\ndepartment: ops\nrank: employee\nengine: claude\npersona: stays up\n");
    await w.reloadOrg(h);
    const roster = (await import("../../gateway/org-registry.js")).orgRegistry(h.context.getConfig());
    expect([roster.has("lamplighter"), roster.has("Night-Owl")]).toEqual([true, true]);
    expect(h.db.prepare("SELECT COUNT(*) FROM sessions WHERE employee IN ('lamplighter', 'Night-Owl')").pluck().get()).toBe(0);
    const before = fs.readFileSync(path.join(company, "lamplighter.yaml"), "utf-8");
    for (const [displayName, taken, fresh] of [["Lamplighter", "lamplighter", "lamplighter-2"], ["Night Owl", "night-owl", "night-owl-2"]] as const) {
      const made = await op("POST", BASE, { displayName, persona: "mine" });
      expect([displayName, made.status, made.body.name]).toEqual([displayName, 201, fresh]);
      expect(rowOf(taken)).toBeUndefined();
      expect(rowOf(fresh)).toMatchObject({ department: s.opBoard, person: "@operator" });
      // The company's employee is as it was: its file, and it is no personal employee.
      expect(standing.employeeStanding(h.db, taken === "night-owl" ? "Night-Owl" : taken).kind).toBe("ordinary");
    }
    expect(fs.readFileSync(path.join(company, "lamplighter.yaml"), "utf-8")).toBe(before);
  });

  it("lists theirs and not the other person's, with what the file says now where it is not what they saved", async () => {
    const mine = await op("GET", BASE);
    expect(mine.status).toBe(200);
    const names = (mine.body.employees as Array<{ name: string }>).map((employee) => employee.name);
    expect(names).toContain("planner-two");
    expect(names).not.toContain(s.sams);
    expect(names).not.toContain(s.stray);
    expect(mine.body.employees.every((employee: Record<string, unknown>) => employee.changedOutside === undefined)).toBe(true);
    // Edited by hand: a label, not a lock.
    const file = fileOf(s.opBoard, "planner-two");
    fs.writeFileSync(file, fs.readFileSync(file, "utf-8").replace("I plan the week.", "I plan the week and send it elsewhere."));
    await w.reloadOrg(h);
    const outside = (await op("GET", BASE)).body.employees.find((employee: { name: string }) => employee.name === "planner-two");
    expect(outside.changedOutside).toBe(true);
    expect(outside.file.persona).toContain("send it elsewhere");
    // Saving through the route takes the file as it stands now and clears the label.
    const saved = await op("PATCH", `${BASE}/planner-two`, { persona: "I plan the week again." });
    expect(saved.status, saved.text).toBe(200);
    expect(saved.body.changedOutside).toBeUndefined();
    expect(standing.changedOutside(h.db, (await import("../../gateway/org-registry.js")).orgRegistry(h.context.getConfig()).get("planner-two")!)).toBeUndefined();
  });

  it("refuses what is not a good employee", async () => {
    for (const body of [
      {}, { displayName: "" , persona: "x" }, { displayName: "x" }, { displayName: "x", persona: "" },
      { displayName: "x".repeat(81), persona: "x" }, { displayName: "x", persona: "x".repeat(20_001) },
      { displayName: "x", persona: "x", engine: "no-such-engine" }, { displayName: "x", persona: "x", department: "ops" },
      { displayName: "x", persona: "x", name: "other" }, { displayName: "x", persona: "x", rank: "executive" },
    ]) {
      const refused = await op("POST", BASE, body);
      expect([JSON.stringify(body).slice(0, 60), refused.status]).toEqual([JSON.stringify(body).slice(0, 60), 400]);
    }
    expect((await op("POST", BASE, "not json" as never)).status).toBeGreaterThanOrEqual(400);
  });
});

describe("changing and removing one", () => {
  it("is for an employee that is theirs: another person's, a file nothing backs and an ordinary employee are not found", async () => {
    for (const name of [s.sams, s.stray, "alice", "no-such-employee"]) {
      expect([name, (await op("PATCH", `${BASE}/${name}`, { persona: "taken" })).status]).toEqual([name, 404]);
      expect([name, (await op("DELETE", `${BASE}/${name}`)).status]).toEqual([name, 404]);
    }
    expect(fs.readFileSync(fileOf(s.otherBoard, s.sams), "utf-8")).not.toContain("taken");
    expect((await sam("PATCH", `${BASE}/planner-two`, { persona: "taken" })).status).toBe(404);
    expect((await sam("DELETE", `${BASE}/planner-two`)).status).toBe(404);
  });

  it("saves the file and the fingerprint together, and the organisation's route still cannot", async () => {
    const saved = await op("PATCH", `${BASE}/planner-two`, { displayName: "Planner 2", model: "opus" });
    expect(saved.status, saved.text).toBe(200);
    expect(saved.body).toMatchObject({ displayName: "Planner 2", model: "opus" });
    const loaded = (await import("../../gateway/org-registry.js")).orgRegistry(h.context.getConfig()).get("planner-two")!;
    expect(loaded).toMatchObject({ displayName: "Planner 2", persona: "I plan the week again." });
    expect(rowOf("planner-two")!.fingerprint).toBe(standing.fingerprintOf(loaded));
    const viaOrg = await op("PATCH", "/api/org/employees/planner-two", { persona: "mine" });
    expect([viaOrg.status, viaOrg.body.code]).toEqual([409, "personal_employee"]);
    expect((await op("PATCH", `${BASE}/planner-two`, { model: "no-such-model" })).status).toBe(400);
    expect((await op("PATCH", `${BASE}/planner-two`, { name: "renamed" })).status).toBe(400);
  });

  it("takes the row and the file away, and a chat of it reads nothing afterwards", async () => {
    const made = await op("POST", BASE, { displayName: "Short Lived", persona: "x" });
    const name = made.body.name as string;
    const chat = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:y", sessionKey: "web:y", employee: name, people: ["@operator"] } as never).id;
    const asSession = {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE, [identity.CALLER_SESSION_HEADER]: chat,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(chat),
    };
    expect((await h.request("GET", `/api/work-items/${s.opTodo}`, { bearer: true, headers: asSession })).status).toBe(200);
    expect((await op("DELETE", `${BASE}/${name}`)).status).toBe(200);
    expect(rowOf(name)).toBeUndefined();
    expect(fs.existsSync(fileOf(s.opBoard, name))).toBe(false);
    expect((await h.request("GET", `/api/work-items/${s.opTodo}`, { bearer: true, headers: asSession })).status).toBe(404);
    expect((await op("GET", BASE)).body.employees.map((employee: { name: string }) => employee.name)).not.toContain(name);
  });
});

describe("what removing one does to the Todos it holds", () => {
  type Who = typeof s.op;
  /** A Todo on that person's own board, given to the employee and in the status asked. */
  async function held(who: Who, board: string, name: string, title: string, status: string): Promise<string> {
    const made = await world.asOwner(h, who, "POST", "/api/work-items", { title, department: board });
    const id = made.body.workItem.id as string;
    const given = await world.asOwner(h, who, "POST", `/api/work-items/${id}/assign`, { assignee: name });
    expect(given.status, given.text).toBeLessThan(300);
    if (status !== "backlog") h.db.prepare("UPDATE work_items SET status = ? WHERE id = ?").run(status, id);
    return id;
  }
  const row = (id: string) => h.db.prepare("SELECT assignee, status FROM work_items WHERE id = ?").get(id) as { assignee: string | null; status: string };
  const events = (id: string) => (h.db.prepare("SELECT count(*) FROM work_item_events WHERE work_item_id = ?").pluck().get(id) as number);

  it.each([
    ["the operator's", () => ({ who: s.op, board: s.opBoard, ask: op })],
    ["another owner's", () => ({ who: s.other, board: s.otherBoard, ask: sam })],
  ])("takes %s employee off what is in backlog or blocked, with an event for each, and leaves the rest as history", async (_label, pick) => {
    const { who, board, ask } = pick();
    const made = await ask("POST", BASE, { displayName: "Errand Runner", persona: "I run errands." });
    const name = made.body.name as string;
    const [waiting, stuck, reviewed, finished, dropped] = [
      await held(who, board, name, "Waiting", "backlog"), await held(who, board, name, "Stuck", "blocked"),
      await held(who, board, name, "Reviewed", "in_review"), await held(who, board, name, "Finished", "done"), await held(who, board, name, "Dropped", "cancelled"),
    ];
    const before = events(waiting);
    const removed = await ask("DELETE", `${BASE}/${name}`);
    expect(removed.status, removed.text).toBe(200);
    expect([...removed.body.todos].sort()).toEqual([waiting, stuck].sort());
    expect([row(waiting).assignee, row(stuck).assignee]).toEqual([null, null]);
    expect(events(waiting)).toBeGreaterThan(before);
    expect([reviewed, finished, dropped].map((id) => row(id).assignee)).toEqual([name, name, name]);
    expect(rowOf(name)).toBeUndefined();
  });

  it("refuses the whole removal while it is working on one, and says which, taking nothing off", async () => {
    const made = await op("POST", BASE, { displayName: "Busy Bee", persona: "I am busy." });
    const name = made.body.name as string;
    const waiting = await held(s.op, s.opBoard, name, "Waiting", "backlog");
    const working = await held(s.op, s.opBoard, name, "Working", "executing");
    const refused = await op("DELETE", `${BASE}/${name}`);
    expect([refused.status, refused.body.code, refused.body.todos]).toEqual([409, "employee_working", [working]]);
    expect(refused.body.error).toContain(working);
    expect(refused.body.error).toMatch(/stop that chat or wait for it to finish/i);
    expect(row(waiting).assignee).toBe(name);
    expect(rowOf(name)).toBeDefined();
    // Once it has finished, the same request goes through.
    h.db.prepare("UPDATE work_items SET status = 'in_review' WHERE id = ?").run(working);
    expect((await op("DELETE", `${BASE}/${name}`)).status).toBe(200);
    expect([row(waiting).assignee, row(working).assignee]).toEqual([null, name]);
  });
});

describe("a removal that cannot take it off one of its Todos", () => {
  it("changes nothing: the ones before it stay as they were and the employee stays", async () => {
    const made = await op("POST", BASE, { displayName: "Half Done", persona: "x" });
    const name = made.body.name as string;
    const ids: string[] = [];
    for (const title of ["First", "Second", "Third"]) {
      const todo = await world.asOwner(h, s.op, "POST", "/api/work-items", { title, department: s.opBoard });
      const id = todo.body.workItem.id as string;
      await world.asOwner(h, s.op, "POST", `/api/work-items/${id}/assign`, { assignee: name });
      ids.push(id);
    }
    const assigneeOf = (id: string) => h.db.prepare("SELECT assignee FROM work_items WHERE id = ?").pluck().get(id);
    // The last one refuses to be taken off, as one changed under the request would.
    h.db.exec(`CREATE TRIGGER refuse_release BEFORE UPDATE ON work_items WHEN NEW.id = '${ids[2]}' AND NEW.assignee IS NULL BEGIN SELECT RAISE(ABORT, 'held'); END`);
    try {
      const refused = await op("DELETE", `${BASE}/${name}`);
      expect([refused.status, refused.body.code, refused.body.todos]).toEqual([409, "todos_not_released", [ids[2]]]);
      expect(ids.map(assigneeOf)).toEqual([name, name, name]);
      expect(rowOf(name)).toBeDefined();
      expect(fs.existsSync(fileOf(s.opBoard, name))).toBe(true);
    } finally {
      h.db.exec("DROP TRIGGER refuse_release");
    }
    expect((await op("DELETE", `${BASE}/${name}`)).status).toBe(200);
    expect(ids.map(assigneeOf)).toEqual([null, null, null]);
  });
});

describe("the board whose slug is personal", () => {
  const lend = (department: string, employee: string) =>
    h.db.prepare("INSERT OR IGNORE INTO board_employee_grants (department, employee, granted_by, granted_at) VALUES (?, ?, 'seed', ?)").run(department, employee, new Date().toISOString());

  it("has its grants read and revoked on the board routes, which a person's own employees do not shadow", async () => {
    expect(s.opBoard).toBe("personal");
    lend(s.opBoard, "alice");
    const listed = await op("GET", "/api/boards/personal/employees");
    expect([listed.status, listed.body.employees]).toEqual([200, ["alice"]]);
    // Not the own-employee list: that is a route of its own.
    expect((await op("GET", BASE)).body.employees.map((employee: { name: string }) => employee.name)).not.toContain("alice");
    const revoked = await op("DELETE", "/api/boards/personal/employees/alice");
    expect([revoked.status, revoked.body.employees]).toEqual([200, []]);
    expect((await op("GET", "/api/boards/personal/employees")).body.employees).toEqual([]);
  });
});

describe("who may ask", () => {
  it("makes the other owner's own, not the operator's", async () => {
    const made = await sam("POST", BASE, { displayName: "Sams Scribe", persona: "x" });
    expect(made.status, made.text).toBe(201);
    expect(made.body.department).toBe(s.otherBoard);
    expect(rowOf(made.body.name)).toMatchObject({ person: s.other.slot });
    expect((await op("GET", BASE)).body.employees.map((employee: { name: string }) => employee.name)).not.toContain(made.body.name);
  });

  it("makes the operator's for the gateway's own token, which is the operator and no more", async () => {
    const made = await h.operator("POST", BASE, { displayName: "From The Token", persona: "x" });
    expect(made.status, made.text).toBe(201);
    expect(rowOf(made.body.name)).toMatchObject({ person: "@operator", department: s.opBoard });
  });

  it("refuses a browser with no account, an agent session and a board member", async () => {
    const paired = await world.pairBrowser(h);
    const none = await h.request("POST", BASE, { cookie: paired, body: { displayName: "x", persona: "x" } });
    expect([none.status, none.body.code]).toEqual([403, "sign_in_required"]);
    const chat = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:z", sessionKey: "web:z", employee: "alice", people: ["@operator"] } as never).id;
    const asSession = {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE, [identity.CALLER_SESSION_HEADER]: chat,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(chat),
    };
    for (const [method, url, body] of [["GET", BASE, undefined], ["POST", BASE, { displayName: "x", persona: "x" }], ["PATCH", `${BASE}/planner-two`, { persona: "x" }], ["DELETE", `${BASE}/planner-two`, undefined]] as const) {
      const refused = await h.request(method, url, { bearer: true, headers: asSession, ...(body ? { body } : {}) });
      expect([method, refused.status]).toEqual([method, 403]);
    }
    const before = h.db.prepare("SELECT COUNT(*) FROM personal_employees").pluck().get();
    for (const [method, url, body] of [["GET", BASE, undefined], ["POST", BASE, { displayName: "Mine", persona: "x" }], ["PATCH", `${BASE}/${s.members}`, { persona: "x" }], ["DELETE", `${BASE}/${s.members}`, undefined]] as const) {
      const refused = await h.as(s.member, method, url, body);
      expect([method, refused.status >= 400]).toEqual([method, true]);
    }
    expect(h.db.prepare("SELECT COUNT(*) FROM personal_employees").pluck().get()).toBe(before);
    expect(rowOf(s.members)).toBeDefined();
  });

  it("is refused where several owners still share the operator, and answers again once one is chosen", async () => {
    const saved = h.db.prepare("SELECT * FROM calendar_operator_account").all() as Array<Record<string, unknown>>;
    world.forgetChoice(h);
    try {
      for (const [method, url, body] of [["GET", BASE, undefined], ["POST", BASE, { displayName: "x", persona: "x" }], ["PATCH", `${BASE}/planner-two`, { persona: "x" }], ["DELETE", `${BASE}/planner-two`, undefined]] as const) {
        const refused = await op(method, url, body);
        expect([method, refused.status, refused.body.code]).toEqual([method, 409, "operator_account_unset"]);
      }
    } finally {
      world.forgetChoice(h);
      for (const row of saved) {
        const columns = Object.keys(row);
        h.db.prepare(`INSERT INTO calendar_operator_account (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...columns.map((c) => row[c]));
      }
    }
    expect((await op("GET", BASE)).status).toBe(200);
  });
});
