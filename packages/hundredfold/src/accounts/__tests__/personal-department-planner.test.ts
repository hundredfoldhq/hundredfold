import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";
import type { Owner, Seeded } from "./operator-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-personal-department-planner-"));

// From source the template is not where `TEMPLATE_DIR` looks for it, which is for the built tree.
vi.mock("../../shared/paths.js", async (original) => ({
  ...(await original<typeof import("../../shared/paths.js")>()),
  TEMPLATE_DIR: fileURLToPath(new URL("../../../template", import.meta.url)),
}));
vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));

/**
 * T108 (calls C86 and C88): the scheduler as the person's own employee. Turning a calendar on makes one planner in the person's
 * personal department and names it in the calendar file, through the write that makes any employee of theirs; a calendar that was
 * on before is offered one, by a route only the person calls; where no employee of their own may be made, none is, and nothing
 * fails. Driven over the routes beside two owner accounts, a board member and the gateway's own token.
 */

let h: BoardHarness;
let world: typeof import("./operator-world.js");
let s: Seeded;
let member: Member;

beforeAll(async () => {
  world = await import("./operator-world.js");
  h = await world.startWorld();
  s = await world.seedWorld(h);
  member = await h.join("mel@example.test", "viewer", "ops", "Mel");
  (await import("../../gateway/org-personal.js")).installPersonalEmployeeGuard();
}, 120_000);
afterAll(async () => { await h?.close(); });

const op = (method: string, url: string, body?: unknown) => world.asOwner(h, s.op, method, url, body);
const sam = (method: string, url: string, body?: unknown) => world.asOwner(h, s.other, method, url, body);
const mel = (method: string, url: string, body?: unknown) => h.as(member, method, url, body);
const home = (...parts: string[]): string => path.join(process.env.HUNDREDFOLD_HOME!, ...parts);
const calendarFile = (owner: Pick<Owner, "slot"> | "@operator"): string => home("calendar", owner === "@operator" ? "operator.md" : `user-${owner.slot.slice("user:".length)}.md`);
const fileOf = (department: string, name: string): string => home("org", department, `${name}.yaml`);
const rowOf = (name: string) => h.db.prepare("SELECT employee, department, person FROM personal_employees WHERE employee = ?").get(name) as
  { employee: string; department: string; person: string } | undefined;
const template = (): string => fs.readFileSync(fileURLToPath(new URL("../../../template/calendar.md", import.meta.url)), "utf-8");
const SETTINGS = "/api/calendar/settings";

/** Everything a planner leaves: its row, its file, and what the calendar file says. */
const employeeFiles = (): string[] => fs.readdirSync(home("org"), { recursive: true }).map(String).filter((file) => file.endsWith(".yaml")).sort();
const rows = (): number => h.db.prepare("SELECT COUNT(*) FROM personal_employees").pluck().get() as number;

describe("turning a calendar on", () => {
  it("makes the planner in the person's own department and names it in the calendar file", async () => {
    const reply = await op("PATCH", SETTINGS, { enabled: true });
    expect(reply.status, reply.text).toBe(200);
    expect(reply.body.plannerMade).toEqual({ made: true, employee: "planner" });
    expect(reply.body.planner).toEqual({ employee: "planner", offer: false, unavailable: null });
    expect(rowOf("planner")).toEqual({ employee: "planner", department: s.opBoard, person: "@operator" });
    expect(fs.existsSync(fileOf(s.opBoard, "planner"))).toBe(true);
    // It is made as any employee of theirs is: it is listed on their board, and it is theirs.
    const listed = (await op("GET", "/api/personal-employees")).body.employees as Array<{ name: string; displayName: string; engine: string }>;
    expect(listed.map((employee) => employee.name)).toContain("planner");
    expect(listed.find((employee) => employee.name === "planner")).toMatchObject({ displayName: "Planner" });
    expect((await import("../../calendar/privacy/personal-employees.js")).employeeStanding(h.db, "planner")).toMatchObject({ kind: "personal", person: "@operator", activeOwner: true });
    // The file is the template, and only the line that names the employee is different.
    expect(fs.readFileSync(calendarFile("@operator"), "utf-8")).toBe(template().replace("employee: null", "employee: planner"));
  });

  it("makes no second planner while the first is there, however often it is turned off and on", async () => {
    for (let turns = 0; turns < 2; turns += 1) {
      expect((await op("PATCH", SETTINGS, { enabled: false })).status).toBe(200);
      const again = await op("PATCH", SETTINGS, { enabled: true });
      expect(again.body.plannerMade).toEqual({ made: false, reason: "named", employee: "planner" });
    }
    expect(rows()).toBe(1);
    expect(employeeFiles().filter((file) => file.endsWith("planner.yaml") || file.includes("planner-"))).toEqual([`${s.opBoard}/planner.yaml`]);
    // Turning on a calendar that is on already makes none either.
    expect((await op("PATCH", SETTINGS, { enabled: true })).body.plannerMade).toBeUndefined();
    expect(rows()).toBe(1);
  });
});

describe("turning a calendar on again", () => {
  it("keeps the choice of no agent, and makes none", async () => {
    const file = fs.readFileSync(calendarFile("@operator"), "utf-8");
    fs.writeFileSync(calendarFile("@operator"), file.replace("employee: planner", "employee: null"));
    expect((await op("PATCH", SETTINGS, { enabled: false })).status).toBe(200);
    const again = await op("PATCH", SETTINGS, { enabled: true });
    expect([again.status, again.body.plannerMade, again.body.planner.employee]).toEqual([200, undefined, null]);
    expect(rows()).toBe(1);
    fs.writeFileSync(calendarFile("@operator"), file);
  });
});

describe("another owner turning on their own calendar", () => {
  it("makes theirs, in their own department, and names it in their file", async () => {
    const reply = await sam("PATCH", SETTINGS, { enabled: true });
    expect(reply.status, reply.text).toBe(200);
    expect(reply.body.owner).toBe(s.other.slot);
    expect(reply.body.plannerMade).toMatchObject({ made: true, employee: "planner-2" });
    expect(rowOf("planner-2")).toEqual({ employee: "planner-2", department: s.otherBoard, person: s.other.slot });
    expect(fs.readFileSync(calendarFile(s.other), "utf-8")).toBe(template().replace("employee: null", "employee: planner-2"));
    // The operator's own is as it was.
    expect(fs.readFileSync(calendarFile("@operator"), "utf-8")).toContain("employee: planner\n");
    // A name a company employee holds is not taken either, though it has had no chat.
    expect(Object.keys((await import("../../gateway/org-registry.js")).orgRegistry(h.context.getConfig()))).not.toContain("planner-2");
  });
});

describe("where none may be made", () => {
  it("is a board member's own calendar: it is turned on, no agent is made, and the reply says why", async () => {
    const before = [rows(), employeeFiles()];
    const reply = await mel("PATCH", SETTINGS, { enabled: true });
    expect(reply.status, reply.text).toBe(200);
    expect(reply.body.enabled).toBe(true);
    expect(reply.body.plannerMade).toEqual({ made: false, reason: "board_member", employee: null });
    // A member never has one made for them; they choose one of their own, and say so here once their owners have their employees on.
    expect(reply.body.planner).toEqual({ employee: null, offer: false, unavailable: "board_member", member: { allowance: "never", notUsed: null, choices: [] } });
    expect([rows(), employeeFiles()]).toEqual(before);
    expect(fs.readFileSync(calendarFile({ slot: `user:${member.userId}` }), "utf-8")).toBe(template());
    // Nor is one offered, or made by asking.
    expect([(await mel("POST", "/api/calendar/planner", {})).status >= 400, rows()]).toEqual([true, before[0]]);
  });

  it("is an instance where several owner accounts still share the operator: the calendar is on, none is made, and one is offered once it is settled", async () => {
    // Taking the planner away puts the calendar file back as it was seeded, and nothing is made while the operator is not settled.
    const removed = await op("DELETE", "/api/personal-employees/planner");
    expect([removed.status, removed.body]).toEqual([200, { deleted: "planner", calendars: { cleared: ["@operator"], left: [] }, todos: [] }]);
    expect(fs.readFileSync(calendarFile("@operator"), "utf-8")).toBe(template());
    expect([rowOf("planner"), fs.existsSync(fileOf(s.opBoard, "planner"))]).toEqual([undefined, false]);
    world.forgetChoice(h);
    expect((await op("PATCH", SETTINGS, { enabled: false })).status).toBe(200);
    const owned = await op("PATCH", SETTINGS, { enabled: true });
    expect(owned.status, owned.text).toBe(200);
    expect(owned.body.enabled).toBe(true);
    expect(owned.body.plannerMade).toEqual({ made: false, reason: "operator_account_unset", employee: null });
    expect(owned.body.planner).toEqual({ employee: null, offer: false, unavailable: "operator_account_unset" });
    expect(fs.readFileSync(calendarFile("@operator"), "utf-8")).toBe(template());
    // Asking for one is answered as the route that makes an employee answers: say which account is the operator first.
    const asked = await op("POST", "/api/calendar/planner", {});
    expect([asked.status, asked.body.code]).toEqual([409, "operator_account_unset"]);
    expect(rowOf("planner")).toBeUndefined();
    // Once the operator's account is confirmed, the owner who has none is offered one.
    expect((await world.confirm(h, s.op)).status).toBe(200);
    expect((await op("GET", SETTINGS)).body.planner).toEqual({ employee: null, offer: true, unavailable: null });
  });
});

/** A session of an employee, speaking to the gateway as a tool does. */
async function asSession(id: string): Promise<Record<string, string>> {
  const identity = await import("../../mcp/identity.js");
  return {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: id,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
  };
}
const tool = async (id: string, method: string, url: string, body?: unknown) =>
  h.request(method, url, { bearer: true, headers: await asSession(id), ...(body === undefined ? {} : { body }) });

/** Every file the calendar and the organisation keep, with its bytes, and every row that names an employee of somebody's own. */
function snapshot(): Record<string, string> {
  const walk = (dir: string): string[] => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath, entry.name)) : []);
  const files = Object.fromEntries([...walk(home("calendar")), ...walk(home("org"))].sort().map((file) => [path.relative(home(), file), fs.readFileSync(file, "utf-8")]));
  return { ...files, "personal_employees rows": JSON.stringify(h.db.prepare("SELECT * FROM personal_employees ORDER BY employee").all()) };
}

describe("a calendar that was on before", () => {
  it("is changed by no upgrade: not its file, not the organisation's, and no agent is made, with past runs there", async () => {
    expect(h.db.prepare("SELECT COUNT(*) FROM calendar_runs WHERE owner = '@operator'").pluck().get()).toBeGreaterThan(0);
    const before = snapshot();
    // What an upgrade does to a home: its database is migrated again, its hourly job is looked at, and its organisation is read.
    const { migrateWorkItemsSchema } = await import("../../work-items/migrate.js");
    migrateWorkItemsSchema(h.db, "current");
    migrateWorkItemsSchema(h.db, "current");
    (await import("../../calendar/runs/job.js")).ensureCalendarJob({ turnedOn: false, home: home() });
    (await import("../../gateway/org-registry.js")).refreshOrg(h.context.getConfig());
    expect(snapshot()).toEqual(before);
    expect(fs.readFileSync(calendarFile("@operator"), "utf-8")).toBe(template());
    // Nothing but turning a calendar on, and the person's own asking, makes a planner.
    const { execFileSync } = await import("node:child_process");
    const callers = execFileSync("grep", ["-rln", "makePlanner(", path.dirname(fileURLToPath(new URL("../../calendar/planner.ts", import.meta.url))), "--include=*.ts", "--exclude-dir=__tests__"], { encoding: "utf-8" })
      .trim().split("\n").map((file) => path.basename(file)).sort();
    expect(callers).toEqual(["planner-routes.ts", "planner.ts", "turn-on.ts"]);
  });

  it("is offered a planner, and its person alone asks for it", async () => {
    expect((await op("GET", SETTINGS)).body.planner).toEqual({ employee: null, offer: true, unavailable: null });
    const before = snapshot();
    // Not an agent, whoever it acts for; not another owner; not a browser with no account.
    const alice = (await import("../../sessions/registry.js")).createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, employee: "alice", people: ["@operator"] } as never).id;
    // One that acts for the operator may change the calendar's settings, and still may not ask for the planner.
    (await import("../../calendar/privacy/requesters.js")).recordRequester(h.db, alice, { person: "@operator", source: "started", scopeBoard: null });
    const byAgent = await tool(alice, "POST", "/api/calendar/planner", { owner: "@operator" });
    expect(byAgent.status, byAgent.text).toBeGreaterThanOrEqual(400);
    const byOther = await sam("POST", "/api/calendar/planner", { owner: "@operator" });
    expect(byOther.status, byOther.text).toBeGreaterThanOrEqual(400);
    const bare = await h.request("POST", "/api/calendar/planner", { body: {} });
    expect(bare.status).toBeGreaterThanOrEqual(400);
    expect(snapshot()).toEqual(before);
    // The person asks: one is made, named, and the file's bytes are the template's but for the one line.
    const asked = await op("POST", "/api/calendar/planner", {});
    expect([asked.status, asked.body.made, asked.body.employee]).toEqual([201, true, "planner"]);
    expect(asked.body.planner).toEqual({ employee: "planner", offer: false, unavailable: null });
    expect(fs.readFileSync(calendarFile("@operator"), "utf-8")).toBe(template().replace("employee: null", "employee: planner"));
    expect(rowOf("planner")).toEqual({ employee: "planner", department: s.opBoard, person: "@operator" });
    // Once it is named there is nothing to offer, and asking again makes none.
    const again = await op("POST", "/api/calendar/planner", {});
    expect([again.status, again.body.code]).toEqual([409, "planner_not_needed"]);
    expect(rows()).toBe(2);
  });

  it("is not offered one while the calendar is off: turning it on makes it", async () => {
    expect((await sam("PATCH", SETTINGS, { enabled: false })).status).toBe(200);
    const refused = await sam("POST", "/api/calendar/planner", {});
    expect([refused.status, refused.body.code]).toEqual([409, "calendar_off"]);
    expect((await sam("PATCH", SETTINGS, { enabled: true })).status).toBe(200);
  });
});

describe("a failure to make the planner", () => {
  const withoutPlanner = async (): Promise<void> => {
    if (rowOf("planner")) expect((await op("DELETE", "/api/personal-employees/planner")).status).toBe(200);
    expect((await op("PATCH", SETTINGS, { enabled: false })).status).toBe(200);
  };
  /** Turn the calendar on while `fail` is in the way: it is on, nothing is made, and nothing is left of an attempt. */
  async function turnedOnDespite(fail: () => () => void): Promise<void> {
    await withoutPlanner();
    const before = snapshot();
    const restore = fail();
    let reply;
    try {
      reply = await op("PATCH", SETTINGS, { enabled: true });
    } finally {
      restore();
    }
    expect(reply.status, reply.text).toBe(200);
    expect(reply.body.enabled).toBe(true);
    expect(reply.body.plannerMade).toEqual({ made: false, reason: "failed", employee: null });
    expect(reply.body.planner).toEqual({ employee: null, offer: true, unavailable: null });
    // No file without its row, no row without its file, and no name in the calendar file for one that is not there.
    expect(snapshot()).toEqual(before);
    expect(rowOf("planner")).toBeUndefined();
    expect(fs.readFileSync(calendarFile("@operator"), "utf-8")).toBe(template());
  }

  it("never stops the calendar being turned on, whether its own file cannot be written", async () => {
    await turnedOnDespite(() => {
      const real = fs.writeFileSync;
      const spy = vi.spyOn(fs, "writeFileSync").mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
        if (String(file).endsWith("planner.yaml")) throw new Error("disk full");
        return (real as (...args: unknown[]) => void)(file, ...rest);
      }) as never);
      return () => spy.mockRestore();
    });
  });

  it("or its row cannot be written, which takes its file back", async () => {
    await turnedOnDespite(() => {
      h.db.exec("CREATE TRIGGER no_planner_row BEFORE INSERT ON personal_employees BEGIN SELECT RAISE(ABORT, 'no row'); END");
      return () => h.db.exec("DROP TRIGGER no_planner_row");
    });
  });

  it("or the calendar file cannot take its name, which takes both back", async () => {
    await turnedOnDespite(() => {
      const real = fs.renameSync;
      const spy = vi.spyOn(fs, "renameSync").mockImplementation(((from: fs.PathLike, to: fs.PathLike) => {
        if (String(to) === calendarFile("@operator")) throw new Error("read-only");
        return real(from, to);
      }) as never);
      return () => spy.mockRestore();
    });
  });

  it("is made again, and no name was kept, once what was in the way is gone", async () => {
    const offered = await op("POST", "/api/calendar/planner", {});
    expect([offered.status, offered.body.employee]).toEqual([201, "planner"]);
    expect(rowOf("planner")?.department).toBe(s.opBoard);
  });

  it("leaves a calendar file it cannot edit as it is, and says so", async () => {
    await withoutPlanner();
    const bytes = fs.readFileSync(calendarFile("@operator"), "utf-8");
    // A setting named by an alias cannot be changed without touching what else points at it.
    const aliased = bytes.replace("employee: null", "employee: &none null").replace("model: null", "model: *none");
    fs.writeFileSync(calendarFile("@operator"), aliased);
    const before = snapshot();
    // Nothing is made for a file that cannot take the name, not even to be taken back.
    const real = fs.writeFileSync;
    const wrote: string[] = [];
    const spy = vi.spyOn(fs, "writeFileSync").mockImplementation(((file: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
      wrote.push(String(file));
      return (real as (...args: unknown[]) => void)(file, ...rest);
    }) as never);
    let reply;
    try {
      reply = await op("PATCH", SETTINGS, { enabled: true });
    } finally {
      spy.mockRestore();
    }
    expect(reply.body.plannerMade).toEqual({ made: false, reason: "uneditable", employee: null });
    expect(wrote.filter((file) => file.includes(`${path.sep}org${path.sep}`))).toEqual([]);
    expect(snapshot()).toEqual(before);
    fs.writeFileSync(calendarFile("@operator"), bytes);
    expect((await op("POST", "/api/calendar/planner", {})).status).toBe(201);
  });
});

describe("a planner never holds the calendar it was made for", () => {
  const withoutPlanner = async (): Promise<void> => {
    if (rowOf("planner")) expect((await op("DELETE", "/api/personal-employees/planner")).status).toBe(200);
    expect((await op("PATCH", SETTINGS, { enabled: false })).status).toBe(200);
  };
  const employeeYaml = (): Record<string, unknown> => yamlLoad(fs.readFileSync(fileOf(s.opBoard, "planner"), "utf-8")) as Record<string, unknown>;
  let yamlLoad: (text: string) => unknown;
  let problemsOfFile: () => string[];
  beforeAll(async () => {
    yamlLoad = (await import("js-yaml")).default.load;
    const gates = await import("../../calendar/runs/gates.js");
    problemsOfFile = () => gates.checkConfig(h.context.getConfig(), "@operator").problems;
  });

  /** Turn the calendar on under an operator's list, and give back what the planner came to run on. */
  async function turnedOnUnder(
    allowed: { engines?: string[]; models?: string[] }, defaultModel?: string,
  ): Promise<{ reply: Awaited<ReturnType<typeof op>>; yaml: Record<string, unknown> | undefined }> {
    await withoutPlanner();
    const config = h.context.getConfig();
    const original = config.calendar!.runs;
    // The harness hands out its configuration afresh, so the instance's default model is put in what it hands out.
    const handOut = h.context.getConfig;
    if (defaultModel) h.context.getConfig = () => { const given = handOut(); return { ...given, engines: { ...given.engines, [given.engines.default]: { model: defaultModel } } } as typeof given; };
    try {
      config.calendar!.runs = { allowed };
      const reply = await op("PATCH", SETTINGS, { enabled: true });
      expect(reply.status, reply.text).toBe(200);
      // Whatever it made, the calendar it was made for is not held back by it.
      const yaml = rowOf("planner") ? employeeYaml() : undefined;
      if (reply.body.plannerMade.made) expect(problemsOfFile()).toEqual([]);
      return { reply, yaml };
    } finally {
      config.calendar!.runs = original;
      h.context.getConfig = handOut;
    }
  }

  it("is made on an engine and model the operator allows: a list that leaves out the default model gets one it names", async () => {
    const config = h.context.getConfig();
    const { getModelRegistry } = await import("../../shared/models.js");
    const ids = getModelRegistry(config)[config.engines.default]?.models.map((model) => model.id) ?? [];
    expect(ids.length, "the default engine has two models to choose between").toBeGreaterThan(1);
    const [own, other] = ids as [string, string];
    // The instance's default model is `own`; the operator's list names `other` and leaves it out.
    const { reply, yaml } = await turnedOnUnder({ engines: [config.engines.default], models: [other] }, own);
    expect(reply.body.plannerMade).toEqual({ made: true, employee: "planner" });
    expect(yaml).toMatchObject({ engine: config.engines.default, model: other });
  });

  it("is made on an engine the list names when it leaves out the default one, with the model the list gives for it", async () => {
    const config = h.context.getConfig();
    expect(config.engines.default).not.toBe("opencode");
    const { reply, yaml } = await turnedOnUnder({ engines: ["opencode"], models: ["some/model"] });
    expect(reply.body.plannerMade).toEqual({ made: true, employee: "planner" });
    expect(yaml).toMatchObject({ engine: "opencode", model: "some/model" });
  });

  it("is made on an allowed engine with no model of its own where the list names neither the default engine nor a model that engine runs", async () => {
    const { reply, yaml } = await turnedOnUnder({ engines: ["opencode"], models: ["a-model-opencode-does-not-run"] });
    expect(reply.body.plannerMade).toEqual({ made: true, employee: "planner" });
    expect(yaml).toMatchObject({ engine: "opencode" });
    expect(yaml).not.toHaveProperty("model");
  });

  it("is not made where no engine a run can be confined on is allowed, and the calendar is on without one", async () => {
    const { reply } = await turnedOnUnder({ engines: ["codex"], models: [] });
    expect(reply.body.plannerMade).toEqual({ made: false, reason: "no_engine", employee: null });
    expect([rowOf("planner"), reply.body.enabled]).toEqual([undefined, true]);
  });

  it("is taken back, with a reason of its own, when naming it would give the calendar a problem it did not have", async () => {
    await withoutPlanner();
    // The file chose a model by hand: it runs on the default engine, and not on the one the list leaves to a planner.
    const bytes = fs.readFileSync(calendarFile("@operator"), "utf-8");
    const chosen = bytes.replace("model: null", "model: opus");
    expect(chosen).not.toBe(bytes);
    fs.writeFileSync(calendarFile("@operator"), chosen);
    const config = h.context.getConfig();
    const original = config.calendar!.runs;
    const before = snapshot();
    try {
      config.calendar!.runs = { allowed: { engines: ["opencode"], models: ["opus"] } };
      expect(problemsOfFile()).toEqual([]);
      const reply = await op("PATCH", SETTINGS, { enabled: true });
      expect(reply.status, reply.text).toBe(200);
      expect(reply.body.plannerMade).toEqual({
        made: false, reason: "would_hold_runs", employee: null, problems: [expect.stringMatching(/model opus is not one opencode runs/)],
      });
      expect(reply.body.enabled).toBe(true);
      // Nothing of the attempt is kept: not the employee, its file, nor a name in the calendar file, which is as it was.
      expect(rowOf("planner")).toBeUndefined();
      expect(snapshot()).toEqual({ ...before, "personal_employees rows": before["personal_employees rows"] });
      expect(fs.readFileSync(calendarFile("@operator"), "utf-8")).toBe(chosen);
      expect(problemsOfFile()).toEqual([]);
      // Asked for again, it is the same answer, with the problems, and the same nothing.
      const asked = await op("POST", "/api/calendar/planner", {});
      expect([asked.status, asked.body.code, asked.body.problems]).toEqual([409, "planner_would_hold_runs", [expect.stringMatching(/opencode/)]]);
    } finally {
      config.calendar!.runs = original;
      fs.writeFileSync(calendarFile("@operator"), bytes);
    }
    // Under the instance's own list it is made as before, which is the end of this describe: the planner is there for what follows.
    expect((await op("POST", "/api/calendar/planner", {})).status).toBe(201);
    expect(problemsOfFile()).toEqual([]);
  });
});

const CONFIG = "/api/calendar/config";

/** Save the whole calendar file as its person, over the version they read. */
async function save(who: typeof op, text: string) {
  const read = await who("GET", CONFIG);
  return who("PUT", CONFIG, { text, expectedVersion: read.body.version });
}
const seeded = (employee: string, extra = ""): string => template().replace("employee: null", `employee: ${employee}`).replace("engine: null", `engine: ${extra || "null"}`);
const issuesOf = (reply: { body: { issues?: Array<{ key: string; message: string }> } }): string[] => (reply.body.issues ?? []).map((issue) => `${issue.key}: ${issue.message}`);

describe("what a calendar file may name", () => {
  it("is one of its own person's agents without a place in the operator's list, and no other person's, listed or not", async () => {
    const config = h.context.getConfig();
    const original = config.calendar!.runs;
    try {
      config.calendar!.runs = { allowed: { employees: ["alice", "planner-2", "found-in-the-folder"] } };
      // The operator's own, which is on no list, is accepted.
      const own = await save(op, seeded("planner"));
      expect([own.status, issuesOf(own)]).toEqual([200, []]);
      // Another person's is refused for the person it is not: whether or not the operator listed it.
      const others = await save(op, seeded("planner-2"));
      expect([others.status, others.body.code]).toEqual([422, "calendar_config_invalid"]);
      expect(issuesOf(others)).toEqual([expect.stringMatching(/^employee: agent planner-2 is not one of this calendar's person's own agents/)]);
      // So is a file in a personal department that no row backs, listed or not.
      const { writeEmployee, reloadOrg } = await import("./personal-world.js");
      writeEmployee(s.opBoard, "found-in-the-folder");
      await reloadOrg(h);
      expect(issuesOf(await save(op, seeded("found-in-the-folder")))).toEqual([expect.stringMatching(/not one of this calendar's person's own agents/)]);
      // An ordinary employee still needs the list, and is let by it.
      expect((await save(op, seeded("alice"))).status).toBe(200);
      config.calendar!.runs = { allowed: { employees: [] } };
      expect(issuesOf(await save(op, seeded("alice")))).toEqual([expect.stringMatching(/not one the operator allows/)]);
      // The other owner's own is theirs, and not the operator's.
      expect((await save(sam, seeded("planner-2"))).status).toBe(200);
      expect(issuesOf(await save(sam, seeded("planner")))).toEqual([expect.stringMatching(/not one of this calendar's person's own agents/)]);
      expect(rowOf("found-in-the-folder")).toBeUndefined();
    } finally {
      config.calendar!.runs = original;
      fs.rmSync(fileOf(s.opBoard, "found-in-the-folder"), { force: true });
      await (await import("./personal-world.js")).reloadOrg(h);
    }
  });

  it("is refused for the same reasons when the setting form changes it, and by an agent acting for the person", async () => {
    const patch = (who: typeof op, employee: string) => who("PATCH", CONFIG, { set: { employee }, expectedVersion: "" });
    void patch;
    const read = await op("GET", CONFIG);
    const set = await op("PATCH", CONFIG, { set: { employee: "planner-2" }, expectedVersion: read.body.version });
    expect([set.status, set.body.code]).toEqual([422, "calendar_config_invalid"]);
    expect(fs.readFileSync(calendarFile("@operator"), "utf-8")).toBe(seeded("alice"));
  });

  it("still has its engine and model on the operator's list: the person's own agent is theirs, the machine is not", async () => {
    const made = await op("POST", "/api/personal-employees", { displayName: "Scribe", persona: "I write the notes.", engine: "opencode", model: "some-model" });
    expect(made.status, made.text).toBe(201);
    const refused = await save(op, seeded("scribe"));
    expect([refused.status, issuesOf(refused)]).toEqual([422, [
      expect.stringMatching(/agent scribe runs on opencode, which the operator does not allow \(calendar\.runs\.allowed\.engines\)/),
      expect.stringMatching(/the model some-model, which the operator does not allow/),
    ]]);
    const config = h.context.getConfig();
    const original = config.calendar!.runs;
    try {
      config.calendar!.runs = { allowed: { engines: ["claude", "opencode"], models: ["some-model"] } };
      expect((await save(op, seeded("scribe"))).status).toBe(200);
    } finally {
      config.calendar!.runs = original;
    }
    // Taking it away names none in the file, and the planner is named again by hand.
    const removed = await op("DELETE", "/api/personal-employees/scribe");
    expect(removed.body.calendars).toEqual({ cleared: ["@operator"], left: [] });
    expect((await save(op, seeded("planner"))).status).toBe(200);
  });
});

/** Something for a run to plan, on the operator's calendar. */
async function plannableTodo(title: string): Promise<string> {
  const made = await op("POST", "/api/work-items", { title, department: "ops" });
  expect(made.status, made.text).toBe(201);
  const id = made.body.workItem.id as string;
  const read = await op("GET", `/api/work-items/${id}/schedule`);
  const set = await op("PATCH", `/api/work-items/${id}/schedule`, { expectedVersion: read.body.version, autoSchedule: true, estimateMin: 60 });
  expect(set.status, set.text).toBe(200);
  return id;
}
const runsOf = (owner: string) => h.db.prepare("SELECT id, status, skip_reason AS skip, session_id AS sessionId, employee FROM calendar_runs WHERE owner = ? ORDER BY started_at, rowid").all(owner) as
  Array<{ id: string; status: string; skip: string | null; sessionId: string | null; employee: string | null }>;

describe("a run by the planner", () => {
  it("is started by the gateway for its person, as the planner, with the tools of a run and no more", async () => {
    // The run the world was seeded with is over.
    h.db.prepare("UPDATE calendar_runs SET status = 'applied', ended_at = ? WHERE id = 'run_op'").run(new Date().toISOString());
    await plannableTodo("Draft the quarterly note");
    const before = runsOf("@operator").length;
    const fired = await op("POST", "/api/calendar/runs", {});
    expect([fired.status, typeof fired.body.runId], fired.text).toEqual([202, "string"]);
    const run = runsOf("@operator").at(-1)!;
    expect(runsOf("@operator")).toHaveLength(before + 1);
    expect([run.id, run.status, run.employee]).toEqual([fired.body.runId, "running", "planner"]);
    const session = (await import("../../sessions/registry.js")).getSession(run.sessionId!)!;
    expect(session.employee).toBe("planner");
    const { isCalendarRunSession, confineRunEmployee } = await import("../../calendar/runs/confine.js");
    expect(isCalendarRunSession(session)).toBe(true);
    // Whoever it is, a turn of it is clamped to the run's tools: no Hundredfold tools, no MCP, no CLI beyond the walk's.
    const roster = (await import("../../gateway/org-registry.js")).orgRegistry(h.context.getConfig()).get("planner")!;
    expect(confineRunEmployee(session, roster)).toMatchObject({ name: "planner", mcp: false, hundredfoldMcp: false, toolset: "calendar-run" });
    // It is one of its person's own employees' sessions, with its own board's mark, and acts for the calendar's person.
    expect(h.db.prepare("SELECT employee, department, person FROM personal_employee_sessions WHERE session_id = ?").get(run.sessionId)).toEqual({ employee: "planner", department: s.opBoard, person: "@operator" });
    expect(h.db.prepare("SELECT person, source FROM session_requesters WHERE session_id = ?").get(run.sessionId)).toEqual({ person: "@operator", source: "calendar_run" });
    expect(h.db.prepare("SELECT person FROM session_people WHERE session_id = ?").pluck().all(run.sessionId)).toEqual(["nobody"]);
  });
});

describe("who reads the planner's run, and who answers for it", () => {
  let runSession: string;
  let chatOf: (employee: string) => Promise<string>;

  beforeAll(async () => {
    runSession = runsOf("@operator").at(-1)!.sessionId!;
    chatOf = async (employee) => {
      const started = await op("POST", "/api/sessions", { prompt: "why did my block move?", employee });
      expect(started.status, started.text).toBeLessThan(300);
      return started.body.id as string;
    };
  });

  it("is read by its person alone: not by the planner's own chat, another of their agents, an outside agent or the other owner", async () => {
    const { createSession } = await import("../../sessions/registry.js");
    const made = await op("POST", "/api/personal-employees", { displayName: "Scribe", persona: "I write the notes." });
    expect(made.status, made.text).toBe(201);
    const plannerChat = await chatOf("planner");
    const scribeChat = await chatOf(made.body.name);
    const alice = createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, employee: "alice", people: ["@operator"] } as never).id;
    // Its own chat is read by the person, and by the department's other employees, as every chat of theirs is; a run's is not.
    expect((await op("GET", `/api/sessions/${plannerChat}`)).status).toBe(200);
    expect((await op("GET", `/api/sessions/${runSession}`)).status).toBe(200);
    for (const [who, id] of [["the planner's own chat", plannerChat], ["another of their agents", scribeChat], ["an outside agent", alice]] as const) {
      const closed = await tool(id, "GET", `/api/sessions/${runSession}`);
      const unknown = await tool(id, "GET", "/api/sessions/11111111-1111-4111-8111-111111111111");
      expect([who, closed.status, closed.body]).toEqual([who, unknown.status, unknown.body]);
      const listed = await tool(id, "GET", "/api/sessions?limit=0");
      expect([who, JSON.stringify(listed.body).includes(runSession)]).toEqual([who, false]);
      for (const suffix of ["/messages", "/message", "/stop"]) {
        const reply = await tool(id, suffix === "/messages" ? "GET" : "POST", `/api/sessions/${runSession}${suffix}`, suffix === "/messages" ? undefined : { message: "hi" });
        expect.soft([who, suffix, reply.status, JSON.stringify(reply.body)]).toEqual([who, suffix, 404, JSON.stringify({ error: "Not found" })]);
      }
    }
    expect((await sam("GET", `/api/sessions/${runSession}`)).status).toBe(404);
    expect(JSON.stringify((await op("GET", "/api/sessions?limit=0")).body)).toContain(runSession);
    expect((await op("DELETE", `/api/personal-employees/${made.body.name}`)).status).toBe(200);
  });

  it("is answered for from its record: the planner's chat reads the runs of its person's calendar, and their reasons", async () => {
    const plannerChat = await chatOf("planner");
    const record = await tool(plannerChat, "GET", "/api/calendar/runs?owner=%40operator");
    expect(record.status, record.text).toBe(200);
    expect((record.body.runs as Array<{ sessionId: string }>).map((run) => run.sessionId)).toContain(runSession);
    // It is not a way to the other owner's calendar.
    const theirs = await tool(plannerChat, "GET", `/api/calendar/runs?owner=${encodeURIComponent(s.other.slot)}`);
    expect(theirs.status, theirs.text).toBeGreaterThanOrEqual(400);
  });
});

describe("what starts a run as an agent", () => {
  const finish = (): void => {
    h.db.prepare("UPDATE calendar_runs SET status = 'applied', ended_at = ? WHERE status = 'running'").run(new Date().toISOString());
  };
  const sessions = (): number => h.db.prepare("SELECT COUNT(*) FROM sessions").pluck().get() as number;

  it("is the gateway, for the calendar's own person, and only their own agents: judged as it starts, and `nobody` still starts none", async () => {
    const { reachRefusalFor } = await import("../../calendar/privacy/dispatch-refusal.js");
    const { NOBODY } = await import("../../calendar/privacy/personal-employees.js");
    const { ownerSlots } = await import("../../calendar/google/boards.js");
    const slots = (owner: string) => ({ kind: "run", slots: ownerSlots(h.db, owner) }) as const;
    expect(reachRefusalFor(h.db, "planner", slots("@operator"))).toBeUndefined();
    expect(reachRefusalFor(h.db, "planner-2", slots(s.other.slot))).toBeUndefined();
    // Not another person's employee, whoever's calendar the run is on; not nobody, and not anybody's but the person's.
    expect(reachRefusalFor(h.db, "planner-2", slots("@operator"))?.code).toBe("personal_employee");
    expect(reachRefusalFor(h.db, "planner", slots(s.other.slot))?.code).toBe("personal_employee");
    expect(reachRefusalFor(h.db, "planner", NOBODY)?.code).toBe("personal_employee");
    expect(reachRefusalFor(h.db, "planner", { kind: "run", slots: [] })?.code).toBe("personal_employee");
    // A file in the department that no row backs is started by no run.
    const personal = await import("./personal-world.js");
    personal.writeEmployee(s.opBoard, "found-in-the-folder");
    await personal.reloadOrg(h);
    expect(reachRefusalFor(h.db, "found-in-the-folder", slots("@operator"))?.message).toMatch(/started by nothing/);
    fs.rmSync(fileOf(s.opBoard, "found-in-the-folder"), { force: true });
    await personal.reloadOrg(h);
    h.db.prepare("UPDATE users SET instance_role = 'member' WHERE id = ?").run(s.other.id);
    try {
      // A person who is no longer an active owner has a board member's employees now: only a run on their own calendar reaches them, and no other person's run does.
      expect(reachRefusalFor(h.db, "planner-2", slots(s.other.slot))).toBeUndefined();
      expect(reachRefusalFor(h.db, "planner-2", slots("@operator"))?.message).toMatch(/one of a board member's own agents/);
    } finally {
      h.db.prepare("UPDATE users SET instance_role = 'owner' WHERE id = ?").run(s.other.id);
    }
    // And through the spawn itself, which asks the same.
    const { spawnSession } = await import("../../gateway/spawn-session.js");
    const refused = await spawnSession(h.context, { prompt: "plan", employee: "planner-2", starter: slots("@operator") });
    expect(refused).toMatchObject({ ok: false, status: 403 });
    const unsaid = await spawnSession(h.context, { prompt: "plan", employee: "planner" });
    expect(unsaid).toMatchObject({ ok: false, status: 403 });
  });

  it("starts the agent of a person who is no longer an owner, held to the run's tools, while their owners have their agents on", async () => {
    const { checkConfigText, resolveRunner } = await import("../../calendar/runs/gates.js");
    const { spawnInput } = await import("../../calendar/runs/session.js");
    const { spawnSession } = await import("../../gateway/spawn-session.js");
    const { getHold } = await import("../../sessions/held/held-sessions.js");
    const { allowMember } = await import("../../sessions/held/member-allowance.js");
    const config = h.context.getConfig();
    const owner = s.other.slot;
    h.db.prepare("UPDATE users SET instance_role = 'member' WHERE id = ?").run(s.other.id);
    try {
      allowMember(h.db, owner, { limitUsd: 50, engines: ["claude"], models: ["sonnet"], account: null }, "@operator");
      const check = checkConfigText(config, seeded("planner-2"), owner);
      expect(check.problems).toEqual([]);
      expect(check.settings.employee).toBe("planner-2");
      const runner = resolveRunner(config, check.settings);
      const input = spawnInput({ runId: "run-of-a-member-employee", owner, trigger: "manual", rules: "" }, runner, () => undefined);
      const started = await spawnSession(h.context, input);
      expect(started.ok, JSON.stringify(started)).toBe(true);
      if (!started.ok) return;
      expect(started.session.employee).toBe("planner-2");
      expect(getHold(started.session.id)).toMatchObject({ person: owner, toolset: "calendar-run" });
      // Nobody else's run starts it, and a start that says nothing of who asked does not either.
      const elsewhere = await spawnSession(h.context, { ...input, starter: { kind: "run", slots: ["@operator"] } });
      expect(elsewhere).toMatchObject({ ok: false, status: 403 });
    } finally {
      h.db.prepare("DELETE FROM member_employee_allowance WHERE person = ?").run(owner);
      h.db.prepare("UPDATE users SET instance_role = 'owner' WHERE id = ?").run(s.other.id);
    }
  });

  it("starts no agent of a person who is no longer an owner: their own calendar's run goes ahead as a run with none, held, on the instance's own engine and model", async () => {
    const { checkConfigText, resolveRunner } = await import("../../calendar/runs/gates.js");
    const { spawnInput } = await import("../../calendar/runs/session.js");
    const { spawnSession } = await import("../../gateway/spawn-session.js");
    const { getHold } = await import("../../sessions/held/held-sessions.js");
    const { reachRefusalFor } = await import("../../calendar/privacy/dispatch-refusal.js");
    const { runStarter } = await import("../../calendar/runs/session.js");
    const config = h.context.getConfig();
    const owner = s.other.slot;
    h.db.prepare("UPDATE users SET instance_role = 'member' WHERE id = ?").run(s.other.id);
    try {
      // Only a run on their own calendar reaches their employee, and not an owner's.
      expect(reachRefusalFor(h.db, "planner-2", runStarter(owner))).toBeUndefined();
      expect(reachRefusalFor(h.db, "planner-2", runStarter("@operator"))?.code).toBe("personal_employee");
      // A file that still names it is no config problem for a person whose employees are not on (C96): the name is ignored, with a warning, the file is left as it is, and the run goes ahead without an employee.
      const named = checkConfigText(config, seeded("planner-2"), owner);
      expect(named.problems).toEqual([]);
      expect(named.warnings).toEqual([expect.stringMatching(/agent planner-2 is not used.*without one/)]);
      expect(named.settings.employee).toBeNull();
      // A file that names none: the run starts as the scheduler, which is how a member's run starts today.
      const check = checkConfigText(config, template(), owner);
      expect(check.problems).toEqual([]);
      const runner = resolveRunner(config, check.settings);
      expect(runner.employee).toBeUndefined();
      const input = spawnInput({ runId: "run-of-a-member", owner, trigger: "manual", rules: "" }, runner, () => undefined);
      expect(input.employee).toBeNull();
      const started = await spawnSession(h.context, input);
      expect(started.ok, JSON.stringify(started)).toBe(true);
      if (!started.ok) return;
      const planner = (await import("../../gateway/org-registry.js")).orgRegistry(config).get("planner-2");
      // Nothing of the employee is in it: not its name, engine, model or persona; it is held for its person's own two tools.
      expect(started.session.employee ?? null).toBeNull();
      expect(started.session.engine).toBe(runner.engine);
      if (planner?.model) expect(started.session.model).not.toBe(planner.model);
      expect(JSON.stringify((await import("../../sessions/registry.js")).getMessages(started.session.id))).not.toContain(planner?.persona ?? "an agent persona that is not there");
      expect(getHold(started.session.id)).toMatchObject({ person: expect.any(String) });
    } finally {
      h.db.prepare("UPDATE users SET instance_role = 'owner' WHERE id = ?").run(s.other.id);
    }
  });

  it("is refused for a file that names another person's agent, saved by hand past the form: the run is held, and none starts as anybody", async () => {
    finish();
    const before = [sessions(), runsOf("@operator").length];
    fs.writeFileSync(calendarFile("@operator"), seeded("planner-2"));
    const fired = await op("POST", "/api/calendar/runs", {});
    expect([fired.status, fired.body]).toEqual([200, { skipped: "config_problem" }]);
    expect([sessions(), runsOf("@operator").length]).toEqual([before[0], before[1]! + 1]);
    expect(runsOf("@operator").at(-1)).toMatchObject({ status: "skipped", skip: "config_problem", sessionId: null });
    fs.writeFileSync(calendarFile("@operator"), seeded("planner"));
  });

  it("is refused for a planner that has gone another way, a file deleted by hand: the config problem it is today, no run as somebody else", async () => {
    finish();
    fs.renameSync(fileOf(s.opBoard, "planner"), `${fileOf(s.opBoard, "planner")}.away`);
    await (await import("./personal-world.js")).reloadOrg(h);
    const before = sessions();
    const read = await op("GET", CONFIG);
    expect(read.body.problems).toEqual([expect.stringMatching(/agent planner is not one of this calendar's person's own agents/)]);
    const fired = await op("POST", "/api/calendar/runs", {});
    expect([fired.status, fired.body]).toEqual([200, { skipped: "config_problem" }]);
    expect(sessions()).toBe(before);
    // Put back, it is theirs again and runs: nothing was lost with it.
    fs.renameSync(`${fileOf(s.opBoard, "planner")}.away`, fileOf(s.opBoard, "planner"));
    await (await import("./personal-world.js")).reloadOrg(h);
    expect((await op("GET", CONFIG)).body.problems).toEqual([]);
  });

  it("is a planner made again under a fresh name once the first is removed, which brings none of its chats", async () => {
    finish();
    const removed = await op("DELETE", "/api/personal-employees/planner");
    expect(removed.body.calendars).toEqual({ cleared: ["@operator"], left: [] });
    expect(fs.readFileSync(calendarFile("@operator"), "utf-8")).toBe(template());
    // The old chats stay, with their own marks, and belong to no employee of theirs now.
    const old = runsOf("@operator").flatMap((run) => (run.employee === "planner" && run.sessionId ? [run.sessionId] : []));
    expect(old.length).toBeGreaterThan(0);
    expect((await op("GET", `/api/sessions/${old[0]}`)).status).toBe(200);
    expect((await op("PATCH", SETTINGS, { enabled: false })).status).toBe(200);
    const again = await op("PATCH", SETTINGS, { enabled: true });
    expect(again.body.plannerMade).toEqual({ made: true, employee: "planner-3" });
    expect(rowOf("planner")).toBeUndefined();
    expect(fs.readFileSync(calendarFile("@operator"), "utf-8")).toBe(template().replace("employee: null", "employee: planner-3"));
  });
});

describe("what a month costs a person", () => {
  const MONTH = new Date();
  const thisMonth = (day: number): number => Date.UTC(MONTH.getUTCFullYear(), MONTH.getUTCMonth(), day, 12);
  const lastMonth = (): number => Date.UTC(MONTH.getUTCFullYear(), MONTH.getUTCMonth() - 1, 20, 12);
  let n = 0;
  /** A turn of a session that cost something, as the turn ledger records it. */
  const turn = (sessionId: string, cost: number, at: number, employee: string | null = null): void => {
    h.db.prepare("INSERT INTO turn_usage (turn_id, session_id, engine, model, employee, source, at_ms, turns, cost) VALUES (?, ?, 'claude', 'sonnet', ?, 'web', ?, 1, ?)")
      .run(`t${n += 1}`, sessionId, employee, at, cost);
  };
  const chat = (employee: string, person: string, department: string): string => {
    const id = crypto.randomUUID();
    h.db.prepare("INSERT INTO sessions (id, engine, source, source_ref, session_key, employee, created_at, last_activity, status) VALUES (?, 'claude', 'web', ?, ?, ?, ?, ?, 'idle')")
      .run(id, `web:${id}`, `web:${id}`, employee, new Date().toISOString(), new Date().toISOString());
    h.db.prepare("INSERT INTO personal_employee_sessions (session_id, employee, department, person, created_at) VALUES (?, ?, ?, ?, ?)").run(id, employee, department, person, new Date().toISOString());
    return id;
  };
  const since = (): string => new Date(Date.UTC(MONTH.getUTCFullYear(), MONTH.getUTCMonth(), 1)).toISOString();
  const spendOf = async (who: typeof op) => ((await who("GET", CONFIG)).body.spend as Array<Record<string, unknown>>);

  it("is their runs and their own agents' chats, with a run counted once", async () => {
    const { spendOfPerson } = await import("../../calendar/runs/spend.js");
    const plannerName = h.db.prepare("SELECT employee FROM personal_employees WHERE person = '@operator' AND employee LIKE 'planner%'").pluck().get() as string;
    const before = spendOfPerson(h.db, "@operator", since());
    // A run that cost 0.40, which is also a session of the planner, and has turns in the ledger: it is in the runs' figure alone.
    const runSession = h.db.prepare("SELECT session_id FROM calendar_runs WHERE owner = '@operator' AND session_id IS NOT NULL AND employee = 'planner'").pluck().get() as string;
    h.db.prepare("UPDATE calendar_runs SET cost_usd = 0.4, started_at = ? WHERE session_id = ?").run(new Date(thisMonth(2)).toISOString(), runSession);
    turn(runSession, 0.4, thisMonth(2), "planner");
    // A chat with the planner, begun last month, with a turn this month and one last month: this month's turn is this month's.
    const old = chat(plannerName, "@operator", s.opBoard);
    turn(old, 5, lastMonth(), plannerName);
    turn(old, 0.3, thisMonth(3), plannerName);
    // A chat with an employee that has been taken away still counts: they spent it.
    const gone = chat("scribe-removed", "@operator", s.opBoard);
    turn(gone, 0.1, thisMonth(4), "scribe-removed");
    // Somebody else's, and an outside employee's, are not theirs.
    turn(chat("planner-2", s.other.slot, s.otherBoard), 7, thisMonth(2), "planner-2");
    turn((await import("../../sessions/registry.js")).createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, employee: "alice" } as never).id, 9, thisMonth(2), "alice");
    const after = spendOfPerson(h.db, "@operator", since());
    expect(after.runs).toBe(before.runs);
    expect(Number((after.runsCostUsd - before.runsCostUsd).toFixed(6))).toBe(0.4);
    expect(Number((after.chatsCostUsd - before.chatsCostUsd).toFixed(6))).toBe(0.4);
    expect(after.chats - before.chats).toBe(2);
    expect(Number((after.costUsd - before.costUsd).toFixed(6))).toBe(0.8);
    expect(after.costUsd).toBeCloseTo(after.runsCostUsd + after.chatsCostUsd, 9);
  });

  it("is shown to the operator for everyone, to another owner for everyone but the operator, and to a member for themselves alone", async () => {
    const mine = (await spendOf(op)).find((row) => row.owner === "@operator")!;
    expect(mine).toMatchObject({ name: "You", chats: 2 });
    expect(mine.costUsd).toBeCloseTo((mine.runsCostUsd as number) + (mine.chatsCostUsd as number), 9);
    expect((await spendOf(op)).map((row) => row.owner)).toContain(s.other.slot);
    // The other owner is not told what the operator's employees cost.
    expect((await spendOf(sam)).map((row) => row.owner)).not.toContain("@operator");
    expect(JSON.stringify((await sam("GET", CONFIG)).body.spend)).not.toContain("0.4");
    const member = await spendOf(mel);
    expect(member.map((row) => row.owner)).toEqual([`user:${(await mel("GET", CONFIG)).body.owner.slice("user:".length)}`]);
  });

  it("is counted for the operator under both slots: a run made on the chosen account's own-name calendar is the operator's", async () => {
    const { spendOfPerson, spendOfEveryone } = await import("../../calendar/runs/spend.js");
    const before = spendOfPerson(h.db, "@operator", since());
    h.db.prepare("INSERT INTO calendar_runs (id, owner, \"trigger\", status, fingerprint, started_at, cost_usd) VALUES ('run_own_name', ?, 'manual', 'applied', 'f', ?, 0.6)")
      .run(s.op.slot, new Date(thisMonth(2)).toISOString());
    try {
      const after = spendOfPerson(h.db, "@operator", since());
      expect([after.runs - before.runs, Number((after.runsCostUsd - before.runsCostUsd).toFixed(6))]).toEqual([1, 0.6]);
      // It has no row of its own: the account is the operator, and counted once.
      expect(spendOfEveryone(h.db, since()).filter((row) => row.owner === s.op.slot)).toEqual([]);
    } finally {
      h.db.prepare("DELETE FROM calendar_runs WHERE id = 'run_own_name'").run();
    }
  });

  it("is not what the monthly limit stops: it stops runs on what runs cost, and chats do not count towards it", async () => {
    const { costSince } = await import("../../calendar/runs/store.js");
    const { overCap } = await import("../../calendar/runs/gates.js");
    const config = h.context.getConfig();
    const original = config.calendar!.runs;
    const runs = costSince(h.db, "@operator", since());
    try {
      // The chats alone cost more than this, and the runs do not: the limit is not reached.
      config.calendar!.runs = { monthlyUsdPerUser: runs + 1 };
      const runner = { employee: undefined, engine: "claude", model: undefined, effort: undefined };
      const cap = (): string | null => overCap({ db: h.db, config, owner: "@operator", runner, now: thisMonth(5), timeZone: "UTC" });
      expect(cap()).toBeNull();
      config.calendar!.runs = { monthlyUsdPerUser: runs };
      expect(cap()).toBe("monthly_cost_cap");
    } finally {
      config.calendar!.runs = original;
    }
  });
});

/** The `calendar` tool as one session calls it, its calls answered by the gateway's real routes. */
async function toolOf(sessionId: string) {
  const identity = await import("../../mcp/identity.js");
  const mcp = await import("../../mcp/server.js");
  const belt = mcp.buildTools({ calendarEnabled: true });
  const fetchFn = (async (url: string, init: RequestInit) => {
    const { pathname, search } = new URL(url);
    const reply = await h.request(init.method ?? "GET", pathname + search, {
      bearer: true, headers: await asSession(sessionId), ...(init.body === undefined ? {} : { body: JSON.parse(String(init.body)) }),
    });
    return { status: reply.status, text: async () => reply.text, headers: { get: () => null } };
  }) as unknown as typeof fetch;
  const ctx = { gatewayUrl: "http://gateway.test", token: "t", fetchFn, callerSessionId: sessionId, sessionCapability: identity.ensureSessionCapability(sessionId) };
  return async (args: Record<string, unknown>): Promise<string> => {
    const reply = await mcp.handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "calendar", arguments: args } }, belt, ctx);
    return (reply!.result as { content: Array<{ text: string }> }).content[0]!.text;
  };
}


describe("why a block moved, asked of the calendar tool", () => {
  const WORDS = { moved: "Moved after the Tuesday call, which left no room before it", removed: "Dropped: the draft was finished by hand", kept: "the review stays on Friday, which suits the reviewer" };
  let plannerChat: string;
  let plannerName: string;
  let employeeChat: string;
  const todos: Record<"moved" | "removed" | "kept" | "open", string> = { moved: "", removed: "", kept: "", open: "" };
  const runs: Record<"alone" | "shared", { id: string; session: string }> = { alone: { id: "run_alone", session: "" }, shared: { id: "run_shared", session: "" } };

  const todoOn = async (department: string, title: string): Promise<string> => {
    const made = await op("POST", "/api/work-items", { title, department });
    expect(made.status, made.text).toBe(201);
    return made.body.workItem.id as string;
  };
  const span = (from: string, to: string) => ({ start: `2027-01-04T${from}:00.000Z`, end: `2027-01-04T${to}:00.000Z` });

  /** A run as it was recorded: its session carried the boards named, it moved one block, removed one, and was refused a third. */
  function recordRun(id: string, boards: string[], on: { moved: string; removed: string; kept: string }): void {
    const { createSession } = require_("../../sessions/registry.js");
    const session = createSession({ engine: "claude", source: "calendar", sourceRef: `calendar-run:${id}`, employee: plannerName } as never).id as string;
    require_("../../calendar/privacy/marks.js").recordMarks(h.db, session, boards);
    require_("../../calendar/runs/store.js").recordRunTodos(h.db, id, [on.moved, on.removed, on.kept]);
    const applied = [
      { op: "move", todoId: on.moved, blockId: `blk_${id}_m`, before: span("09:00", "10:00"), after: span("14:00", "15:00"), why: WORDS.moved },
      { op: "remove", todoId: on.removed, blockId: `blk_${id}_r`, before: span("11:00", "12:00"), after: null, why: WORDS.removed },
    ];
    const refused = [{ change: { op: "place", todoId: on.kept, ...span("16:00", "17:00"), why: "Fit it in" }, rule: "inside_work_hours", reason: "16:00 to 17:00 is outside the work hours" }];
    h.db.prepare(
      "INSERT INTO calendar_runs (id, owner, \"trigger\", status, fingerprint, started_at, ended_at, session_id, employee, summary, changes, rejected, at_risk) VALUES (?, '@operator', 'manual', 'applied', 'f', ?, ?, ?, ?, ?, ?, ?, '[]')",
    ).run(id, "2027-01-04T08:00:00.000Z", "2027-01-04T08:05:00.000Z", session, plannerName, `Rearranged Monday.\n\nDecided against:\n- ${WORDS.kept}`, JSON.stringify(applied), JSON.stringify(refused));
    for (const change of applied) {
      const [entityId, after] = [change.blockId, change.after ? { ...change.after, todoId: change.todoId, source: "run", pinned: false } : null];
      h.db.prepare(
        "INSERT INTO calendar_changes (id, owner, at, actor, source, entity, entity_id, before, after, reason) VALUES (?, '@operator', ?, ?, 'run', 'block', ?, ?, ?, ?)",
      ).run(`chg_${entityId}`, `2027-01-04T08:0${change.op === "move" ? 3 : 4}:00.000Z`, `run:${id}`, entityId, JSON.stringify({ ...change.before, todoId: change.todoId, source: "run", pinned: false }), after && JSON.stringify(after), change.why);
    }
    runs[id === "run_alone" ? "alone" : "shared"].session = session;
  }
  const importedModules = new Map<string, unknown>();
  const require_ = (path: string): any => importedModules.get(path);

  beforeAll(async () => {
    for (const path of ["../../sessions/registry.js", "../../calendar/privacy/marks.js", "../../calendar/privacy/requesters.js", "../../calendar/runs/store.js"]) importedModules.set(path, await import(path));
    todos.moved = await todoOn(s.opBoard, "Write the board paper");
    todos.removed = await todoOn(s.opBoard, "Tidy the draft");
    todos.kept = await todoOn(s.opBoard, "Review the contract");
    todos.open = await todoOn("ops", "Order the stationery");
    // Whatever the earlier tests left: the planner the calendar names, or one made now.
    let planner = (await op("GET", SETTINGS)).body.planner?.employee as string | null | undefined;
    if (!planner) {
      const made = await op("POST", "/api/calendar/planner");
      expect(made.status, made.text).toBe(201);
      planner = made.body.employee as string;
    }
    plannerName = planner;
    const started = await op("POST", "/api/sessions", { prompt: "why did my block move?", employee: planner });
    expect(started.status, started.text).toBeLessThan(300);
    plannerChat = started.body.id as string;
    const { createSession } = importedModules.get("../../sessions/registry.js") as typeof import("../../sessions/registry.js");
    employeeChat = createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, employee: "alice", people: ["@operator"] } as never).id;
    (importedModules.get("../../calendar/privacy/requesters.js") as typeof import("../../calendar/privacy/requesters.js"))
      .recordRequester(h.db, employeeChat, { person: "@operator", source: "dispatch", scopeBoard: "ops" });
  });

  it("lists what changed and why, from the changes the calendar keeps, for a run that carried only the personal board", async () => {
    recordRun("run_alone", [s.opBoard], { moved: todos.moved, removed: todos.removed, kept: todos.kept });
    const text = await (await toolOf(plannerChat))({ op: "changes" });
    expect(text).toContain("Changes to the calendar of @operator, newest first, times in UTC:");
    expect(text).toContain(`changed block blk_run_alone_m "Write the board paper" [${todos.moved}] from 2027-01-04T09:00Z to 2027-01-04T10:00Z to`);
    expect(text).toContain("to 2027-01-04T14:00Z to 2027-01-04T15:00Z by run run_alone. Why: " + WORDS.moved);
    expect(text).toContain(`removed block blk_run_alone_r "Tidy the draft" [${todos.removed}] from 2027-01-04T11:00Z to 2027-01-04T12:00Z by run run_alone. Why: ${WORDS.removed}`);
  });

  it("gives a run's record: its summary, each change with its reason, what it was refused and what it decided against", async () => {
    const text = await (await toolOf(plannerChat))({ op: "changes", args: { runId: "run_alone" } });
    expect(text).toContain(`Run run_alone of @operator: applied, manual, started 2027-01-04T08:00Z, ended 2027-01-04T08:05Z, by ${plannerName}. Times in UTC.`);
    expect(text).toContain(`Summary:\nRearranged Monday.\n\nDecided against:\n- ${WORDS.kept}`);
    expect(text).toContain(`- move ${todos.moved} "Write the board paper" block blk_run_alone_m from 2027-01-04T09:00Z to 2027-01-04T10:00Z to 2027-01-04T14:00Z to 2027-01-04T15:00Z. Why: ${WORDS.moved}`);
    expect(text).toContain(`- remove ${todos.removed} "Tidy the draft" block blk_run_alone_r from 2027-01-04T11:00Z to 2027-01-04T12:00Z. Why: ${WORDS.removed}`);
    expect(text).toContain(`- place ${todos.kept} "Review the contract" 2027-01-04T16:00Z to 2027-01-04T17:00Z: refused (inside_work_hours): 16:00 to 17:00 is outside the work hours. Why: Fit it in`);
    expect(text).not.toContain("withheld");
  });

  it("says a reason is withheld to a company agent started for a Todo on an ordinary board, who may read that board's Todos and not the personal one a run carried", async () => {
    // A run that also touched an ordinary board's Todo: the employee reads that one, and not the run's words, which the personal board is in.
    const { id } = runs.alone;
    h.db.prepare("UPDATE calendar_runs SET changes = ? WHERE id = ?").run(JSON.stringify([
      ...JSON.parse(h.db.prepare("SELECT changes FROM calendar_runs WHERE id = ?").pluck().get(id) as string),
      { op: "remove", todoId: todos.open, blockId: "blk_open", before: span("13:00", "14:00"), after: null, why: "Not needed this week" },
    ]), id);
    h.db.prepare("INSERT INTO calendar_changes (id, owner, at, actor, source, entity, entity_id, before, after, reason) VALUES ('chg_open', '@operator', '2027-01-04T08:06:00.000Z', ?, 'run', 'block', 'blk_open', ?, NULL, 'Not needed this week')")
      .run(`run:${id}`, JSON.stringify({ ...span("13:00", "14:00"), todoId: todos.open, source: "run", pinned: false }));
    const ask = await toolOf(employeeChat);
    // It acts for no one person, so it names the calendar.
    const list = await ask({ op: "changes", owner: "@operator" });
    expect(list).toContain(`removed block blk_open "Order the stationery" [${todos.open}]`);
    expect(list).toContain("Why: a reason is withheld");
    for (const secret of [WORDS.moved, WORDS.removed, "Write the board paper", "Tidy the draft", "Not needed this week"]) expect(list, secret).not.toContain(secret);
    const record = await ask({ op: "changes", args: { runId: id } });
    expect(record).toContain("Summary: a reason is withheld");
    expect(record).toContain(`- remove ${todos.open} "Order the stationery" block blk_open from 2027-01-04T13:00Z to 2027-01-04T14:00Z. Why: a reason is withheld`);
    for (const secret of [WORDS.moved, WORDS.removed, WORDS.kept, "Write the board paper", "Tidy the draft", "Review the contract", "Not needed this week", "Rearranged Monday"]) expect(record, secret).not.toContain(secret);
  });

  it("gives the planner's chat the reasons of a run that also carried another private board its person is on, marked as the private words they are", async () => {
    h.db.prepare("INSERT OR REPLACE INTO board_privacy (department, private, personal_owner, changed_by, changed_at) VALUES ('ops', 1, NULL, '@operator', '2027-01-01T00:00:00.000Z')").run();
    try {
      recordRun("run_shared", [s.opBoard, "ops"], { moved: todos.moved, removed: todos.removed, kept: todos.kept });
      const ask = await toolOf(plannerChat);
      const record = await ask({ op: "changes", args: { runId: "run_shared" } });
      // The person is on both boards, and the chat is theirs: it is told, and told what the words are marked with.
      expect(record).toMatch(/^PRIVATE BOARD "ops": this carries content from a private board/);
      expect(record).toContain(`PRIVATE BOARD "${s.opBoard}": this is the personal board of the person you work for`);
      expect(record).toContain(`Summary:\nRearranged Monday.\n\nDecided against:\n- ${WORDS.kept}`);
      expect(record).toContain(`block blk_run_shared_m from 2027-01-04T09:00Z to 2027-01-04T10:00Z to 2027-01-04T14:00Z to 2027-01-04T15:00Z. Why: ${WORDS.moved}`);
      expect(record).toContain(`block blk_run_shared_r from 2027-01-04T11:00Z to 2027-01-04T12:00Z. Why: ${WORDS.removed}`);
      expect(await ask({ op: "changes" })).toContain(`by run run_shared. Why: ${WORDS.moved}`);
      // The employee started for an ordinary board's Todo is on neither board: what the planner reads it is not given, and is told so.
      const theirs = await (await toolOf(employeeChat))({ op: "changes", args: { runId: "run_shared" } });
      expect(theirs).toContain("Summary: a reason is withheld");
      for (const secret of [WORDS.moved, WORDS.removed, WORDS.kept, "Write the board paper"]) expect(theirs, secret).not.toContain(secret);
    } finally {
      h.db.prepare("DELETE FROM board_privacy WHERE department = 'ops'").run();
    }
  });

  it("is a route of the person's own calendar and no other: another owner's is refused as the routes refuse it, and a run that is not there is not found", async () => {
    const ask = await toolOf(plannerChat);
    expect(await ask({ op: "changes", args: { runId: "run_nobody" } })).toMatch(/^Error: reading the run failed \(404\)/);
    expect(await ask({ op: "changes", owner: s.other.slot })).toMatch(/^Error: reading the changes refused \(403\)/);
    expect(await ask({ op: "changes", args: { runId: ".." } })).toBe("Error: changes needs runId");
  });
});

describe("the model a run will really use is the one judged", () => {
  /** What the harness hands out as the configuration, with `model` as the instance's default model. */
  const handOut = h_getConfig();
  function h_getConfig() { return { saved: undefined as undefined | typeof h.context.getConfig }; }
  const withDefault = (model: string): void => {
    handOut.saved ??= h.context.getConfig;
    const real = handOut.saved;
    h.context.getConfig = () => { const given = real(); return { ...given, engines: { ...given.engines, [given.engines.default]: { model } } } as typeof given; };
  };
  const restore = (): void => { if (handOut.saved) h.context.getConfig = handOut.saved; handOut.saved = undefined; };
  const plannerOf = (): string => h.db.prepare("SELECT employee FROM personal_employees WHERE person = '@operator' AND employee LIKE 'planner%'").pluck().get() as string;
  const problems = async (): Promise<string[]> => (await import("../../calendar/runs/gates.js")).checkConfig(h.context.getConfig(), "@operator").problems;

  /** Start a run on the operator's calendar and give back what its row says it runs on, or why none started. */
  async function fired(title: string): Promise<{ model: string | null } | { skipped: string }> {
    h.db.prepare("UPDATE calendar_runs SET status = 'applied', ended_at = ? WHERE status = 'running'").run(new Date().toISOString());
    await plannableTodo(title);
    const reply = await op("POST", "/api/calendar/runs", {});
    expect(reply.status, reply.text).toBeLessThan(300);
    if (reply.body.skipped) return { skipped: reply.body.skipped };
    return { model: h.db.prepare("SELECT model FROM calendar_runs WHERE id = ?").pluck().get(reply.body.runId) as string | null };
  }

  it("is the instance's default for a planner nobody chose a model for: its file records none, and changing the default holds nothing", async () => {
    try {
      withDefault("opus");
      // Made on an instance whose default model is set, as a shipped one is: it records none.
      expect((await op("DELETE", `/api/personal-employees/${plannerOf()}`)).status).toBe(200);
      expect((await op("PATCH", SETTINGS, { enabled: false })).status).toBe(200);
      const turnedOn = await op("PATCH", SETTINGS, { enabled: true });
      expect(turnedOn.body.plannerMade).toMatchObject({ made: true });
      const file = fs.readFileSync(fileOf(s.opBoard, plannerOf()), "utf-8");
      expect(file).not.toMatch(/^model:/m);
      expect(await problems()).toEqual([]);
      expect(await fired("Check the opus run")).toEqual({ model: "opus" });
      withDefault("sonnet");
      expect(await problems()).toEqual([]);
      expect(await fired("Check the sonnet run")).toEqual({ model: "sonnet" });
    } finally {
      restore();
    }
  });

  it("is not said to be sonnet where its runs use another: the agent's own list shows the file's model and the model its runs use", async () => {
    try {
      withDefault("opus");
      const listed = (await op("GET", "/api/personal-employees")).body.employees as Array<Record<string, unknown>>;
      expect(listed.find((employee) => employee.name === plannerOf())).toMatchObject({ model: null, runModel: "opus" });
      // An employee no calendar names has no model of its scheduler to say.
      const made = await op("POST", "/api/personal-employees", { displayName: "Reader", persona: "I read." });
      expect(made.status, made.text).toBe(201);
      expect(made.body).toMatchObject({ model: null });
      expect(made.body).not.toHaveProperty("runModel");
      expect((await op("DELETE", `/api/personal-employees/${made.body.name}`)).status).toBe(200);
      withDefault("sonnet");
      const moved = (await op("GET", "/api/personal-employees")).body.employees as Array<Record<string, unknown>>;
      expect(moved.find((employee) => employee.name === plannerOf())).toMatchObject({ model: null, runModel: "sonnet" });
    } finally {
      restore();
    }
  });

  it("judges a model nobody chose only against a list the operator wrote: another engine's configured model is not held by the default's", async () => {
    const config = h.context.getConfig();
    const original = config.calendar!.runs;
    const real = h.context.getConfig;
    // Default claude on opus, opencode on some/model, and the operator wrote engines but no models.
    h.context.getConfig = () => { const given = real(); return { ...given, engines: { ...given.engines, claude: { model: "opus" }, opencode: { model: "some/model" } } } as typeof given; };
    try {
      config.calendar!.runs = { allowed: { engines: ["claude", "opencode"] } };
      const made = await op("POST", "/api/personal-employees", { displayName: "Opencoder", persona: "I plan.", engine: "opencode" });
      expect(made.status, made.text).toBe(201);
      expect((await save(op, seeded(made.body.name))).status).toBe(200);
      expect(await problems()).toEqual([]);
      // The same calendar with no employee has no problem, and so a planner made on opencode only is not taken back for one.
      expect((await op("DELETE", `/api/personal-employees/${made.body.name}`)).status).toBe(200);
      expect((await op("DELETE", `/api/personal-employees/${plannerOf()}`)).status).toBe(200);
      expect((await op("PATCH", SETTINGS, { enabled: false })).status).toBe(200);
      config.calendar!.runs = { allowed: { engines: ["opencode"] } };
      const turnedOn = await op("PATCH", SETTINGS, { enabled: true });
      expect(turnedOn.body.plannerMade).toMatchObject({ made: true });
      expect(await problems()).toEqual([]);
    } finally {
      config.calendar!.runs = original;
      h.context.getConfig = real;
    }
    // Put back what the other tests find: a planner made under the instance's own list.
    expect((await op("DELETE", `/api/personal-employees/${plannerOf()}`)).status).toBe(200);
    expect((await op("PATCH", SETTINGS, { enabled: false })).status).toBe(200);
    expect((await op("PATCH", SETTINGS, { enabled: true })).body.plannerMade).toMatchObject({ made: true });
  });

  it("refuses a file that names sonnet under a list of opus, whoever's agent runs it", async () => {
    const config = h.context.getConfig();
    const original = config.calendar!.runs;
    const bytes = fs.readFileSync(calendarFile("@operator"), "utf-8");
    try {
      config.calendar!.runs = { allowed: { models: ["opus"] } };
      withDefault("opus");
      const saved = await save(op, bytes.replace("model: null", "model: sonnet"));
      expect([saved.status, issuesOf(saved)]).toEqual([422, [expect.stringMatching(/model sonnet is not one the operator allows|runs on the model sonnet, which the operator does not allow/)]]);
      expect(fs.readFileSync(calendarFile("@operator"), "utf-8")).toBe(bytes);
    } finally {
      config.calendar!.runs = original;
      restore();
    }
  });

  it("is judged against a list the operator wrote, for an own agent that names none: held with a reason naming the model, never swapped", async () => {
    const config = h.context.getConfig();
    const original = config.calendar!.runs;
    try {
      config.calendar!.runs = { allowed: { models: ["opus"] } };
      withDefault("opus");
      expect(await problems()).toEqual([]);
      expect(await fired("Listed and default agree")).toEqual({ model: "opus" });
      // The default moves on and the list does not: the model the run would use is not on it.
      withDefault("sonnet");
      expect(await problems()).toEqual([expect.stringMatching(new RegExp(`agent ${plannerOf()} runs on the model sonnet, which the operator does not allow: add it to calendar\\.runs\\.allowed\\.models`))]);
      expect(await fired("Held for want of the model")).toEqual({ skipped: "config_problem" });
    } finally {
      config.calendar!.runs = original;
      restore();
    }
  });
});

describe("a person's own agents after the operator is handed over", () => {
  it("are still theirs, and what their chats cost is still in the month's figure, under whichever slot the person holds", async () => {
    const world2 = await import("./operator-world.js");
    const { checkConfig } = await import("../../calendar/runs/gates.js");
    const { spendOfPerson, spendOfEveryone } = await import("../../calendar/runs/spend.js");
    const samPlanner = h.db.prepare("SELECT employee FROM personal_employees WHERE person = ?").pluck().get(s.other.slot) as string;
    const samCalendar = s.other.slot;
    // Something typed on Sam's own calendar, so that it is kept when the account stands for the operator.
    expect((await sam("POST", "/api/calendar/busy", { title: "Dentist", start: "2027-02-01T10:00:00.000Z", end: "2027-02-01T11:00:00.000Z" })).status).toBe(201);
    const month = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)).toISOString();
    const id = crypto.randomUUID();
    h.db.prepare("INSERT INTO sessions (id, engine, source, source_ref, session_key, employee, created_at, last_activity, status) VALUES (?, 'claude', 'web', ?, ?, ?, ?, ?, 'idle')")
      .run(id, `web:${id}`, `web:${id}`, samPlanner, new Date().toISOString(), new Date().toISOString());
    h.db.prepare("INSERT INTO personal_employee_sessions (session_id, employee, department, person, created_at) VALUES (?, ?, ?, ?, ?)").run(id, samPlanner, s.otherBoard, s.other.slot, new Date().toISOString());
    h.db.prepare("INSERT INTO turn_usage (turn_id, session_id, engine, model, employee, source, at_ms, turns, cost) VALUES ('t_handover', ?, 'claude', 'sonnet', ?, 'web', ?, 1, 3)").run(id, samPlanner, Date.now());
    expect(checkConfig(h.context.getConfig(), samCalendar).problems).toEqual([]);
    const before = spendOfPerson(h.db, s.other.slot, month).chatsCostUsd;
    expect(before).toBeGreaterThanOrEqual(3);
    // What chats begun as `@operator` cost: after the handover the role is Sam's, and so are they.
    const operators = spendOfPerson(h.db, "@operator", month).chatsCostUsd;
    try {
      const handed = await world2.asOwner(h, s.op, "PATCH", "/api/calendar/operator-account", { accountId: s.other.id, confirm: true });
      expect(handed.status, handed.text).toBe(200);
      // Sam's own-name calendar is kept, and the planner made under their own name is still theirs.
      expect(checkConfig(h.context.getConfig(), samCalendar).problems).toEqual([]);
      // Sam is the operator now: their $3 is in the operator's figure, with the role's own, and each once.
      expect(spendOfPerson(h.db, "@operator", month).chatsCostUsd).toBeCloseTo(before + operators, 6);
      expect(spendOfEveryone(h.db, month).map((row) => row.owner).filter((owner) => owner === s.other.slot || owner === "@operator")).toEqual(["@operator"]);
    } finally {
      world2.forgetChoice(h);
      expect((await world2.confirm(h, s.op)).status).toBe(200);
    }
  });
});

describe("a reason that is held back is said to be", () => {
  it("withheld, for a reason kept as private words that the reader may not read", async () => {
    // The planner's chat carries the personal board, and reasons already kept apart stay so.
    const started = await op("POST", "/api/sessions", { prompt: "plan my week", employee: h.db.prepare("SELECT employee FROM personal_employees WHERE person = '@operator' AND employee LIKE 'planner%'").pluck().get() });
    expect(started.status, started.text).toBeLessThan(300);
    const writer = started.body.id as string;
    (await import("../../calendar/privacy/marks.js")).recordMarks(h.db, writer, [s.opBoard]);
    const put = await tool(writer, "PUT", "/api/calendar/overrides/2027-03-02", { kind: "off", reason: "Heron merger day" });
    expect(put.status, put.text).toBe(200);
    // No write makes private words now: this is a day's change whose reason was kept apart before that stopped.
    (await import("../../calendar/__tests__/private-boards-fixture.js")).holdWords(h.db, [s.opBoard]);
    const { createSession } = await import("../../sessions/registry.js");
    const { recordRequester } = await import("../../calendar/privacy/requesters.js");
    const reader = createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, employee: "alice", people: ["@operator"] } as never).id;
    recordRequester(h.db, reader, { person: "@operator", source: "dispatch", scopeBoard: "ops" });
    const listed = await tool(reader, "GET", "/api/calendar/changes?owner=%40operator");
    const change = (listed.body.changes as Array<Record<string, unknown>>).find((entry) => entry.entity === "override" && String(entry.entityId).endsWith("2027-03-02"))!;
    expect(change).toMatchObject({ reason: null, reasonWithheld: true });
    expect(JSON.stringify(listed.body)).not.toContain("Heron");
    // The tool says so, and the writer's own chat is given the words.
    expect(await (await toolOf(reader))({ op: "changes", owner: "@operator" })).toMatch(/override @operator\/2027-03-02.*Why: a reason is withheld/);
    expect(await (await toolOf(writer))({ op: "changes" })).toMatch(/override @operator\/2027-03-02.*Why: Heron merger day/);
  });
});

describe("a run's own agent, after a handover and before a confirmation", () => {
  it("is let start by the rule that let the file name it: Sam's planner on both of Sam's calendars, and no other person's", async () => {
    const world2 = await import("./operator-world.js");
    const { checkConfigText } = await import("../../calendar/runs/gates.js");
    const { runStarter } = await import("../../calendar/runs/session.js");
    const { reachRefusal } = await import("../../calendar/privacy/personal-employees.js");
    const samPlanner = h.db.prepare("SELECT employee FROM personal_employees WHERE person = ?").pluck().get(s.other.slot) as string;
    const problemsFor = (owner: string, employee: string): string[] => checkConfigText(h.context.getConfig(), seeded(employee), owner).problems;
    try {
      expect((await world2.asOwner(h, s.op, "PATCH", "/api/calendar/operator-account", { accountId: s.other.id, confirm: true })).status).toBe(200);
      // Both of Sam's calendars may name it, and the run that starts for each is let reach it.
      for (const calendar of ["@operator", s.other.slot]) {
        expect([calendar, problemsFor(calendar, samPlanner)]).toEqual([calendar, []]);
        expect([calendar, reachRefusal(h.db, samPlanner, s.other.slot, runStarter(calendar), false)]).toEqual([calendar, undefined]);
      }
      // Another person's is refused at the check and at the start: Sam's planner on the account that was the operator's own-name calendar.
      expect(problemsFor(s.op.slot, samPlanner)).toEqual([expect.stringMatching(/not one of this calendar's person's own agents/)]);
      expect(reachRefusal(h.db, samPlanner, s.other.slot, runStarter(s.op.slot), false)).toMatch(/one of a person's own agents/);
    } finally {
      world2.forgetChoice(h);
      expect((await world2.confirm(h, s.op)).status).toBe(200);
    }
  });
});

describe("what a month costs, whatever state the operator's account is in", () => {
  const month = (): string => new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)).toISOString();
  const total = async (): Promise<number> => (await import("../../calendar/runs/spend.js")).spendOfEveryone(h.db, month()).reduce((sum, row) => sum + row.costUsd, 0);

  it("adds up every calendar that maps to a person: runs on two owners' own-name calendars are in the figures when confirmed, chosen and not, or nothing chosen", async () => {
    const world2 = await import("./operator-world.js");
    const { setOperatorAccount } = await import("../../calendar/operator-account.js");
    const { spendOfEveryone } = await import("../../calendar/runs/spend.js");
    const at = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 2, 12)).toISOString();
    const run = (id: string, owner: string, cost: number) => h.db.prepare("INSERT INTO calendar_runs (id, owner, \"trigger\", status, fingerprint, started_at, cost_usd) VALUES (?, ?, 'manual', 'applied', 'f', ?, ?)").run(id, owner, at, cost);
    const states: Array<[string, () => void | Promise<void>]> = [
      ["confirmed", () => undefined],
      ["chosen but not confirmed", () => setOperatorAccount(h.db, s.op.id, s.op.slot)],
      ["nothing chosen", () => world2.forgetChoice(h)],
    ];
    try {
      for (const [name, enter] of states) {
        await enter();
        const before = await total();
        run(`run_cost_a_${name}`, s.op.slot, 11);
        run(`run_cost_b_${name}`, s.other.slot, 13);
        expect([name, Number(((await total()) - before).toFixed(6))]).toEqual([name, 24]);
        // One person's row holds what maps to them: before a confirmation the operator's holds both.
        const rows = spendOfEveryone(h.db, month());
        expect([name, rows.reduce((sum, row) => sum + row.runsCostUsd, 0) >= 24]).toEqual([name, true]);
      }
    } finally {
      h.db.prepare("DELETE FROM calendar_runs WHERE id LIKE 'run_cost_%'").run();
      world2.forgetChoice(h);
      expect((await world2.confirm(h, s.op)).status).toBe(200);
    }
  });
});

describe("what takes a planner back, and what leaves a calendar alone", () => {
  it("clears the planner from the file only when the agent removed is the one it names", async () => {
    const before = fs.readFileSync(calendarFile("@operator"), "utf-8");
    expect(before).toMatch(/^employee: planner/m);
    const made = await op("POST", "/api/personal-employees", { displayName: "Bystander", persona: "I stand by." });
    expect(made.status, made.text).toBe(201);
    const removed = await op("DELETE", `/api/personal-employees/${made.body.name}`);
    expect([removed.status, removed.body.calendars]).toEqual([200, { cleared: [], left: [] }]);
    expect(fs.readFileSync(calendarFile("@operator"), "utf-8")).toBe(before);
  });

  it("gives no planner to a calendar file that has a problem of its own, and makes no agent", async () => {
    const name = h.db.prepare("SELECT employee FROM personal_employees WHERE person = '@operator' AND employee LIKE 'planner%'").pluck().get() as string;
    expect((await op("DELETE", `/api/personal-employees/${name}`)).status).toBe(200);
    expect((await op("PATCH", SETTINGS, { enabled: false })).status).toBe(200);
    const bytes = fs.readFileSync(calendarFile("@operator"), "utf-8");
    const broken = bytes.replace(/^defaultEstimateMin: .*$/m, "defaultEstimateMin: -5");
    expect(broken).not.toBe(bytes);
    fs.writeFileSync(calendarFile("@operator"), broken);
    const rowsBefore = rows();
    const filesBefore = employeeFiles();
    try {
      const reply = await op("PATCH", SETTINGS, { enabled: true });
      expect(reply.body.plannerMade).toEqual({ made: false, reason: "uneditable", employee: null });
      expect([rows(), employeeFiles()]).toEqual([rowsBefore, filesBefore]);
      expect(fs.readFileSync(calendarFile("@operator"), "utf-8")).toBe(broken);
    } finally {
      fs.writeFileSync(calendarFile("@operator"), bytes);
    }
    expect((await op("POST", "/api/calendar/planner", {})).status).toBe(201);
  });
});

describe("a person's own agents are those of every name that is them", () => {
  it("lists, edits and removes, after a handover, an agent made under the new operator's own name; the old operator and a member reach none of them", async () => {
    const world2 = await import("./operator-world.js");
    const samPlanner = h.db.prepare("SELECT employee FROM personal_employees WHERE person = ?").pluck().get(s.other.slot) as string;
    const opBytes = fs.readFileSync(calendarFile("@operator"), "utf-8");
    const names = (reply: { body: { employees: Array<{ name: string }> } }): string[] => reply.body.employees.map((employee) => employee.name);
    try {
      // Before the handover Sam is an owner like any other, and the employee is theirs.
      expect(names(await sam("GET", "/api/personal-employees"))).toContain(samPlanner);
      expect((await world2.asOwner(h, s.op, "PATCH", "/api/calendar/operator-account", { accountId: s.other.id, confirm: true })).status).toBe(200);
      // The `@operator` calendar names it too, as any calendar of the person may.
      fs.writeFileSync(calendarFile("@operator"), seeded(samPlanner));
      // Sam, now the operator, still has it: listed, edited, and the same through the member's and the old operator's eyes.
      expect(names(await sam("GET", "/api/personal-employees"))).toContain(samPlanner);
      const edited = await sam("PATCH", `/api/personal-employees/${samPlanner}`, { displayName: "Sam's planner" });
      expect([edited.status, edited.body.displayName]).toEqual([200, "Sam's planner"]);
      // The old operator, without the role, reaches none of them; nor does a board member.
      expect(names(await op("GET", "/api/personal-employees"))).not.toContain(samPlanner);
      expect((await op("PATCH", `/api/personal-employees/${samPlanner}`, { displayName: "mine now" })).status).toBe(404);
      expect((await op("DELETE", `/api/personal-employees/${samPlanner}`)).status).toBe(404);
      // A member has none of these routes, and so reaches neither.
      expect((await mel("PATCH", `/api/personal-employees/${samPlanner}`, { displayName: "mine now" })).status).toBeGreaterThanOrEqual(403);
      expect((await mel("DELETE", `/api/personal-employees/${samPlanner}`)).status).toBeGreaterThanOrEqual(403);
      expect(rowOf(samPlanner)).toBeDefined();
      // A new employee still goes where it does today: to the board the person has now, as theirs.
      const made = await sam("POST", "/api/personal-employees", { displayName: "Newcomer", persona: "I am new." });
      expect([made.status, made.body.department]).toEqual([201, (await sam("GET", "/api/boards/personal")).body.department]);
      expect((await sam("DELETE", `/api/personal-employees/${made.body.name}`)).status).toBe(200);
      // Removing it clears every calendar of Sam's that named it, in the same action.
      const removed = await sam("DELETE", `/api/personal-employees/${samPlanner}`);
      expect(removed.status, removed.text).toBe(200);
      expect(removed.body.calendars.cleared.sort()).toEqual(["@operator", s.other.slot].sort());
      expect(fs.readFileSync(calendarFile("@operator"), "utf-8")).toMatch(/^employee: null/m);
      expect(fs.readFileSync(calendarFile(s.other), "utf-8")).toMatch(/^employee: null/m);
      expect(rowOf(samPlanner)).toBeUndefined();
    } finally {
      world2.forgetChoice(h);
      expect((await world2.confirm(h, s.op)).status).toBe(200);
      fs.writeFileSync(calendarFile("@operator"), opBytes);
    }
    // Sam is offered, and makes, a planner again, so nothing after this finds none.
    expect((await sam("POST", "/api/calendar/planner", {})).status).toBe(201);
  });
});
